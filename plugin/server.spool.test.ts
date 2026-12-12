// End to end: the real server over stdio, a fake ntfy server, a temp spool directory.
import { describe, test, expect, afterEach, setDefaultTimeout } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

type Ev = { content: string; meta: Record<string, string> }
const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()?.() })

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
async function until(f: () => boolean, ms = 8000): Promise<void> {
  for (const t = Date.now(); Date.now() - t < ms;) { if (f()) return; await sleep(50) }
  throw new Error('timed out')
}

/** A fake ntfy: serves the lines in `lines` once to each stream, then holds the stream open. */
function fakeNtfy(): { url: string; push: (o: object) => void } {
  const enc = new TextEncoder()
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const server = Bun.serve({
    port: 0,
    fetch: () => new Response(new ReadableStream<Uint8Array>({
      start(c) { streams.add(c); c.enqueue(enc.encode('{"event":"open"}\n')) },
    })),
  })
  cleanups.push(() => { void server.stop(true) })
  return {
    url: `http://localhost:${String(server.port)}`,
    push: (o) => { for (const c of streams) c.enqueue(enc.encode(JSON.stringify(o) + '\n')) },
  }
}

async function start(opts: { spool: boolean; seedFiles?: Record<string, string> }) {
  const root = mkdtempSync(join(tmpdir(), 'doorbell-e2e-'))
  cleanups.push(() => { rmSync(root, { recursive: true, force: true }) })
  const stateDir = join(root, 'state'); const cur = join(root, 'cur')
  mkdirSync(cur)
  for (const [n, c] of Object.entries(opts.seedFiles ?? {})) writeFileSync(join(cur, n), c)
  const ntfy = fakeNtfy()
  mkdirSync(stateDir)
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
    baseUrl: ntfy.url, topics: ['alerts'],
    ...(opts.spool ? { spool: { dir: cur, topic: 'alerts', titles: { note: 'x NOTE' } } } : {}),
  }))
  const events: Ev[] = []
  const client = new Client({ name: 'test', version: '0' })
  client.fallbackNotificationHandler = (n) => {
    if (n.method === 'notifications/claude/channel') events.push(n.params as unknown as Ev)
    return Promise.resolve()
  }
  const transport = new StdioClientTransport({
    command: 'bun', args: [join(import.meta.dir, 'server.ts')],
    env: { ...process.env as Record<string, string>, NTFY_STATE_DIR: stateDir, NTFY_TOKEN: 't', NTFY_SPOOL_DIR: opts.spool ? cur : '' },
    stderr: 'inherit',
  })
  await client.connect(transport)
  cleanups.push(() => { void client.close() })
  return { cur, stateDir, ntfy, events }
}
const note = (t: string, text = 'hi'): string =>
  JSON.stringify({ ticket: t, kind: 'note', project: 'p', created_at: new Date().toISOString(), text })
type Door = { heartbeat: number; tickets: Record<string, Record<string, unknown>> }
const readDoor = (dir: string): Door => JSON.parse(readFileSync(join(dir, 'doorbell.json'), 'utf8')) as Door

describe('spool source, end to end', () => {
  setDefaultTimeout(30_000)
  test('a new note file becomes one event; notes already there at the first start are not replayed', async () => {
    const s = await start({ spool: true, seedFiles: { 'old.json': note('old') } })
    await until(() => existsSync(join(s.stateDir, 'doorbell.json')))
    writeFileSync(join(s.cur, 'new1.json.tmp'), note('new1'))      // not a note file name: ignored
    writeFileSync(join(s.cur, 'new1.json'), note('new1', 'first'))
    await until(() => s.events.length === 1)
    await sleep(2500)                                              // two more scans: still one
    expect(s.events).toHaveLength(1)
    expect(s.events[0]?.content).toContain('ticket: new1')
    expect(s.events[0]?.content.startsWith('x NOTE\n')).toBe(true)
    expect(s.events[0]?.meta).toMatchObject({ topic: 'alerts', id: 'new1', source: 'spool' })
    const d = readDoor(s.stateDir)
    expect(d.tickets.old).toMatchObject({ first: 'seed' })
    expect(d.tickets.new1).toMatchObject({ first: 'spool' })
    expect(d.heartbeat).toBeGreaterThan(Date.now() - 20_000)
  })

  test('a ticket from the file and from ntfy is one event, the first arrival wins, both times are recorded', async () => {
    const s = await start({ spool: true })
    await until(() => existsSync(join(s.stateDir, 'doorbell.json')))
    await sleep(500)
    writeFileSync(join(s.cur, 'both.json'), note('both'))
    await until(() => s.events.length === 1)
    s.ntfy.push({ id: 'n1', time: Math.floor(Date.now() / 1000) + 1, event: 'message', topic: 'alerts', title: 'x NOTE', message: 'ticket: both\nkind: note' })
    await until(() => readDoor(s.stateDir).tickets.both?.ntfy !== undefined)
    expect(s.events).toHaveLength(1)
    expect(readDoor(s.stateDir).tickets.both).toMatchObject({ first: 'spool' })
    // another ntfy event of an unrelated ticket still goes through
    s.ntfy.push({ id: 'n2', time: Math.floor(Date.now() / 1000) + 2, event: 'message', topic: 'alerts', title: 'x NOTE', message: 'ticket: only-ntfy\nkind: note' })
    await until(() => s.events.length === 2)
    expect(readDoor(s.stateDir).tickets['only-ntfy']).toMatchObject({ first: 'ntfy' })
    // and the file for it arrives later: no second event
    writeFileSync(join(s.cur, 'only-ntfy.json'), note('only-ntfy'))
    await until(() => readDoor(s.stateDir).tickets['only-ntfy']?.spool !== undefined)
    expect(s.events).toHaveLength(2)
  })

  test('with the source off, ntfy events pass as before and no doorbell file appears', async () => {
    const s = await start({ spool: false })
    await sleep(500)
    s.ntfy.push({ id: 'n1', time: Math.floor(Date.now() / 1000) + 1, event: 'message', topic: 'alerts', message: 'ticket: t1' })
    await until(() => s.events.length === 1)
    expect(existsSync(join(s.stateDir, 'doorbell.json'))).toBe(false)
  })
})
