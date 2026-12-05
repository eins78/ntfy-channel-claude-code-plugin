// doorbell.ts — pure logic for the optional spool source. No I/O here.
//
// A second way into the session besides the ntfy stream: a directory the host
// writes JSON notes into. Each new note becomes the same kind of `claude/channel`
// event the ntfy path sends for it, and a ticket that arrives by both ways is
// sent into the session once.
import { escapeChannelTags, sanitize, sanitizeAttribute, type ChannelEvent } from './lib.ts'

export type SpoolConfig = {
  /** Absolute path of the directory to watch. */
  dir: string
  /** The `topic` attribute of the events, and the ntfy topic whose messages count as the same notes. */
  topic: string
  /** Event title per note kind; "*" is the fallback, then the kind itself. */
  titles: Record<string, string>
  /** Largest note file read, in bytes. A larger file is left alone. */
  maxBytes: number
}

export const DEFAULT_SPOOL_TOPIC = 'spool'
export const DEFAULT_SPOOL_MAX_BYTES = 262_144
const MAX_CONFIGURABLE_BYTES = 4_194_304
/** The note text carried into the event, in characters. */
export const SPOOL_TEXT_CHARS = 300
/** How long a ticket stays in the state file (14 days: the 7-day comparison needs 7). */
export const TICKET_KEEP_MS = 14 * 24 * 3600 * 1000
export const TICKET_MAX_ENTRIES = 5000

export type SpoolNote = {
  ticket: string
  kind: string
  project: string | null
  createdMs: number | null
  text: string
  /** `ask=<n> choice=<words>` or `message` for an answer note, else null. */
  answer: string | null
}

const TICKET_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\.json$/

/** A plain note file name: no path, no hidden file, `.json` only (signatures and temp files do not match). */
export function isSpoolFileName(name: string): boolean {
  return FILE_RE.test(name)
}

function str(x: unknown): string | null {
  return typeof x === 'string' ? x : null
}

function answerLine(x: unknown): string | null {
  if (typeof x !== 'object' || x === null) return 'message'
  const ask = 'ask' in x && typeof x.ask === 'number' ? x.ask : 0
  if (ask === 0) return 'message'
  const choice = 'choice' in x && Array.isArray(x.choice)
    ? x.choice.filter((c: unknown): c is string => typeof c === 'string') : []
  return `ask=${String(ask)} choice=${choice.join(',')}`
}

/** Read one note file's content. Null when it is not a note of the expected shape,
 *  or when its `ticket` is not its file name (a copied or renamed file is not a new note). */
export function parseSpoolNote(raw: string, fileName: string): SpoolNote | null {
  let p: unknown
  try { p = JSON.parse(raw) } catch { return null }
  if (typeof p !== 'object' || p === null) return null
  const ticket = 'ticket' in p ? str(p.ticket) : null
  const kind = 'kind' in p ? str(p.kind) : null
  if (!ticket || !kind || !TICKET_RE.test(ticket) || `${ticket}.json` !== fileName) return null
  const created = 'created_at' in p ? str(p.created_at) : null
  const ms = created === null ? NaN : Date.parse(created)
  return {
    ticket, kind,
    project: 'project' in p ? str(p.project) : null,
    createdMs: Number.isFinite(ms) ? ms : null,
    text: 'text' in p ? (str(p.text) ?? String(p.text)) : '',
    answer: kind === 'answer' ? answerLine('answer' in p ? p.answer : undefined) : null,
  }
}

/** The event the session gets for a note: the lines the ntfy event of the same
 *  note carries (ticket, kind, project, file, the check line, an answer, the first
 *  300 characters of the text), under the configured title. */
export function toSpoolEvent(note: SpoolNote, cfg: SpoolConfig, fileName: string): ChannelEvent {
  const title = sanitize(cfg.titles[note.kind] ?? cfg.titles['*'] ?? note.kind)
  const lines = [
    title,
    `ticket: ${note.ticket}`,
    `kind: ${sanitize(note.kind)}`,
    `project: ${note.project === null ? '-' : sanitize(note.project)}`,
    `file: cur/${fileName} (move to done/ when acted)`,
    'sig: not checked by the doorbell',
    ...(note.answer === null ? [] : [`answer: ${note.answer}`]),
    `text: ${Array.from(note.text).slice(0, SPOOL_TEXT_CHARS).join('')}`,
  ]
  return {
    content: escapeChannelTags(lines.join('\n')),
    meta: {
      topic: cfg.topic,
      id: note.ticket,
      ...(note.createdMs === null ? {} : { ts: new Date(note.createdMs).toISOString() }),
      source: 'spool',
      tags: escapeChannelTags(sanitizeAttribute(note.kind)),
    },
  }
}

// --- config ---------------------------------------------------------------------

function titlesOf(x: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (typeof x !== 'object' || x === null) return out
  for (const [k, v] of Object.entries(x)) if (typeof v === 'string') out[k] = v
  return out
}

/** The spool source's config from config.json text and the NTFY_SPOOL_DIR value
 *  (the environment wins; set to empty it switches the source off). Null = off. */
export function resolveSpoolConfig(fileRaw: string, envDir: string | undefined): SpoolConfig | null {
  let parsed: unknown
  try { parsed = JSON.parse(fileRaw) } catch { parsed = null }
  const s: unknown = typeof parsed === 'object' && parsed !== null && 'spool' in parsed ? parsed.spool : null
  const obj = typeof s === 'object' && s !== null ? s : null
  const fileDir = obj && 'dir' in obj ? str(obj.dir) : null
  const dir = envDir ?? fileDir ?? ''
  if (!dir.startsWith('/')) return null
  const size = obj && 'maxBytes' in obj ? obj.maxBytes : undefined
  const maxBytes = typeof size === 'number' && Number.isInteger(size) && size > 0 && size <= MAX_CONFIGURABLE_BYTES
    ? size : DEFAULT_SPOOL_MAX_BYTES
  const topic = obj && 'topic' in obj ? str(obj.topic) : null
  return {
    dir,
    topic: topic ? topic : DEFAULT_SPOOL_TOPIC,
    titles: obj && 'titles' in obj ? titlesOf(obj.titles) : {},
    maxBytes,
  }
}

// --- one event per ticket ---------------------------------------------------------

export type Source = 'ntfy' | 'spool'
export type TicketRecord = {
  first: Source | 'seed'
  /** The note's own `created_at`, ms, when known. */
  created?: number
  /** When each source delivered it, ms. */
  ntfy?: number
  spool?: number
  seed?: number
}
export type Tickets = Record<string, TicketRecord>
export type DoorbellState = { v: 1; heartbeat: number; tickets: Tickets }

/** The ticket a ntfy message on the spool topic names (its `ticket: <id>` line), or null. */
export function ticketFromMessage(m: { topic: string; message: string }, cfg: SpoolConfig | null): string | null {
  if (cfg === null || m.topic !== cfg.topic) return null
  const hit = /^ticket: (\S+)$/m.exec(m.message)
  const t = hit?.[1]
  return t !== undefined && TICKET_RE.test(t) ? t : null
}

/** Note an arrival. `deliver` is true only for the first arrival of a ticket, from
 *  whichever source. Returns new tickets; the input is not changed. */
export function recordArrival(
  tickets: Tickets, ticket: string, source: Source, nowMs: number, createdMs?: number | null,
): { deliver: boolean; tickets: Tickets } {
  const had = tickets[ticket]
  if (had === undefined) {
    const rec: TicketRecord = { first: source, [source]: nowMs, ...(createdMs == null ? {} : { created: createdMs }) }
    return { deliver: true, tickets: { ...tickets, [ticket]: rec } }
  }
  if (had.first === 'seed' || had[source] !== undefined) return { deliver: false, tickets }
  const next: TicketRecord = { ...had, [source]: nowMs }
  if (next.created === undefined && createdMs != null) next.created = createdMs
  return { deliver: false, tickets: { ...tickets, [ticket]: next } }
}

/** Tickets that were already in the directory when the source was first switched
 *  on: known, never sent, and left out of the comparison. */
export function seedTickets(names: string[], nowMs: number): Tickets {
  const out: Tickets = {}
  for (const n of names) out[n] = { first: 'seed', seed: nowMs }
  return out
}

function firstSeen(r: TicketRecord): number {
  const ts = [r.ntfy, r.spool, r.seed].filter((x): x is number => x !== undefined)
  return ts.length === 0 ? 0 : Math.min(...ts)
}

/** Drop tickets first seen more than `keepMs` ago, then keep only the newest `maxEntries`. */
export function pruneTickets(
  tickets: Tickets, nowMs: number, keepMs: number = TICKET_KEEP_MS, maxEntries: number = TICKET_MAX_ENTRIES,
): Tickets {
  const kept = Object.entries(tickets).filter(([, r]) => nowMs - firstSeen(r) <= keepMs)
  kept.sort((a, b) => firstSeen(b[1]) - firstSeen(a[1]))
  return Object.fromEntries(kept.slice(0, maxEntries))
}

function isTicketRecord(x: unknown): x is TicketRecord {
  if (typeof x !== 'object' || x === null) return false
  if (!('first' in x && (x.first === 'ntfy' || x.first === 'spool' || x.first === 'seed'))) return false
  for (const k of ['created', 'ntfy', 'spool', 'seed']) {
    if (k in x && (x as Record<string, unknown>)[k] !== undefined && typeof (x as Record<string, unknown>)[k] !== 'number') return false
  }
  return true
}

/** Parse the state file. Null on junk, so the caller starts (and seeds) afresh. */
export function parseDoorbellState(raw: string): DoorbellState | null {
  let p: unknown
  try { p = JSON.parse(raw) } catch { return null }
  if (typeof p !== 'object' || p === null) return null
  if (!('v' in p) || p.v !== 1) return null
  if (!('heartbeat' in p && typeof p.heartbeat === 'number')) return null
  if (!('tickets' in p && typeof p.tickets === 'object' && p.tickets !== null)) return null
  const tickets: Tickets = {}
  for (const [k, v] of Object.entries(p.tickets)) {
    if (!isTicketRecord(v)) return null
    tickets[k] = v
  }
  return { v: 1, heartbeat: p.heartbeat, tickets }
}
