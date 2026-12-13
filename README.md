<p align="center">
  <img src="./assets/icon.png" alt="Turn Diff Review icon" width="88" />
</p>

<h1 align="center">Turn Diff Review</h1>

<p align="center">
  An <strong>Orca ADE</strong> plugin for inspecting <strong>per-turn AI conversation diffs</strong>, adding <strong>multi-granularity review annotations</strong>, sending structured feedback directly to live agent terminals, and archiving sessions with instant diff cache cleanup.
</p>

<p align="center">
  <img src="./assets/screenshot-review.png" alt="Turn Diff Review in Orca" />
</p>

---

## Features

- **Zero-Pollution Per-Turn Snapshots**: Automatically captures each AI turn's exact file delta in an external per-session cache (`~/.orca-turn-diff-cache`) without touching `.git/index`, `.git/objects`, commits, or stashes. Works seamlessly with Claude Code, Codex, Copilot CLI (via Orca agent hooks), and manual checkpoints for any other workflow.
- **Manual Edit Isolation**: Detects human edits made between AI turns and isolates them into separate `Manual` turns so agent diffs stay clean.
- **Dedicated Side-by-Side & Unified Diff Tab**:
  - Wide full-canvas diff viewer (`Side-by-Side` with inline word-level highlighting or `Unified`), persisted across sessions.
  - Switch cleanly between **Last turn** and cumulative **Session** changes.
  - Per-file **Viewed** tracking with automatic mark-as-viewed on file switch (`autoMarkViewedOnSwitch`) and automatic reset if a later turn edits the same file again.
- **Plannotator-Inspired Annotation Workflow**:
  - **Multi-line selection** via gutter drag, code-text selection floating button, or `Shift+Click`, plus file-level and turn-level notes.
  - Zero-jump inline composer opening directly under the selected line.
  - Semantic tags: `Change`, `Delete`, `Question`, `Risk`, `Note` — plus **Suggested Code** replacement blocks.
  - Per-turn review status badges preserved on every turn: **Approved** (`已通过`) vs **Requested** (`已反馈`).
  - Cross-turn **Outdated** detection when a later turn modifies previously annotated lines.
  - Direct delivery to live Orca agent terminals with automatic focus, dead-terminal / busy-agent guardrails, and one-click **Copy Prompt** fallback.
  - Sidebar quick jump-to-annotation with smooth scroll & highlight flash, plus one-click annotation deletion and two-step Clear Drafts.
- **Session Archiving & Instant Disk Cleanup**:
  - Archive active sessions with 3 policies: **Archive & Clear Diff Files** (default — deletes cached blobs immediately while preserving summaries & historical annotations), **Archive Only (Keep Diff Files)**, or **Delete Everything**.
  - Automatic cache cleanup when a worktree is removed (`workspace.removed`).
- **Auto Bilingual UI (Chinese / English)**: Automatically follows Orca's UI language (`orca.locale`) — displays Simplified Chinese for `zh*` locales and English for all other locales.

## Keyboard Shortcuts (Diff Viewer Tab)

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + Enter` | Save current annotation draft |
| `Esc` | Cancel / close inline annotation composer |
| `Alt + 1` – `Alt + 5` | Switch annotation tag (`Change` / `Delete` / `Question` / `Risk` / `Note`) |
| `Ctrl/Cmd + Shift + S` | Toggle Suggested Code block (inside line composer) |
| `Tab` / `Shift + Tab` | Indent / outdent inside Suggested Code block |
| `[` / `]` | Previous / Next changed file |
| `j` / `l` | Previous / Next diff hunk |
| `v` | Toggle Viewed status for current file |
| `Ctrl/Cmd + Shift + Enter` | Send selected draft annotations (`Request Changes`) |

## Installation

Install directly from GitHub in Orca CLI (requires Orca `>= 1.4.291`):

```bash
orca plugin install kbjcx/turn-diff-review
```

Because this plugin runs a local Node worker (`trusted-worker`) to read Git worktree snapshots and send feedback to agent terminals, Orca will display the requested permissions and ask for your explicit approval before enabling it.

## Permissions Overview

| Capability | Why it is needed |
| --- | --- |
| `workspace:read` / `workspace:write` | Detect active local Git worktrees, open source files, open the Diff Viewer tab, and focus target agent terminals after sending feedback. |
| `agent:read` | Listen to `agent.status.changed` and `agent.tool.after` to automatically record per-turn diffs when an agent finishes a turn. |
| `terminal:send` | Deliver structured review prompts (`Request Changes` / `Approve with Notes`) to the selected live agent terminal. |
| `storage:own` / `settings:own` | Persist session metadata, annotations, viewed progress, and user preferences. |
| `history:read` | Extract concise turn titles from local Claude / Codex / Copilot session histories. |
| `notifications:show` | Surface optional plugin notifications. |

No network requests are made by the plugin; all diff computation and snapshot storage stay 100% local.

## Development

```bash
# Generate Orca plugin TypeScript typings
orca plugin types .

# Validate manifest, images, and host API usage
orca plugin validate . --json

# Run static checks for the custom editor
orca plugin check . --json

# Run unit & worker end-to-end tests
orca plugin test . --json

# Load into a running Orca instance as a dev plugin
orca plugin dev load . --json
```

## License

[MIT](./LICENSE)
