# line-annotations Specification

## Purpose

Let reviewers annotate the correct line of an active diff and inspect archived changes without modifying them.

## Requirements

### Requirement: Render line annotations for editable diffs

The editor SHALL render each populated side of an editable file diff with a localized control that opens an annotation on the selected line.

#### Scenario: Side-by-side review

- **WHEN** a reviewer opens a changed file in side-by-side mode and clicks the old or new line control
- **THEN** the editor shows the composer on the selected side and line, without offering a control for an empty cell

#### Scenario: Unified review

- **WHEN** a reviewer switches to unified mode and clicks a populated line control
- **THEN** the editor opens the line composer for that line

#### Scenario: Archived review

- **WHEN** the reviewer opens an archived session
- **THEN** both layouts show the changed content without line annotation controls
