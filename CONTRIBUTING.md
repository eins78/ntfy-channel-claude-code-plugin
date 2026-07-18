# Contributing

Thanks for your interest! This is a small project with a small surface — most
contributions are quick to review.

## Setup

You need [Bun](https://bun.sh). Then:

```bash
git clone https://github.com/eins78/ntfy-channel-claude-code-plugin.git
cd ntfy-channel-claude-code-plugin/plugin
bun install
```

## Development

- **Run tests:** `bun test`
- **Typecheck:** `bunx tsc --noEmit`
- **Run the server standalone** (no Claude Code needed):

  ```bash
  NTFY_STATE_DIR=/tmp/ntfy-test NTFY_TOPICS=my-test-topic bun server.ts
  ```

  See [`plugin/README.md`](plugin/README.md#testing) for the full testing
  recipes, including in-session verification.

## Style

- **TypeScript on Bun, no build step** — the server runs `.ts` files directly.
- Pure logic lives in `lib.ts` (no I/O) and is unit-tested; `server.ts` holds
  the wiring. Please keep that split.
- No new runtime dependencies without a good reason — the only one today is
  `@modelcontextprotocol/sdk`.

## Proposing changes

- **Bugs / questions:** open a GitHub issue with reproduction steps (redact
  any real server URLs, topics, or tokens).
- **Changes:** open a PR. Keep it focused; add or update tests for logic
  changes; make sure `bun test` and `bunx tsc --noEmit` pass.

## Scope

The plugin is **deliberately one-way and minimal**: ntfy messages flow into
the session, and that's it — no reply tool, no publishing, no per-topic
routing logic. Feature requests are welcome, but ideas that grow the plugin
into a two-way messaging bridge are likely out of scope. When in doubt, open
an issue to discuss before building.
