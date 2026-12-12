import { describe, test, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, writeFileSync, symlinkSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { spawnSync } from 'child_process'
import { listSpool, readBounded, readSpoolNote } from './spool.ts'
import { DEFAULT_SPOOL_MAX_BYTES, type SpoolConfig } from './doorbell.ts'

let root = ''
let cur = ''
const cfg = (over: Partial<SpoolConfig> = {}): SpoolConfig =>
  ({ dir: cur, topic: 't', titles: {}, maxBytes: DEFAULT_SPOOL_MAX_BYTES, ...over })
const note = (t: string): string => JSON.stringify({ ticket: t, kind: 'note', text: 'hi' })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'doorbell-'))
  cur = join(root, 'cur')
  mkdirSync(cur)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('listSpool', () => {
  test('lists plain .json files only, sorted', () => {
    writeFileSync(join(cur, 'b.json'), note('b'))
    writeFileSync(join(cur, 'a.json'), note('a'))
    writeFileSync(join(cur, 'a.json.minisig'), 'sig')
    writeFileSync(join(cur, '.tmp.json'), note('x'))
    mkdirSync(join(cur, 'sub'))
    expect(listSpool(cfg())).toEqual({ files: [{ fileName: 'a.json', ticket: 'a' }, { fileName: 'b.json', ticket: 'b' }] })
  })
  test('an empty directory lists nothing', () => {
    expect(listSpool(cfg())).toEqual({ files: [] })
  })
  test('a missing directory is an error, not an empty list', () => {
    expect(listSpool(cfg({ dir: join(root, 'nope') }))).toEqual({ error: 'ENOENT' })
  })
  test('a directory that is a symlink is refused', () => {
    const link = join(root, 'link')
    symlinkSync(cur, link)
    writeFileSync(join(cur, 'a.json'), note('a'))
    expect('error' in listSpool(cfg({ dir: link }))).toBe(true)
  })
})

describe('readBounded', () => {
  test('reads a regular file', () => {
    writeFileSync(join(cur, 'a.json'), 'hello')
    expect(readBounded(join(cur, 'a.json'), 100)).toBe('hello')
  })
  test('null for a file over the cap, and one exactly at the cap is read', () => {
    writeFileSync(join(cur, 'a.json'), 'x'.repeat(11))
    expect(readBounded(join(cur, 'a.json'), 10)).toBeNull()
    expect(readBounded(join(cur, 'a.json'), 11)).toBe('x'.repeat(11))
  })
  test('null for a symlink, even to a good file', () => {
    writeFileSync(join(root, 'real'), 'hello')
    symlinkSync(join(root, 'real'), join(cur, 'a.json'))
    expect(readBounded(join(cur, 'a.json'), 100)).toBeNull()
  })
  test('null for a FIFO, without blocking', () => {
    const p = join(cur, 'a.json')
    expect(spawnSync('mkfifo', [p]).status).toBe(0)
    expect(readBounded(p, 100)).toBeNull()
  })
  test('null for a file that is gone', () => {
    expect(readBounded(join(cur, 'gone.json'), 100)).toBeNull()
  })
})

describe('readSpoolNote', () => {
  test('a good note', () => {
    writeFileSync(join(cur, 'a.json'), note('a'))
    const r = readSpoolNote(cfg(), { fileName: 'a.json', ticket: 'a' })
    expect(r.kind === 'note' && r.note.ticket).toBe('a')
  })
  test('a symlink, an oversize file and a note naming another ticket are skipped', () => {
    writeFileSync(join(root, 'real.json'), note('l'))
    symlinkSync(join(root, 'real.json'), join(cur, 'l.json'))
    writeFileSync(join(cur, 'big.json'), note('big') + ' '.repeat(100))
    writeFileSync(join(cur, 'c.json'), note('other'))
    expect(readSpoolNote(cfg(), { fileName: 'l.json', ticket: 'l' })).toEqual({ kind: 'skip', reason: 'not-a-regular-file-or-too-big' })
    expect(readSpoolNote(cfg({ maxBytes: 50 }), { fileName: 'big.json', ticket: 'big' })).toEqual({ kind: 'skip', reason: 'not-a-regular-file-or-too-big' })
    expect(readSpoolNote(cfg(), { fileName: 'c.json', ticket: 'c' })).toEqual({ kind: 'skip', reason: 'not-a-note' })
  })
})
