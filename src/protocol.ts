import type {
  AnnotationAnchor,
  AnnotationRecord,
  AnnotationScope,
  AnnotationStatus,
  AnnotationTag,
  ArchiveMode,
  DiffRangeMode,
  DiffSide,
  DiffViewMode,
  FileDiffPayload,
  RangeFilesPayload,
  SessionRecord,
  SubmitAnnotationsResult,
  SubmitMode,
  ViewerFocusPayload,
  WorkspaceSnapshotView
} from './types'

declare module 'orca' {
  interface PluginRequests {
    'workspace.getState': {
      input: { workspaceId?: string; locale?: string }
      output: WorkspaceSnapshotView
    }
    'session.getDetail': {
      input: { workspaceId: string; sessionId: string }
      output: { session: SessionRecord; cacheBytes: number }
    }
    'turn.captureCheckpoint': {
      input: { workspaceId: string; title?: string }
      output: { captured: boolean; turnId: string | null; reason?: string }
    }
    'turn.rename': {
      input: { workspaceId: string; sessionId: string; turnId: string; title: string }
      output: { ok: true }
    }
    'diff.listFiles': {
      input: {
        workspaceId: string
        sessionId: string
        mode: DiffRangeMode
        turnId?: string
        fromTurnId?: string
        toTurnId?: string
      }
      output: RangeFilesPayload
    }
    'diff.getFile': {
      input: {
        workspaceId: string
        sessionId: string
        mode: DiffRangeMode
        filePath: string
        turnId?: string
        fromTurnId?: string
        toTurnId?: string
      }
      output: FileDiffPayload
    }
    'diff.openInTab': {
      input: {
        workspaceId: string
        sessionId: string
        mode: DiffRangeMode
        turnId?: string | null
        fromTurnId?: string | null
        toTurnId?: string | null
        filePath?: string | null
        viewMode?: DiffViewMode
        annotationId?: string | null
        side?: DiffSide | null
        line?: number | null
      }
      output: { opened: boolean; tabPath: string }
    }
    'viewer.getFocus': {
      input: { workspaceId: string }
      output: ViewerFocusPayload | null
    }
    'viewer.setFocus': {
      input: ViewerFocusPayload
      output: { seq: number }
    }
    'file.openInEditor': {
      input: { workspaceId: string; filePath: string }
      output: { opened: boolean }
    }
    'file.toggleViewed': {
      input: {
        workspaceId: string
        sessionId: string
        filePath: string
        viewed: boolean
        turnId: string
        fileHash: string | null
      }
      output: { viewed: boolean }
    }
    'annotation.create': {
      input: {
        workspaceId: string
        sessionId: string
        turnId: string
        scope: AnnotationScope
        tag: AnnotationTag
        body: string
        suggestedCode?: string | null
        anchor: AnnotationAnchor
      }
      output: AnnotationRecord
    }
    'annotation.update': {
      input: {
        workspaceId: string
        sessionId: string
        annotationId: string
        body?: string
        tag?: AnnotationTag
        suggestedCode?: string | null
        status?: AnnotationStatus
      }
      output: AnnotationRecord
    }
    'annotation.delete': {
      input: { workspaceId: string; sessionId: string; annotationId: string }
      output: { ok: true }
    }
    'review.buildPrompt': {
      input: {
        workspaceId: string
        sessionId: string
        mode: SubmitMode
        annotationIds: string[]
        approvalNote?: string
      }
      output: { prompt: string }
    }
    'review.submit': {
      input: {
        workspaceId: string
        sessionId: string
        mode: SubmitMode
        turnId?: string
        annotationIds: string[]
        approvalNote?: string
        terminalId?: string
        forceWhileWorking?: boolean
        sendEnter?: boolean
        copyOnly?: boolean
      }
      output: SubmitAnnotationsResult
    }
    'session.archive': {
      input: {
        workspaceId: string
        mode: ArchiveMode
        title?: string
      }
      output: {
        archivedSessionId: string
        newActiveSessionId: string
        freedBytes: number
      }
    }
    'session.clearDiff': {
      input: { workspaceId: string; sessionId: string }
      output: { freedBytes: number }
    }
    'session.deleteArchived': {
      input: { workspaceId: string; sessionId: string }
      output: { freedBytes: number }
    }
    'cache.clearAllArchived': {
      input: { workspaceId?: string }
      output: { clearedSessions: number; freedBytes: number }
    }
  }

  interface PluginPanelEvents {
    'state.changed': {
      workspaceId: string | null
      reason: string
    }
    'viewer.focus': ViewerFocusPayload
  }
}
