// lib.ts — pure logic for the ntfy channel server. No I/O here.
export type NtfyMessage = {
  id: string; time: number; event: string; topic: string
  message: string; title?: string; priority?: number; tags?: string[]
}
export type State = { since: number; seenIds: string[] }
export type ChannelEvent = { content: string; meta: Record<string, string> }

export function sanitize(s: string): string {
  return s.replace(/[<>\[\]\r\n;]/g, '_')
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
