#!/usr/bin/env bun
/**
 * ntfy channel for Claude Code — one-way alert injection.
 *
 * Subscribes to configured ntfy topics over the streaming JSON API and pushes
 * each new message into the session as a <channel source="ntfy"> event.
 * Watermark state in ~/.claude/channels/ntfy/state.json prevents re-injection
 * across restarts. Token comes from env or macOS keychain — never from files.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import {
  backoffDelayMs, authHeaders, consumeStream, SERVER_INSTRUCTIONS,
  parseConfigFile, parseState, resolveConfig,
  type State, type NtfyConfig,
} from './lib.ts'
import {
  resolveSpoolConfig, ticketFromMessage, recordArrival, pruneTickets, parseDoorbellState, seedTickets,
  toSpoolEvent, type DoorbellState,
} from './doorbell.ts'
import { listSpool, readSpoolNote } from './spool.ts'

const STATE_DIR = process.env.NTFY_STATE_DIR ?? join(homedir(), '.claude', 'channels', 'ntfy')
const CONFIG_FILE = join(STATE_DIR, 'config.json')
const STATE_FILE = join(STATE_DIR, 'state.json')
const DOORBELL_FILE = join(STATE_DIR, 'doorbell.json')
mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 })

function loadConfig(): NtfyConfig {
  let fileRaw = ''
  try { fileRaw = readFileSync(CONFIG_FILE, 'utf8') } catch { /* no config file yet — env/defaults apply */ }
  const cfg = resolveConfig(
    { baseUrl: process.env.NTFY_BASE_URL, topics: process.env.NTFY_TOPICS },
    parseConfigFile(fileRaw),
  )
  if (cfg.topics.length === 0) {
    process.stderr.write(`ntfy channel: no topics configured — set "topics" in ${CONFIG_FILE} or NTFY_TOPICS\n`)
    process.exit(1)
  }
  return cfg
}

/** Resolve the ntfy token, or null when none is configured. A token is OPTIONAL:
 *  public ntfy.sh topics need no auth, so a missing token is not fatal — we just
 *  connect unauthenticated. Private/self-hosted servers require one (set
 *  NTFY_TOKEN or store it under the configured keychain account). */
function loadToken(account: string): string | null {
  if (process.env.NTFY_TOKEN) return process.env.NTFY_TOKEN
  const r = Bun.spawnSync(['security', 'find-generic-password', '-a', account, '-w'])
  const token = r.stdout.toString().trim()
  if (r.exitCode !== 0 || !token) {
    process.stderr.write(`ntfy channel: no token (keychain account: ${account}); connecting unauthenticated — fine for public ntfy.sh, set NTFY_TOKEN for private/self-hosted servers\n`)
    return null
  }
  return token
}

function loadState(): State {
  let raw = ''
  try { raw = readFileSync(STATE_FILE, 'utf8') } catch { /* no state yet — seed below */ }
  const existing = parseState(raw)
  if (existing) return existing
  // First run: seed to "now" so we don't replay the ntfy cache into the session.
  const seeded: State = { since: Math.floor(Date.now() / 1000), seenIds: [] }
  saveState(seeded)
  process.stderr.write(`ntfy channel: seeded watermark at ${seeded.since}\n`)
  return seeded
}

function saveState(s: State): void {
  const tmp = STATE_FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(s) + '\n', { mode: 0o600 })
  renameSync(tmp, STATE_FILE)
}

/** The optional spool source (see README "Spool source"); null = off, and then nothing below runs. */
function loadSpoolConfig() {
  let fileRaw = ''
  try { fileRaw = readFileSync(CONFIG_FILE, 'utf8') } catch { /* no config file: env only */ }
  return resolveSpoolConfig(fileRaw, process.env.NTFY_SPOOL_DIR)
}

function saveDoorbell(d: DoorbellState): void {
  const tmp = DOORBELL_FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(d) + '\n', { mode: 0o600 })
  renameSync(tmp, DOORBELL_FILE)
}

function loadDoorbell(): DoorbellState {
  let raw = ''
  try { raw = readFileSync(DOORBELL_FILE, 'utf8') } catch { /* none yet — seed below */ }
  const existing = parseDoorbellState(raw)
  if (existing) return existing
  // First run: notes already in the directory are known, not new — never replay them into the session.
  const listing = spoolCfg ? listSpool(spoolCfg) : { files: [] }
  const names = 'files' in listing ? listing.files.map(f => f.ticket) : []
  const seeded: DoorbellState = { v: 1, heartbeat: 0, tickets: seedTickets(names, Date.now()) }
  saveDoorbell(seeded)
  process.stderr.write(`ntfy channel: spool source seeded with ${names.length} existing notes\n`)
  return seeded
}

const config = loadConfig()
const spoolCfg = loadSpoolConfig()
const token = loadToken(config.tokenKeychainAccount)
let state = loadState()
let door: DoorbellState = spoolCfg ? loadDoorbell() : { v: 1, heartbeat: 0, tickets: {} }
const topicSet = new Set(config.topics)

// eslint-disable-next-line @typescript-eslint/no-deprecated -- channels need the low-level Server for raw experimental notifications; McpServer doesn't expose notification()
const mcp = new Server(
  { name: 'ntfy', version: '0.1.0' },
  {
    capabilities: { experimental: { 'claude/channel': {} } },
    instructions: SERVER_INSTRUCTIONS,
  },
)

process.on('unhandledRejection', err => { process.stderr.write(`ntfy channel: unhandled rejection: ${String(err)}\n`) })
process.on('uncaughtException', err => { process.stderr.write(`ntfy channel: uncaught exception: ${String(err)}\n`) })

await mcp.connect(new StdioServerTransport())

// --- lifecycle: die with the session (no zombie pollers) ---------------------
let shuttingDown = false
function shutdown(): void {
  if (shuttingDown) return
  shuttingDown = true
  process.stderr.write('ntfy channel: shutting down\n')
  process.exit(0)
}
process.stdin.on('end', shutdown)
process.stdin.on('close', shutdown)
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('SIGHUP', shutdown)
const bootPpid = process.ppid
setInterval(() => {
  if (process.ppid !== bootPpid || process.stdin.destroyed || process.stdin.readableEnded) shutdown()
}, 5000).unref()

/** Record a ticket's arrival in memory at once (so the other source, arriving while this one
 *  sends, sees it) and write the file. `undo` takes the record back when the send fails. */
function claimTicket(ticket: string, source: 'ntfy' | 'spool', createdMs: number | null): { deliver: boolean; undo: () => void } {
  const before = door.tickets
  const r = recordArrival(before, ticket, source, Date.now(), createdMs)
  door = { ...door, tickets: r.tickets }
  saveDoorbell(door)
  return {
    deliver: r.deliver,
    undo: () => {
      const rest = Object.fromEntries(Object.entries(door.tickets).filter(([k]) => k !== ticket))
      const prev = before[ticket]
      door = { ...door, tickets: prev === undefined ? rest : { ...rest, [ticket]: prev } }
      saveDoorbell(door)
    },
  }
}

// --- subscription loop -------------------------------------------------------
async function subscribe(): Promise<void> {
  const topics = config.topics.join(',')
  for (let attempt = 1; !shuttingDown; attempt++) {
    const url = `${config.baseUrl}/${topics}/json?since=${state.since}`
    try {
      const res = await fetch(url, { headers: authHeaders(token) })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      process.stderr.write(`ntfy channel: subscribed to ${topics} (since=${state.since})\n`)
      // res.body is typed ReadableStream<any> by Bun; assert the byte type once at
      // this I/O boundary so the reader (and each chunk) is Uint8Array, not any.
      // Line splitting, the allowlist gate and watermark dedup live in lib.ts
      // (consumeStream / classifyLine); this callback does the I/O per event.
      await consumeStream(res.body as ReadableStream<Uint8Array>, topicSet, () => state, async ({ message, event, next }) => {
        attempt = 0                                    // healthy stream — reset backoff
        // With the spool source on, a note that the spool source already sent is not sent again.
        const ticket = ticketFromMessage(message, spoolCfg)
        const claim = ticket === null ? null : claimTicket(ticket, 'ntfy', null)
        if (claim === null || claim.deliver) {
          try { await mcp.notification({ method: 'notifications/claude/channel', params: event }) } catch (err) { claim?.undo(); throw err }
        }
        state = next
        saveState(state)
      })
      throw new Error('stream ended')
    } catch (err) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- shuttingDown is mutated asynchronously by signal handlers / the ppid watchdog
      if (shuttingDown) return
      const delay = backoffDelayMs(attempt)
      process.stderr.write(`ntfy channel: ${String(err)} — reconnecting in ${delay / 1000}s\n`)
      await new Promise(r => setTimeout(r, delay))
    }
  }
}
void subscribe()

// --- spool source (optional): one event per new note file ---------------------------
// Polls the directory once a second. The heartbeat in doorbell.json is the time of the last
// scan that could list the directory; a monitor reads it.
const SCAN_EVERY_MS = 1000
const HEARTBEAT_EVERY_MS = 15_000
const warned = new Set<string>()
function warnOnce(key: string, msg: string): void {
  if (warned.has(key)) return
  warned.add(key)
  process.stderr.write(`ntfy channel: ${msg}\n`)
}

async function scanSpool(): Promise<void> {
  if (!spoolCfg) return
  const listing = listSpool(spoolCfg)
  if ('error' in listing) { warnOnce(`dir:${listing.error}`, `spool directory unreadable (${listing.error})`); return }
  for (const f of listing.files) {
    const had = door.tickets[f.ticket]
    if (had !== undefined && (had.spool !== undefined || had.first === 'seed')) continue  // already counted
    const r = readSpoolNote(spoolCfg, f)
    if (r.kind === 'skip') { warnOnce(`file:${f.fileName}`, `spool file ${f.fileName} skipped (${r.reason})`); continue }
    const claim = claimTicket(f.ticket, 'spool', r.note.createdMs)
    if (!claim.deliver) continue
    try {
      await mcp.notification({ method: 'notifications/claude/channel', params: toSpoolEvent(r.note, spoolCfg, f.fileName) })
    } catch (err) {
      claim.undo()                                     // not sent: the next scan tries again
      process.stderr.write(`ntfy channel: spool event for ${f.ticket} not sent (${String(err)}) — retrying\n`)
      return
    }
  }
  const now = Date.now()
  if (now - door.heartbeat >= HEARTBEAT_EVERY_MS) {
    door = { v: 1, heartbeat: now, tickets: pruneTickets(door.tickets, now) }
    saveDoorbell(door)
  }
}

if (spoolCfg) {
  process.stderr.write(`ntfy channel: spool source on (${spoolCfg.dir}, topic ${spoolCfg.topic})\n`)
  let scanning = false
  setInterval(() => {
    if (scanning || shuttingDown) return
    scanning = true
    scanSpool().catch((err: unknown) => { process.stderr.write(`ntfy channel: spool scan failed: ${String(err)}\n`) })
      .finally(() => { scanning = false })
  }, SCAN_EVERY_MS)
}
