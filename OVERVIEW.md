# Shared Brief

Shared Brief gives every Paseo worktree a living architecture and decision board that acts as the common shared language between you and your coding agents.

## How it works

Each worktree stores its branch architecture, locked decisions (with live build status, history, and disk-verified proofs including screenshots), latest updates, and open cards in a git-excluded `.brief/` folder (`branch.json`, `board.html`, and `proofs/`). Every worktree of the same repository shares a repo-level architecture baseline in `<main-repo>/.brief/repo.json`.

The plugin hooks `agent.open.before` to inject brief tools and ASD-STE100 writing rules into Paseo agents automatically, and observes agent turn and permission lifecycle events to show live build and subagent activity in Brief Inbox.

## Capabilities

- **Brief workspace panel**: Diagram-first architecture view (`Flowchart` and `Layer map`), expandable architecture parts and locked decisions with screenshot proofs and lightbox viewer, latest updates feed, inline agent messaging, and an offline HTML export.
- **Brief Inbox**: Global dashboard across all active workspaces with impact summaries, live subagent-driven `Building` status, `Ready to test` and `Done` stage toggles, `Waiting on you` cards, and direct links to open each workspace's Paseo agents.
- **Batch Outbox**: Queue multiple question answers, architecture notes, and decision notes and send them in one bundled prompt instead of triggering separate agent turns per click.
- **Diagram-first Grill-me sessions**: Start and complete multi-round design interviews directly inside the Shared Brief while staying anchored on the architecture diagram, with one-click recommended queuing and lock-to-build handoff.
- **Waiting-on-you cards**: Supports `decision`, `approval`, and `action` cards with desktop and mobile notifications, preserving locked decision text on operational approvals.
- **Injected agent tools**: `brief_get`, `brief_update_branch`, `brief_update_decision`, `brief_ask_question`, `brief_close_question`, and `brief_update_repo_baseline`.
