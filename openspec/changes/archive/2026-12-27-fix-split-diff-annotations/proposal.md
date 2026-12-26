## Why

An active session fails to display side-by-side changes when the editor tries to translate a line annotation control. The failure blocks review of both sides.

## What Changes

- Restore side-by-side rendering and localized line annotation controls.
- Preserve read-only sessions and unified layout behavior.

## Capabilities

### New Capabilities

- `line-annotations`: Rendering line annotation controls across the review layouts.

### Modified Capabilities

None.

## Impact

Only the editor view is affected. No storage, protocol or permission changes.
