# Configuration reference

Everything that controls how the ntfy channel connects, authenticates, and
tracks state. For a quick start, see the [root README](../README.md); this page
is the exhaustive reference.

## Config file

The server reads `~/.claude/channels/ntfy/config.json`. This is **runtime data,
not part of the repo** — you create it yourself. Keep the directory locked down:

```bash
mkdir -p ~/.claude/channels/ntfy && chmod 700 ~/.claude/channels/ntfy
```

```json
{
  "baseUrl": "https://ntfy.sh",
  "tokenKeychainAccount": "ntfy-token",
  "topics": ["alerts"]
}
```

### `baseUrl`

The ntfy server to stream from. The server opens one streaming connection to
`<baseUrl>/<topics>/json`.

- **Public ntfy:** `https://ntfy.sh` (the default if unset).
- **Self-hosted:** point it at your own instance, e.g.
  `https://ntfy.example.com`. Any ntfy server that speaks the standard
  [streaming JSON API](https://docs.ntfy.sh/subscribe/api/#json-stream) works.

No trailing slash. Must include the scheme (`https://`).

### `tokenKeychainAccount`

The OS keychain account name that holds your ntfy access token. Default
`ntfy-token`. Only used on macOS and only when `NTFY_TOKEN` is not set — see
[Token & authentication](#token--authentication) below.

### `topics`

The list of ntfy topics to subscribe to. This field does double duty:

1. **Subscription** — the server subscribes to exactly these topics.
2. **Allowlist gate** — any incoming message whose `topic` isn't in this list
   is dropped before injection. ntfy has no per-sender identity, so the trust
   boundary is "who can publish to an allowlisted topic on your ntfy server."

At least one topic is required. If `topics` is empty (and `NTFY_TOPICS` is
unset), the server prints an error and exits.

### `spool` (optional)

A second way in besides ntfy: a directory your own tooling writes JSON note files
into. Off unless `dir` is set. See [Spool source](#spool-source-optional) below.

```json
{ "spool": { "dir": "/path/to/spool/cur", "topic": "alerts", "titles": { "note": "NOTE" } } }
```

## Environment overrides

Every config field can be overridden by an environment variable — handy for
testing or for running the standalone poller without touching your config file.

| Variable | Overrides | Meaning |
|----------|-----------|---------|
| `NTFY_BASE_URL` | `baseUrl` | ntfy server URL |
| `NTFY_TOPICS` | `topics` | comma-separated topic list |
| `NTFY_TOKEN` | — | bearer token (skips the keychain entirely) |
| `NTFY_STATE_DIR` | — | state/config directory (default `~/.claude/channels/ntfy`) |
| `NTFY_SPOOL_DIR` | `spool.dir` | spool directory to watch; set to empty to switch the source off |

`NTFY_TOPICS` is split on commas and trimmed, e.g. `NTFY_TOPICS=alerts,ci`.

## Token & authentication

**A token is optional.** Whether you need one depends on your server:

- **Public ntfy.sh (the default) — no token needed.** Public topics allow
  anonymous subscription, so an out-of-the-box install works with no token
  configured. The server connects unauthenticated and logs a one-line notice.
- **Private / self-hosted / authenticated servers — token required.** If your
  server enforces access control, you must supply a token or the subscription
  will be rejected (e.g. HTTP 401/403).

When a token *is* configured, it's sent as `Authorization: Bearer <token>` on
the streaming request; when none is found, no `Authorization` header is sent.

Resolution order at startup:

1. **`NTFY_TOKEN`** environment variable, if set — used directly.
2. Otherwise, the **OS keychain** account named by `tokenKeychainAccount`
   (macOS only): `security find-generic-password -a <account> -w`.
3. Otherwise, **no token** — connect unauthenticated (fine for public ntfy.sh).

The token is read at runtime and **never written to any file** by this plugin.

### Example: public ntfy.sh (no token)

```json
{ "baseUrl": "https://ntfy.sh", "topics": ["alerts"] }
```

Nothing else to configure — subscribe a public topic and publish to it.

### Example: private / self-hosted (token required)

```json
{ "baseUrl": "https://ntfy.example.com", "tokenKeychainAccount": "ntfy-token", "topics": ["alerts"] }
```

…with the token stored in the keychain (below) or provided via `NTFY_TOKEN`.

### Getting an ntfy access token

On ntfy, tokens are created per user. On a self-hosted server:

```bash
ntfy token add <username>          # prints a tk_… token
```

On ntfy.sh, create an account and generate a token from the web app
(Account → Access tokens). See the
[ntfy access-token docs](https://docs.ntfy.sh/config/#access-tokens).

The token needs at least read access to the topics in your `topics` list.

### Storing the token — macOS

```bash
security add-generic-password -a ntfy-token -s "ntfy access token" -w <your-token>
```

The `-a` account (`ntfy-token`) must match `tokenKeychainAccount` in your
config. Retrieve/verify with:

```bash
security find-generic-password -a ntfy-token -w
```

### Storing the token — non-macOS

There is no keychain path off macOS. Provide the token via the environment
instead:

```bash
export NTFY_TOKEN=tk_your_token_here
```

Set it wherever the Claude Code session (and thus the MCP server) inherits its
environment — your shell profile, a systemd unit, a `.env` you source, etc.
Keep it out of version control.

## Creating and subscribing to a topic

ntfy topics are created implicitly — there's nothing to provision. Pick a name,
put it in `topics`, and publish to it:

```bash
curl -H "Authorization: Bearer $NTFY_TOKEN" -d "hello" https://ntfy.sh/alerts
```

Choose topic names that are hard to guess if you rely on the topic itself as
part of your access control (again: on a token-gated server the token is the
real gate). See [usage.md](usage.md) for worked publishing examples.

## State directory & watermark

The server keeps a small state file at `<NTFY_STATE_DIR>/state.json` (default
`~/.claude/channels/ntfy/state.json`):

```json
{ "since": 1784364083, "seenIds": ["m4X7…"] }
```

- `since` — the highest ntfy message timestamp (unix seconds) ever injected.
  Reconnects resume from here (`?since=<since>`).
- `seenIds` — the message ids already injected at exactly that second, so the
  inclusive `since` boundary doesn't re-deliver them.

The file is written atomically (temp file + rename) after each injection and is
created automatically. On the **first-ever run** with no state file, `since` is
seeded to *now* and nothing is injected — so ntfy's server-side message cache
(up to 168 h) is never replayed into a fresh session.

To reset the channel (forget everything and re-seed on next start), stop the
session and delete `state.json`.

## Spool source (optional)

For notes that already sit on the same machine as the session, a local source can
ring the session without a ntfy round trip. Set `spool.dir` (an absolute path) and the
server watches that directory, once a second, for new `<ticket>.json` files and sends
each into the session as a `claude/channel` event, **in the same shape as the ntfy
event** for that note. With `spool.dir` unset nothing of this runs and the plugin
behaves as before.

| Field | Default | Meaning |
|-------|---------|---------|
| `dir` | — (off) | absolute path of the directory to watch |
| `topic` | `spool` | the `topic` attribute of these events, and the ntfy topic whose messages count as the same notes |
| `titles` | `{}` | event title per note `kind`; `"*"` is the fallback, then the kind itself |
| `maxBytes` | 262144 | largest note file read; a larger file is skipped (one line on stderr) |

**What a note file is.** One JSON object per file, named `<ticket>.json`, with
`ticket` (equal to the file name), `kind` (string), and optionally `project`,
`created_at` (ISO time), `text` and, for `kind: "answer"`, `answer: { ask, choice[] }`.
A file whose `ticket` differs from its name is ignored. The event content is the title,
then the lines `ticket:`, `kind:`, `project:`, `file:`, `sig:`, an optional `answer:`
and `text:` (first 300 characters), with the same escaping as every event. The `sig:`
line always reads `not checked by the doorbell`: **the source verifies nothing**, it
only rings. Whoever acts on a note must check it themselves, as with a ntfy event.

**Safety.** Only regular files directly in the directory are read: no symlink (the
directory itself too), no FIFO, nothing larger than `maxBytes`, no name outside
`[A-Za-z0-9._:-]`, no path. The directory should be writable only by you.

**One event per ticket.** If a ticket arrives from both sources (a ntfy message on
`topic` whose body has a `ticket: <id>` line, and the file), the session gets the
first one only. The state file `<NTFY_STATE_DIR>/doorbell.json` records, per ticket,
which source came first and when each source delivered it (ms since epoch, plus the
note's own `created` time), for 14 days:

```json
{ "v": 1, "heartbeat": 1796477700000,
  "tickets": { "2026-12-05T13:25:37.125Z-405574e9": { "first": "spool", "created": 1796477137125, "spool": 1796477138020, "ntfy": 1796477138410 } } }
```

`heartbeat` is the time of the last scan that could list the directory (written at
most every 15 s): a monitor can alert when it goes stale. On the first start with the
source on, the notes already in the directory are recorded as `"first": "seed"` and
are not sent. Both sources use the same trust level: a ntfy message that names a
ticket before its file exists is delivered like any ntfy message, and the file's
own event is then suppressed.

**Restart needed.** The config is read at start, like the topics.

## See also

- [usage.md](usage.md) — install and worked examples.
- [event-contract.md](event-contract.md) — the injected event format.
