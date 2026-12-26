## Context

In the split layout a row element hides the translation function used by the annotation controls. Editable rows are affected, while read-only rows skip these controls.

## Goals / Non-Goals

- Both sides of an editable row must render their respective translated controls.
- Keep the existing markup, layout settings, annotations and worker protocol.

## Decisions

Ensure the translation function remains accessible when rendering a row. Do not duplicate translation text or disable controls to avoid the error. Validate both editable and archived states with the same input.

## Risks / Trade-offs

An empty side might get an annotation button by mistake. Check that only populated sides are actionable. Reverting the editor file restores the previous behavior.
