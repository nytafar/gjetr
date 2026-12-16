---
name: hc
description: Drive the user's coding agents in herdr with hc. Use it to list, read, message, start or stop the terminals the agents run in, on this machine or another.
---

# hc: the user's agents in herdr

Every coding agent runs as a terminal in herdr. A terminal's address is `<name>` on this machine, or `<machine>/<name>` on another one.

| What | Command |
|---|---|
| Terminals on all machines: address, agent, folder, status, name | `hc ls --json` |
| One terminal's state | `hc get <address> --json` |
| Its screen plus history | `hc read --lines 40 <address>` |
| Send a prompt; says whether it was delivered and started a turn | `hc send --json <address> "<prompt>"` |
| Send only to an idle agent | `hc send --json --if idle <address> "<prompt>"` |
| Stop its current turn | `hc interrupt <address>` |
| Start a Claude Code agent | `hc run --bg --json --no-parent --name <name> --cwd <folder> [--on <machine>] -- claude "<first prompt>"` |
| Start a Codex agent | the same with `-- codex "<first prompt>"` |

- Pick the folder of the project the request is about. Ask if you can't tell.
- Status in `hc ls`: `working`, `blocked` (waiting on an answer: see Approvals in AGENTS.md), `done` or `idle`.
- Don't run a command that blocks for long. Check once, then report. You'll be asked again.
- When you're unsure, run `hc --help` or `hc <command> --help`.
