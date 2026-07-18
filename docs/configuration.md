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

## Environment overrides

Every config field can be overridden by an environment variable — handy for
testing or for running the standalone poller without touching your config file.

| Variable | Overrides | Meaning |
|----------|-----------|---------|
| `NTFY_BASE_URL` | `baseUrl` | ntfy server URL |
| `NTFY_TOPICS` | `topics` | comma-separated topic list |
| `NTFY_TOKEN` | — | bearer token (skips the keychain entirely) |
| `NTFY_STATE_DIR` | — | state/config directory (default `~/.claude/channels/ntfy`) |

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

## See also

- [usage.md](usage.md) — install and worked examples.
- [event-contract.md](event-contract.md) — the injected event format.
