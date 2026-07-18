// lib.ts — pure logic for the ntfy channel server. No I/O here.
export type NtfyMessage = {
  id: string; time: number; event: string; topic: string
  message: string; title?: string; priority?: number; tags?: string[]
}
export type State = { since: number; seenIds: string[] }
export type ChannelEvent = { content: string; meta: Record<string, string> }

export type NtfyConfig = { baseUrl: string; tokenKeychainAccount: string; topics: string[] }

/** Public-ntfy default so an unconfigured install never targets a private server. */
export const DEFAULT_BASE_URL = 'https://ntfy.sh'
/** Generic keychain account default; adopters set their own via config or env. */
export const DEFAULT_KEYCHAIN_ACCOUNT = 'ntfy-token'

/** Reconnect backoff: linear ramp per attempt, capped at 30s. */
export function backoffDelayMs(attempt: number): number {
  return Math.min(1000 * Math.max(attempt, 1), 30000)
}

/** Request headers for the ntfy stream. Sends Authorization only when a token is
 *  configured — so a default install works unauthenticated against public
 *  ntfy.sh, while private/self-hosted servers still authenticate. */
export function authHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function sanitize(s: string): string {
  return s.replace(/[<>[\]\r\n;]/g, '_')
}

export function toChannelEvent(m: NtfyMessage): ChannelEvent {
  const title = m.title ? sanitize(m.title) : undefined
  return {
    content: title ? `${title}\n${m.message}` : m.message,
    meta: {
      topic: m.topic,
      id: m.id,
      ts: new Date(m.time * 1000).toISOString(),
      ...(m.priority != null ? { priority: String(m.priority) } : {}),
      ...(m.tags?.length ? { tags: sanitize(m.tags.join(',')) } : {}),
    },
  }
}

export function isSeen(s: State, m: { id: string; time: number }): boolean {
  if (m.time < s.since) return true
  if (m.time === s.since) return s.seenIds.includes(m.id)
  return false
}

export function nextState(s: State, m: { id: string; time: number }): State {
  if (m.time > s.since) return { since: m.time, seenIds: [m.id] }
  return { since: s.since, seenIds: [...s.seenIds, m.id] }
}

// --- boundary parsing / validation (untrusted input) -------------------------

function isStringArray(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((e: unknown) => typeof e === 'string')
}

/** Structural guard for a raw ntfy stream object. Validates required fields and,
 *  when present, the optional ones — so downstream code can trust the shape. */
export function isNtfyMessage(x: unknown): x is NtfyMessage {
  if (typeof x !== 'object' || x === null) return false
  if (!('id' in x && typeof x.id === 'string')) return false
  if (!('time' in x && typeof x.time === 'number')) return false
  if (!('event' in x && typeof x.event === 'string')) return false
  if (!('topic' in x && typeof x.topic === 'string')) return false
  if (!('message' in x && typeof x.message === 'string')) return false
  if ('title' in x && x.title !== undefined && typeof x.title !== 'string') return false
  if ('priority' in x && x.priority !== undefined && typeof x.priority !== 'number') return false
  if ('tags' in x && x.tags !== undefined && !isStringArray(x.tags)) return false
  return true
}

/** Parse persisted watermark state. Returns null on invalid JSON or bad shape,
 *  so the caller can seed a fresh watermark. */
export function parseState(raw: string): State | null {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return null }
  if (typeof parsed !== 'object' || parsed === null) return null
  if (!('since' in parsed && typeof parsed.since === 'number')) return null
  if (!('seenIds' in parsed && isStringArray(parsed.seenIds))) return null
  return { since: parsed.since, seenIds: parsed.seenIds }
}

/** Parse one line of the ntfy JSON stream. Returns null on invalid JSON or a
 *  shape that isn't a well-formed message (keep_alive/open frames, garbage). */
export function parseNtfyLine(line: string): NtfyMessage | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: unknown
  try { parsed = JSON.parse(trimmed) } catch { return null }
  return isNtfyMessage(parsed) ? parsed : null
}

/** Extract the known config fields from parsed config.json content, ignoring
 *  anything malformed. Never throws; unknown/invalid input yields an empty config. */
export function parseConfigFile(raw: string): Partial<NtfyConfig> {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (typeof parsed !== 'object' || parsed === null) return {}
  const out: Partial<NtfyConfig> = {}
  if ('baseUrl' in parsed && typeof parsed.baseUrl === 'string') out.baseUrl = parsed.baseUrl
  if ('tokenKeychainAccount' in parsed && typeof parsed.tokenKeychainAccount === 'string') {
    out.tokenKeychainAccount = parsed.tokenKeychainAccount
  }
  if ('topics' in parsed && isStringArray(parsed.topics)) out.topics = parsed.topics
  return out
}

function splitTopics(csv: string | undefined): string[] | undefined {
  if (csv === undefined) return undefined
  return csv.split(',').map(t => t.trim()).filter(Boolean)
}

/** Resolve the effective config from env overrides + file, applying defaults.
 *  Precedence per field: env > file > default. Topics: env (if NTFY_TOPICS set,
 *  even to empty) > file > []. Pure — the caller performs the I/O. */
export function resolveConfig(
  env: { baseUrl?: string | undefined; topics?: string | undefined },
  file: Partial<NtfyConfig>,
): NtfyConfig {
  return {
    baseUrl: env.baseUrl ?? file.baseUrl ?? DEFAULT_BASE_URL,
    tokenKeychainAccount: file.tokenKeychainAccount ?? DEFAULT_KEYCHAIN_ACCOUNT,
    topics: splitTopics(env.topics) ?? file.topics ?? [],
  }
}
