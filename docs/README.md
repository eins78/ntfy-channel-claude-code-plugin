# Documentation

Deeper reference for the ntfy-channel plugin. Start at the
[root README](../README.md) for the overview and quick start.

- **[configuration.md](configuration.md)** — full configuration reference:
  `config.json` fields, environment overrides, pointing at your own ntfy
  server, tokens/auth (env-first, then macOS keychain), and the state/watermark
  file.
- **[usage.md](usage.md)** — install-as-a-plugin walkthrough, the
  alert-injection flow, and worked examples (shell script, CI webhook, Grafana
  contact point).
- **[event-contract.md](event-contract.md)** — the injected
  `<channel source="ntfy" …>` event format: content mapping, meta fields,
  sanitization, and the untrusted-content contract. The plugin's "API" surface.

For internals (architecture, state semantics, lifecycle), see
[plugin/README.md](../plugin/README.md).
