// spool.ts — the I/O of the spool source: list the directory, read note files safely.
// The directory is host-written; still, nothing here follows a symlink, blocks on a
// FIFO, reads past the size cap or leaves the directory.
import { closeSync, constants as fsConstants, fstatSync, openSync, readSync, readdirSync } from 'fs'
import { join } from 'path'
import { isSpoolFileName, parseSpoolNote, type SpoolConfig, type SpoolNote } from './doorbell.ts'

/** A regular file read whole, at most `cap` bytes. Never through a symlink, never
 *  blocking on a FIFO. Null when it is not a regular file or is larger than `cap`
 *  (also when it grows past the cap while read). Throws on other I/O errors. */
export function readBounded(path: string, cap: number): string | null {
  let fd: number
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'ENOENT') return null // a symlink, or gone since the listing
    throw err
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || st.size > cap) return null
    const buf = Buffer.alloc(cap + 1)
    let n = 0
    for (let r = 1; r > 0 && n < buf.length; n += r) r = readSync(fd, buf, n, buf.length - n, null)
    return n > cap ? null : buf.subarray(0, n).toString('utf8')
  } finally {
    closeSync(fd)
  }
}

export type SpoolFile = { fileName: string; ticket: string }
export type SpoolListing = { files: SpoolFile[] } | { error: string }

/** The plain note files in the directory: names that pass `isSpoolFileName`.
 *  The directory itself is opened without following a symlink first. */
export function listSpool(cfg: SpoolConfig): SpoolListing {
  try {
    const fd = openSync(cfg.dir, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW)
    closeSync(fd)
    const files = readdirSync(cfg.dir).filter(isSpoolFileName).sort()
      .map(fileName => ({ fileName, ticket: fileName.slice(0, -'.json'.length) }))
    return { files }
  } catch (err) {
    return { error: (err as NodeJS.ErrnoException).code ?? String(err) }
  }
}

export type ReadResult =
  | { kind: 'note'; note: SpoolNote }
  | { kind: 'skip'; reason: 'not-a-regular-file-or-too-big' | 'not-a-note' }

/** Read and parse one listed file. */
export function readSpoolNote(cfg: SpoolConfig, f: SpoolFile): ReadResult {
  const raw = readBounded(join(cfg.dir, f.fileName), cfg.maxBytes)
  if (raw === null) return { kind: 'skip', reason: 'not-a-regular-file-or-too-big' }
  const note = parseSpoolNote(raw, f.fileName)
  return note === null ? { kind: 'skip', reason: 'not-a-note' } : { kind: 'note', note }
}
