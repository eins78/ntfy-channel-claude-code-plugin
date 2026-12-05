# ntfy-channel — developer reference

Internals of the [Claude Code channel](https://code.claude.com/docs/en/channels)
plugin that subscribes to [ntfy](https://ntfy.sh) topics and injects new
messages into the running session. For install, configuration, and usage, see
the [root README](../README.md).

**Documentation index:**

- [../docs/configuration.md](../docs/configuration.md) — configuration reference.
- [../docs/usage.md](../docs/usage.md) — install + worked examples.
- [../docs/event-contract.md](../docs/event-contract.md) — the injected event format.

This page focuses on **implementation internals**; the user-facing detail lives
in `docs/`.

## Architecture

A long-lived MCP **stdio** server (spawned by Claude Code via `.mcp.json`)
declares `capabilities.experimental['claude/channel']`, holds one streaming
HTTP connection to `https://<baseUrl>/<topics>/json`, and calls
`mcp.notification({ method: 'notifications/claude/channel', … })` for each new
message. A `since=` watermark in `state.json` prevents re-injection across
restarts.

```
ntfy server  ──stream JSON──▶  server.ts  ──MCP notification──▶  Claude session
  (topics)                    (watermark)                    <channel source="ntfy" …>
```

The MCP **server name is `ntfy`**, so events render as
`<channel source="ntfy" topic="…" …>`. One server handles N topics; the `topic`
attribute distinguishes them.

Code layout:

- `lib.ts` — pure logic, no I/O: event mapping, sanitization, watermark math,
  and the stream path (`consumeStream` splits the stream into lines,
  `classifyLine` applies the allowlist gate and dedup); the caller passes in the
  stream and the per-event side effects.
- `server.ts` — config/token/state loading, MCP wiring, subscription loop
  (fetch, reconnect, send and persist each event), lifecycle handling.
- `server.test.ts` — unit tests for the pure logic.
- `doorbell.ts` / `spool.ts` — the optional spool source: pure logic (note parsing, event
  mapping, one-event-per-ticket bookkeeping) and the directory I/O. Tests:
  `doorbell.test.ts`, `spool.test.ts`, and `server.spool.test.ts` (the real server over stdio
  against a fake ntfy and a temp directory). User docs:
  [../docs/configuration.md](../docs/configuration.md#spool-source-optional).

## Loading & configuration

Loading needs both the plugin enabled (`enabledPlugins`) and the
`--dangerously-load-development-channels` flag, because a self-built channel
isn't on Anthropic's curated allowlist. Config lives in
`~/.claude/channels/ntfy/config.json` and the token is resolved at runtime
(env `NTFY_TOKEN`, else the OS keychain). Both are documented in full in
[../docs/usage.md](../docs/usage.md) and
[../docs/configuration.md](../docs/configuration.md) — not repeated here.

Two internal notes worth calling out:

- `--channels` and `--dangerously-load-development-channels` are separate lists;
  approved channels stay on `--channels`, this dev channel goes on the dangerous
  flag, and both coexist on one invocation.
- The token is **never written to any file** — secrets live only in the
  environment or the keychain, resolved at startup.

## State & dedup (`state.json`)

```json
{ "since": 1784364083, "seenIds": ["m4X7…"] }
```

- `since` = highest ntfy `time` (unix seconds) ever injected. Reconnects use
  `?since=<since>`; ntfy returns messages with `time >= since` (inclusive), so
  `seenIds` holds the ids already injected **at exactly that second** to
  suppress the re-delivered overlap. Written atomically (tmp + rename) after
  each inject.
- **First-ever run** (no state file): `since` is seeded to *now* and nothing is
  injected — this prevents replaying ntfy's message cache (up to 168 h) into
  the session on first start.

## Injection mapping

The mapping from ntfy message to the rendered
`<channel source="ntfy" …>` event — content rule, meta fields, sanitization,
and the untrusted-content contract — is the plugin's public "API" and is
documented in full in [../docs/event-contract.md](../docs/event-contract.md).

Implementation-side: `toChannelEvent()` in `lib.ts` builds the `{content, meta}`
pair; `sanitize()` strips `[<>\[\]\r\n;]` from title and tags, and
`sanitizeAttribute()` also `"` from tags; `escapeChannelTags()` puts a
backslash after the `<` of channel tag text in the content and tags; the server's
`instructions` (`SERVER_INSTRUCTIONS` in `lib.ts`) carry the one-way/untrusted contract into
Claude's system prompt.

## Lifecycle

The server dies with the session (no zombie pollers): it shuts down on stdin
end/close, `SIGTERM`/`SIGINT`/`SIGHUP`, and a 5-second re-parenting check
(exits if its parent PID changes). Dropped subscription streams reconnect with
linear backoff, capped at 30 s, resuming from the watermark.

## Testing

**Standalone poller** (no Claude Code) — validates subscribe/dedup/state:

```bash
cd plugin
NTFY_STATE_DIR=/tmp/ntfy-test NTFY_TOPICS=my-test-topic bun server.ts   # leave running
# in another shell:
curl -H "Authorization: Bearer $NTFY_TOKEN" -d "smoke test" https://ntfy.sh/my-test-topic
# watch the watermark advance in /tmp/ntfy-test/state.json
```

**In a scratch Claude Code session** — validates injection:

```bash
NTFY_TOPICS=my-test-topic claude --model haiku \
  --dangerously-load-development-channels plugin:ntfy-channel@ntfy-channel-marketplace \
  --settings '{"enabledPlugins":{"ntfy-channel@ntfy-channel-marketplace":true}}'
# dismiss the dev-channels warning (Enter), then publish; expect `← ntfy: …`
```

**Unit tests** (pure logic): `cd plugin && bun test` ·
**Typecheck:** `bunx tsc --noEmit`

**Property tests** (`stream.property.test.ts`, [fast-check](https://fast-check.dev/)):
generated ntfy JSON lines through `classifyLine` and through `consumeStream`
with a fake stream (no network): nothing throws, chunking does not matter, only
allowlisted topics pass, title and tags stay in place, and dedup follows the
watermark rule over restarts and reconnects. They run in `bun test`; for a
long run use `FC_RUNS=10000 bun test`, and `FC_STATS=1` prints what the
generators produce.

## Design notes

Modeled on the official telegram channel plugin's notification contract and
shutdown handling, minus the two-way / PID-orphan machinery — this channel is
deliberately **one-way and minimal**. TypeScript on Bun with no build step,
matching the official channel-plugin convention.
