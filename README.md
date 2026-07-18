# ntfy-channel (private)

A [Claude Code channel](https://code.claude.com/docs/en/channels) plugin that
subscribes to [ntfy](https://ntfy.sh) topics and injects new messages into the
running session as `<channel source="ntfy">` events. One-way (alerts in, no
reply tool).

Primary use: replace homebot's `grafana-alerts` session-cron with a live channel.

## Layout

```
.claude-plugin/marketplace.json   # local marketplace "ntfy-local" → plugin source ./plugin
plugin/                           # the plugin (see plugin/README.md for everything)
  ├── .claude-plugin/plugin.json
  ├── .mcp.json  package.json  tsconfig.json  bun.lock
  ├── lib.ts  server.ts  server.test.ts
  └── README.md                   # ← full docs: config, token, state, testing
```

## Quick start

```bash
claude plugin marketplace add ~/CODE/ntfy-channel-claude-code-plugin
claude plugin install ntfy-channel@ntfy-local
```

See [`plugin/README.md`](plugin/README.md) for configuration, token sourcing,
state semantics, the load requirements (`enabledPlugins` + dev-channels flag),
and testing recipes.

**Private repo** — the code contains no secrets (the ntfy token is read from the
macOS keychain at runtime), but it is Max's personal infrastructure and not
published to any public marketplace.
