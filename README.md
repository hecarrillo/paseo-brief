# paseo-brief (Shared Brief)

A native [Paseo](https://paseo.sh) plugin that gives every worktree a diagram-first **Shared Brief** — architecture map, locked decisions, screenshot proofs, live subagent build status, diagram-first Grill-me sessions, Batch Outbox, and a global **Brief Inbox** with direct agent links.

## Install on another computer

1. Enable plugins on the Paseo daemon (`pluginsEnabled: true` in `<paseo-home>/config.json`, then `paseo reload`).
2. Install from GitHub:

```bash
paseo plugin install github:hecarrillo/paseo-brief
paseo plugin ls
```

Or clone locally and install by path for development:

```bash
git clone git@github.com:hecarrillo/paseo-brief.git
cd paseo-brief && npm install
paseo plugin install /absolute/path/to/paseo-brief
```

Everything needed inside Paseo (system prompt contract + all 6 `brief_*` agent tools) is injected automatically via `agent.open.before` — no per-machine `AGENTS.md` edits required for Paseo sessions.

## Development

```bash
npm run typecheck
paseo plugin reload paseo-brief
paseo plugin ls
```
