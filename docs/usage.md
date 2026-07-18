# Usage guide

How to install the plugin, understand what happens when an alert arrives, and
wire real sources into it. For the exhaustive config reference see
[configuration.md](configuration.md); for the exact event format see
[event-contract.md](event-contract.md).

## Install as a Claude Code plugin

### 1. Add the marketplace and install

```bash
claude plugin marketplace add eins78/ntfy-channel-claude-code-plugin
claude plugin install ntfy-channel@ntfy-channel-marketplace
```

### 2. Configure

Create `~/.claude/channels/ntfy/config.json` — see
[configuration.md](configuration.md). At minimum you need a `baseUrl` and at
least one topic; a token is only needed for private/authenticated servers
(public ntfy.sh needs none).

### 3. Load it (two requirements)

> **Channels are in research preview.** During the preview no third-party
> channel is on Anthropic's curated allowlist, so **every** self-distributed
> channel plugin (not just this one) needs `--dangerously-load-development-channels`.
> It's the preview state of the channels feature, not a red flag about this
> plugin — and it should relax once channels leave preview. Team/Enterprise orgs
> can drop the flag today by adding the plugin to `allowedChannelPlugins` in
> managed settings.

A self-built channel is **not** on Anthropic's curated allowlist, so loading it
takes two things on the `claude` invocation — they are complementary, not
redundant:

1. **Enable the plugin** so its MCP server spawns:

   ```bash
   --settings '{"enabledPlugins":{"ntfy-channel@ntfy-channel-marketplace":true}}'
   ```

   (or set `enabledPlugins` in your settings file so you don't repeat it).

2. **Authorize channel injection** with the development-channels flag:

   ```bash
   --dangerously-load-development-channels plugin:ntfy-channel@ntfy-channel-marketplace
   ```

Full example:

```bash
claude \
  --settings '{"enabledPlugins":{"ntfy-channel@ntfy-channel-marketplace":true}}' \
  --dangerously-load-development-channels plugin:ntfy-channel@ntfy-channel-marketplace
```

### 4. Dismiss the dev-channels warning

The dev flag shows a full-screen warning once per session start:

```
WARNING: Loading development channels …
❯ 1. I am using this for local development
  2. …
```

Option 1 is preselected, so a single **Enter** dismisses it. Headless `-p`
sessions show no dialog. If you script session startup, automating that
dismissal is your responsibility.

> `--channels` and `--dangerously-load-development-channels` are separate lists.
> Any already-approved channels stay on `--channels`; this dev channel goes on
> the dangerous flag. Both can coexist on one invocation.

## The alert-injection flow

```
  publisher            ntfy server          MCP stdio server        Claude session
 (Grafana, CI,   POST  ┌──────────┐  stream ┌──────────────┐  MCP   ┌──────────────┐
  a shell one-  ─────▶ │  topic   │ ──JSON─▶│   server.ts  │ ─note─▶│ <channel     │
  liner, …)            │ "alerts" │         │  watermark + │        │  source=     │
                       └──────────┘         │  dedup       │        │  "ntfy" …>   │
                                            └──────────────┘        └──────────────┘
```

1. Something publishes a message to one of your ntfy topics.
2. The ntfy server pushes it down the streaming connection the plugin holds
   open.
3. The plugin checks the topic allowlist and the watermark (to skip
   already-seen messages), then emits an MCP channel notification.
4. Claude Code renders it into the session as a
   `<channel source="ntfy" topic="…" …>` event — the agent sees it on its next
   turn and can act per your standing instructions.

The flow is **one-way**: there is no reply tool. The agent can *react* (run a
command, open an incident, message you through some other channel), but it
does not reply back to ntfy.

## Worked examples

All examples publish to the topic `alerts` on `https://ntfy.sh`. Substitute
your own server and topic.

### Example 1 — a plain shell script

Anything scriptable can page the agent with one `curl`:

```bash
#!/usr/bin/env bash
# backup-check.sh — nag the agent if last night's backup is stale.
if [[ $(find /var/backups -name '*.tar.gz' -mtime -1 | wc -l) -eq 0 ]]; then
  curl -H "Authorization: Bearer $NTFY_TOKEN" \
       -H "Title: Backup missing" -H "Priority: 4" -H "Tags: warning" \
       -d "No backup archive newer than 24h in /var/backups" \
       https://ntfy.sh/alerts
fi
```

### Example 2 — a CI failure webhook

Most CI systems can POST to a URL on failure. ntfy accepts a plain body, so a
post-job step is enough:

```yaml
# GitHub Actions — notify on failure
- name: Page the agent on failure
  if: failure()
  run: |
    curl -H "Authorization: Bearer ${{ secrets.NTFY_TOKEN }}" \
         -H "Title: CI failed: ${{ github.workflow }}" \
         -H "Tags: red_circle" \
         -d "${{ github.repository }}@${{ github.sha }} failed on ${{ github.ref_name }}" \
         https://ntfy.sh/alerts
```

### Example 3 — a Grafana alert contact point

Grafana can deliver alerts to a webhook contact point. Point it at your ntfy
topic URL, add the auth header, and firing/resolved notifications flow into the
session. In **Alerting → Contact points → Add contact point**, choose
*Webhook* and set:

- **URL:** `https://ntfy.sh/alerts`
- **HTTP Method:** `POST`
- **Optional headers:** `Authorization: Bearer <your-ntfy-token>`

Grafana's JSON body arrives as the message text. (For nicer titles/tags, front
it with a small relay that reshapes Grafana's payload into ntfy's
`Title`/`Tags`/`Priority` headers — but the raw path works out of the box.)

Grafana alerts are just *one* use case — any tool that can POST to ntfy works
the same way.

## What the agent sees

A message published as:

```bash
curl -H "Authorization: Bearer $NTFY_TOKEN" \
     -H "Title: FIRING: disk almost full" \
     -H "Priority: 4" -H "Tags: warning" \
     -d "server1 /data 95% used" \
     https://ntfy.sh/alerts
```

renders in the session as:

```
<channel source="ntfy" topic="alerts" id="abc123" ts="2026-07-18T08:41:23.000Z" priority="4" tags="warning">
FIRING: disk almost full
server1 /data 95% used
</channel>
```

The exact content and meta-field mapping is documented in
[event-contract.md](event-contract.md).

## Testing your setup

Before wiring real sources, sanity-check the pipe:

```bash
cd plugin
bun test            # unit tests
bunx tsc --noEmit   # typecheck
```

You can also run the server as a standalone poller (no Claude Code) — see
[plugin/README.md](../plugin/README.md#testing).
