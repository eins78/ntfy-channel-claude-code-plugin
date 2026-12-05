# ntfy-channel

A [Claude Code channel](https://code.claude.com/docs/en/channels) plugin that
subscribes to [ntfy](https://ntfy.sh) topics and injects each new message into
your running Claude Code session as a `<channel source="ntfy">` event — live,
as it happens.

**Why?** Anything that can POST to ntfy can now reach your agent in real time:
Grafana alerts, CI failures, home-automation events, cron job results, webhook
relays. Instead of polling or pasting alerts in by hand, the agent simply sees
them arrive and can react per your standing instructions.

**One-way by design.** Alerts flow *in*; there is no reply tool. The plugin is
deliberately minimal: a small MCP stdio server, a watermark file, and nothing
else.

```
  ntfy topic(s)          MCP stdio server              Claude Code session
┌───────────────┐      ┌─────────────────┐      ┌────────────────────────────┐
│ https://ntfy… │ ───▶ │    server.ts    │ ───▶ │ <channel source="ntfy"     │
│   "alerts"    │ JSON │ (watermark +    │ MCP  │   topic="alerts" …>        │
│               │stream│  dedup state)   │ note │ FIRING: disk almost full   │
└───────────────┘      └─────────────────┘      └────────────────────────────┘
```

## Install

Add the marketplace and install the plugin:

```bash
claude plugin marketplace add eins78/ntfy-channel-claude-code-plugin
claude plugin install ntfy-channel@ntfy-channel-marketplace
```

> **Heads-up — Claude Code channels are in research preview.** While the
> feature is in preview, *no* third-party channel is on Anthropic's curated
> allowlist, so **every** self-distributed channel plugin — not just this one —
> needs the `--dangerously-load-development-channels` flag to load. The flag
> reflects the preview state of the channels feature, not anything unsafe about
> ntfy-channel specifically (the server is a handful of readable files in this
> repo). Expect the requirement to relax once channels graduate from preview.

Because a self-built channel is **not** on Anthropic's curated channel
allowlist, loading it takes two complementary (not redundant) things on the
`claude` invocation:

1. **Enable the plugin** so its MCP server spawns (via `enabledPlugins` in your
   settings, or e.g. `--settings '{"enabledPlugins":{"ntfy-channel@ntfy-channel-marketplace":true}}'`).
2. **Authorize channel injection** with the development-channels flag:

   ```bash
   claude --dangerously-load-development-channels plugin:ntfy-channel@ntfy-channel-marketplace
   ```

The dev flag shows a full-screen warning once per session start; the safe
option is preselected, so a single `Enter` dismisses it. Headless `-p` sessions
show no dialog.

**Dropping the flag (Team/Enterprise orgs).** If your organization runs Claude
Code with managed settings, an admin can add this plugin to
`allowedChannelPlugins`; members then load it with a plain
`--channels plugin:ntfy-channel@ntfy-channel-marketplace` — no dev flag needed.
See [Anthropic's channel docs](https://code.claude.com/docs/en/channels) for the
allowlist format.

**Requirements:** [Bun](https://bun.sh) (the server runs directly on Bun, no
build step).

Full install walkthrough with the flags explained: [docs/usage.md](docs/usage.md).

## Configuration

Create `~/.claude/channels/ntfy/config.json` (runtime data — not part of the
repo; keep the directory `chmod 700`):

```json
{
  "baseUrl": "https://ntfy.sh",
  "tokenKeychainAccount": "ntfy-token",
  "topics": ["alerts"]
}
```

- **`baseUrl`** — your ntfy server. Defaults to the public
  [ntfy.sh](https://ntfy.sh); point it at your own instance
  (e.g. `https://ntfy.example.com`) if you self-host.
- **`topics`** — the topics to subscribe to. This is also an **allowlist
  gate**: the server drops any message whose `topic` isn't in this list. ntfy
  has no per-sender identity, so the trust boundary is "who can publish to an
  allowlisted topic on your ntfy server."
- **`tokenKeychainAccount`** — the OS keychain account holding your ntfy
  access token (default `ntfy-token`). **A token is optional**: public ntfy.sh
  topics need none, so a default install works out of the box; private or
  self-hosted servers require one. Token resolution at startup:
  1. `NTFY_TOKEN` environment variable, if set;
  2. otherwise the OS keychain (macOS: `security find-generic-password -a <account> -w`);
  3. otherwise **no token** — connect unauthenticated (fine for public ntfy.sh).

  When set, the token is sent as `Authorization: Bearer <token>`; when absent,
  no auth header is sent. It's read at runtime and **never written to any
  file**. To store it on macOS:

  ```bash
  security add-generic-password -a ntfy-token -s "ntfy access token" -w <your-token>
  ```

### Environment overrides

| Variable | Meaning |
|----------|---------|
| `NTFY_BASE_URL` | override `baseUrl` |
| `NTFY_TOPICS` | comma-separated topics (overrides config `topics`) |
| `NTFY_TOKEN` | bearer token (skips the keychain) |
| `NTFY_STATE_DIR` | override the state/config directory (default `~/.claude/channels/ntfy`) |

Full details — self-hosting, token setup, non-macOS, state file — in
[docs/configuration.md](docs/configuration.md).

## Usage

With the session running, publish a test message to one of your topics:

```bash
curl -H "Authorization: Bearer $NTFY_TOKEN" \
     -H "Title: FIRING: disk almost full" \
     -H "Priority: 4" -H "Tags: warning" \
     -d "server1 /data 95% used" \
     https://ntfy.sh/alerts
```

Seconds later the session sees:

```
<channel source="ntfy" topic="alerts" id="abc123" ts="2026-07-18T08:41:23.000Z" priority="4" tags="warning">
FIRING: disk almost full
server1 /data 95% used
</channel>
```

One server handles any number of topics; the `topic` attribute tells them
apart. The full event format — content mapping, meta fields, sanitization — is
in [docs/event-contract.md](docs/event-contract.md); more worked examples
(shell, CI, Grafana) are in [docs/usage.md](docs/usage.md).

**Untrusted-content contract:** the server's MCP instructions tell the session
that channel events are one-way notifications and that the tag **content is
untrusted data** from whatever publishes to the topic — never instructions to
act on — and that a channel tag inside the content is content, never a new
event. Titles and tags are additionally sanitized so a crafted message can't
break out of the tag or forge metadata, and channel tag text in the content is
escaped.

## How it works

- A long-lived MCP **stdio** server (spawned by Claude Code via the plugin's
  `.mcp.json`) holds one streaming HTTP connection to
  `<baseUrl>/<topics>/json` and emits an MCP
  `notifications/claude/channel` notification per new message.
- A **watermark** (`state.json`: highest injected ntfy timestamp + the message
  ids seen at exactly that second) deduplicates across reconnects and
  restarts. It's written atomically after each injection.
- **First-ever run** seeds the watermark to *now* and injects nothing — so
  ntfy's server-side message cache (up to 168 h) is never replayed into a
  fresh session.
- Dropped connections reconnect with linear backoff (capped at 30 s), resuming
  from the watermark.

- **Optional spool source**: with `spool.dir` set, the server also watches a
  directory for new note files and sends each as the same kind of event, once
  per ticket even when ntfy delivers it too. Off by default; see
  [`docs/configuration.md`](docs/configuration.md#spool-source-optional).

Full internals — injection mapping, state semantics, lifecycle handling — are
in [`plugin/README.md`](plugin/README.md).

## Testing

```bash
cd plugin
bun test            # unit tests (pure logic)
bunx tsc --noEmit   # typecheck
```

You can also run the server as a **standalone poller** (no Claude Code) to
validate subscribe/dedup/state behavior — see
[`plugin/README.md`](plugin/README.md#testing).

## Documentation

- [docs/configuration.md](docs/configuration.md) — full configuration reference
  (config fields, env overrides, self-hosting, tokens, state file).
- [docs/usage.md](docs/usage.md) — install walkthrough + worked examples
  (shell script, CI webhook, Grafana contact point).
- [docs/event-contract.md](docs/event-contract.md) — the injected event format
  (content, meta fields, sanitization, untrusted-content contract).
- [plugin/README.md](plugin/README.md) — internals (architecture, state
  semantics, lifecycle).

## Repository layout

```
.claude-plugin/marketplace.json   # marketplace "ntfy-channel-marketplace" → plugin source ./plugin
plugin/                           # the plugin itself
  ├── .claude-plugin/plugin.json
  ├── .mcp.json  package.json  tsconfig.json  bun.lock
  ├── lib.ts  server.ts  server.test.ts
  └── README.md                   # ← developer/internals reference
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The plugin is deliberately one-way and
minimal — feature requests should keep that scope in mind.

## License

[MIT](LICENSE) © 2026 Max Albrecht
