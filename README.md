# Turn Diff Review (Orca Plugin)

An Orca ADE plugin for inspecting **per-turn AI conversation diffs**, adding **line / multi-line / file / turn review annotations** with Plannotator-inspired ergonomics (Suggested-Code blocks, Viewed progress tracking, Approve with Notes, and dead-terminal guardrails), and **archiving sessions with instant diff cache cleanup**.

## Key Features

- **Zero-Pollution Per-Turn Snapshots**: Captures clean turn deltas in a dedicated per-session cache directory (`~/.orca-turn-diff-cache`) without touching `.git/index`, `.git/objects`, commits, or stashes.
- **Manual Edit Isolation**: Detects human edits made between AI turns and records them as separate `Manual Edit` nodes so agent diffs stay pure.
- **Multi-Scope Diff Inspection**: Switch between Single Turn, Since Last Review, Arbitrary Turn Range (`Turn A → Turn B`), and Cumulative Session diffs.
- **Plannotator-Inspired Review Workflow**:
  - Single-line, `Shift+Click` multi-line range, file-level, and turn-level annotations
  - Semantic tags: `修改要求` / `建议删除` / `疑问` / `风险` / `非阻塞备注`
  - **Suggested-Code** replacement blocks
  - File **Viewed** checkboxes with auto-reset when a subsequent turn modifies the file again
  - Cross-turn **Outdated** detection when a later turn modifies previously annotated lines
  - Dual submit exits: **Request Changes** vs **Approve / Approve with Notes**, plus **Copy Prompt** fallback for Chat mode
  - Target terminal liveness guardrail (never silently drops drafts into closed terminals)
- **Session Archiving & Instant Disk Cleanup**: Archive the current session with three choices — *Clear diff files & keep summary/annotations* (default), *Keep diff files (clear individually later)*, or *Delete everything* — plus automatic cache cleanup on `workspace.removed`.

## Development

```bash
# Generate Orca plugin typings
orca plugin types .

# Validate manifest and capabilities
orca plugin validate . --json

# Run automated tests
orca plugin test . --json

# Run plugin static check
orca plugin check . --json

# Load into running Orca (first run prints approval fingerprint)
orca plugin dev load . --json
```
