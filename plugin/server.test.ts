import { describe, test, expect } from 'bun:test'
import { toChannelEvent, sanitize, nextState, isSeen, type NtfyMessage, type State } from './lib.ts'

describe('toChannelEvent', () => {
  const msg: NtfyMessage = {
    id: 'abc123', time: 1784364083, event: 'message',
    topic: 'grafana-alerts', title: 'FIRING: disk full',
    message: 'kop1 /data 95%', priority: 4, tags: ['warning', 'rotating_light'],
  }
  test('maps title+message into content, fields into string meta', () => {
    const ev = toChannelEvent(msg)
    expect(ev.content).toBe('FIRING: disk full\nkop1 /data 95%')
    expect(ev.meta).toEqual({
      topic: 'grafana-alerts', id: 'abc123',
      ts: '2026-07-18T08:41:23.000Z', priority: '4',
      tags: 'warning,rotating_light',
    })
  })
  test('omits absent optional fields from meta', () => {
    const ev = toChannelEvent({ id: 'x', time: 1784364083, event: 'message', topic: 't', message: 'm' })
    expect(ev.content).toBe('m')
    expect(Object.keys(ev.meta).sort()).toEqual(['id', 'topic', 'ts'])
  })
  test('sanitizes tag-breaking chars in title', () => {
    const ev = toChannelEvent({ ...msg, title: 'a<b>[c]\r\nd;e' })
    expect(ev.content.split('\n')[0]).toBe('a_b__c___d_e')
  })
})

describe('sanitize', () => {
  test('replaces <>[]\\r\\n; with underscore', () => {
    expect(sanitize('a<b>c[d]e\rf\ng;h')).toBe('a_b_c_d_e_f_g_h')
  })
})

describe('nextState', () => {
  const s: State = { since: 100, seenIds: ['a'] }
  test('newer message advances since and resets seenIds', () => {
    expect(nextState(s, { id: 'b', time: 101 })).toEqual({ since: 101, seenIds: ['b'] })
  })
  test('same-second message appends id', () => {
    expect(nextState(s, { id: 'b', time: 100 })).toEqual({ since: 100, seenIds: ['a', 'b'] })
  })
})

describe('isSeen', () => {
  const s: State = { since: 100, seenIds: ['a'] }
  test('duplicate at watermark second is seen', () => {
    expect(isSeen(s, { id: 'a', time: 100 })).toBe(true)   // duplicate
    expect(isSeen(s, { id: 'b', time: 100 })).toBe(false)  // new id, same second
    expect(isSeen(s, { id: 'z', time: 99 })).toBe(true)    // older than watermark
  })
})
