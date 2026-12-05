import type {
  AudioClipMixProperties,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  PersonalReusableProjectTemplateEntity,
  ProductionFailureDiagnostic,
  ProductionJobState,
  ProductionSettings,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
  SourceMediaKind,
  SourceMediaMetadata,
  VisualEffectParameters,
  VisualTransitionKind,
} from "../types/domain";
import type { BrowserRuntimeIssue } from "../contracts/httpTransport";

export interface PortablePackageTransferRuntimeProjection {
  state: "idle" | "importing" | "exporting" | "ready" | "failed";
  projectId?: string;
  revisionId?: string;
  packageId?: string;
  suggestedFilename?: string;
}

export interface ProjectLibraryUiState {
  view_mode: "grid" | "list";
  search_text: string;
  sort_key: "modified_at_utc";
  sort_direction: "asc" | "desc";
  project_name: string;
  source_project_id: string | null;

  setSearchText(value: string): void;
  setViewMode(value: "grid" | "list"): void;
  setSortOrder(value: {
    sort_key: "modified_at_utc";
    sort_direction: "asc" | "desc";
  }): void;
}

export type EditorInspectorDraft =
  | {
      kind: "project";
      projectId: string;
      backgroundColor?: CanvasRgbColor;
      frameRate?: ProjectFrameRate;
    }
  | {
      kind: "visual_clip";
      projectId: string;
      clipId: string;
      values: Partial<{
        visual: CanvasRelativeVisualGeometry;
        playbackSpeed: number;
      }>;
    }
  | {
      kind: "audio_clip";
      projectId: string;
      clipId: string;
      values: Partial<AudioClipMixProperties>;
    }
  | {
      kind: "caption";
      projectId: string;
      clipId: string;
      values: Partial<CaptionVisualProperties>;
    }
  | {
      kind: "effect";
      projectId: string;
      clipId: string;
      effectEntryId: string;
      parameters: Partial<VisualEffectParameters>;
    }
  | {
      kind: "transition";
      projectId: string;
      transitionId: string;
      values: Partial<{
        kind: VisualTransitionKind;
        durationFrames: number;
        dipColor: CanvasRgbColor;
      }>;
    };

export interface TemplateChoicePageRuntimeProjection {
  accountId: string;
  page: number;
  pageSize: 20;
  state:
    | "unresolved"
    | "loading"
    | "confirmed"
    | "refreshing"
    | "last_known"
    | "unavailable";
  choices: Array<{
    templateId: string;
    name: string;
  }>;
  totalPages?: number;
}

export interface EditorWorkingProjectCompositionProjection {
  projectId: string;
  savedRevisionId: string;
  savedComposition: ProjectCompositionConsistencyAggregate;
  workingComposition: ProjectCompositionConsistencyAggregate;
  undoStack: ProjectCompositionConsistencyAggregate[];
  redoStack: ProjectCompositionConsistencyAggregate[];
}

export interface SourceMediaCollectionRuntimeProjection {
  accountId: string;
  state:
    | "unresolved"
    | "loading"
    | "confirmed"
    | "refreshing"
    | "last_known"
    | "unavailable";
  sources: SourceMediaLibraryItemProjection[];
  issue?: BrowserRuntimeIssue;
}

export interface PersonalProjectLibraryItemProjection {
  projectId: string;
  name: string;
  modifiedAtUtc: string;
  durationSeconds: number;
  resolution: {
    width: 1280;
    height: 720;
  };
  frameRate: ProjectFrameRate;
  previewThumbnailUrl?: string;
}

export interface SelectedTemplateRuntimeProjection {
  requestedTemplateId: string | null;
  state: "unresolved" | "loading" | "confirmed" | "failed";
  template?: PersonalReusableProjectTemplateEntity;
}

export type EditorSelection =
  | { kind: "clip"; targetId: string }
  | { kind: "transition"; targetId: string }
  | { kind: "volume_point"; targetId: string; pointId: string }
  | { kind: "marker"; targetId: string };

export interface ProductionJobCancellationDeferredOutcomeTracker {
  jobId: string;
  lastConfirmedState: ProductionJobState;
  state: "pending" | "awaiting_status_refresh";
}

export interface PersonalProjectCollectionRuntimeProjection {
  accountId: string;
  state:
    | "unresolved"
    | "loading"
    | "confirmed"
    | "refreshing"
    | "last_known"
    | "unavailable";
  projects: PersonalProjectLibraryItemProjection[];
}

export interface EditorViewRuntimeProjection {
  projectId: string;
  transport: "playing" | "paused";
  timelineZoom: number;
  trackHeights: Record<string, number>;
  selectedTrackId: string | null;
  markers: Array<{
    markerId: string;
    frame: number;
  }>;
  mediaPanelOpen: boolean;
  productionPanelOpen: boolean;
}

export interface EditorTimelineViewportProjection {
  projectId: string;
  /** Horizontal display scale in CSS pixels per project frame. */
  scale: number;
  /** Horizontal scroll offset in CSS pixels. */
  offset: number;
}

export interface EditorTransitionDropCandidateProjection {
  projectId: string;
  kind: VisualTransitionKind;
  cutFrame: number;
  durationFrames: number;
  valid: boolean;
  feedback?: string;
}

export interface EditorTransitionContextMenuProjection {
  projectId: string;
  transitionId: string;
  position: {
    x: number;
    y: number;
  };
}

export type MediaUploadRuntimeLedger = Map<string, MediaUploadRuntimeItem>;

export interface EditorInspectorDraftProjection {
  draft: EditorInspectorDraft | null;
  fieldErrors: Record<string, string>;
}

export interface SrtCaptionImportDraft {
  projectId: string;
  file: File | null;
  content: string;
}

export type MediaUploadRuntimeStatus =
  | "uploading"
  | "processing"
  | "ready"
  | "failed";

export interface SourceMediaLibraryItemProjection {
  sourceId: string;
  filename: string;
  kind: SourceMediaKind;
  metadata: SourceMediaMetadata;
  thumbnailRepresentationId?: string;
  waveformRepresentationId?: string;
}

export interface ProductionPanelRuntimeProjection {
  projectId: string | null;
  open: boolean;
  historyState:
    | "unresolved"
    | "loading"
    | "confirmed"
    | "refreshing"
    | "last_known"
    | "unavailable";
  jobs: ProductionJobPanelProjection[];
  selectedJobId?: string;
  cancellationByJobId: Record<
    string,
    ProductionJobCancellationDeferredOutcomeTracker
  >;
}

export interface ProductionJobPanelProjection {
  jobId: string;
  projectId: string;
  revisionId: string;
  outputFilename: string;
  submittedAtUtc: string;
  settings: ProductionSettings;
  state: ProductionJobState;
  attempts: number;
  progress: number | null;
  diagnostic?: ProductionFailureDiagnostic;
  artifactId?: string;
  confirmation: "current" | "last_known";
}

export type ProductionSubmissionOperationState =
  | { state: "idle" }
  | {
      state: "pending";
      projectId: string;
      revisionId: string;
      settings: ProductionSettings;
      callerIdempotencyKey?: string;
    }
  | {
      state: "failed";
      projectId: string;
      issue: BrowserRuntimeIssue;
    };

export interface EditorUiState {
  getCursor(projectId: string): EditorInteractionCursor | null;
  useCursor(projectId: string): EditorInteractionCursor | null;
  getView(projectId: string): EditorViewRuntimeProjection | null;
  useView(projectId: string): EditorViewRuntimeProjection | null;
  getTimelineViewport(projectId: string): EditorTimelineViewportProjection | null;
  useTimelineViewport(projectId: string): EditorTimelineViewportProjection | null;
  getTransitionDropCandidate(
    projectId: string,
  ): EditorTransitionDropCandidateProjection | null;
  useTransitionDropCandidate(
    projectId: string,
  ): EditorTransitionDropCandidateProjection | null;
  getTrackRemovalConfirmation(projectId: string): string | null;
  useTrackRemovalConfirmation(projectId: string): string | null;
  getUnsavedReturnDialogOpen(projectId: string): boolean;
  useUnsavedReturnDialogOpen(projectId: string): boolean;
  getTransitionContextMenu(
    projectId: string,
  ): EditorTransitionContextMenuProjection | null;
  useTransitionContextMenu(
    projectId: string,
  ): EditorTransitionContextMenuProjection | null;
  setPlayhead(projectId: string, playheadFrame: number): boolean;
  setSelectionContext(
    projectId: string,
    selection: EditorSelection | null,
  ): boolean;
  setClipSelection(
    projectId: string,
    clipIds: string[],
    primaryClipId: string,
  ): boolean;
  setSelectedTrack(projectId: string, trackId: string | null): boolean;
  setTransport(
    projectId: string,
    transport: "playing" | "paused",
  ): boolean;
  addTimelineMarker(
    projectId: string,
    playheadFrame: number,
  ): { markerId: string; frame: number } | null;
  addMarker(
    projectId: string,
    marker: { markerId: string; frame: number },
  ): boolean;
  setMarkerPosition(
    projectId: string,
    markerId: string,
    frame: number,
  ): void;
  removeTimelineMarker(projectId: string, markerId: string): void;
  removeMarker(projectId: string, markerId: string): void;
  setTimelineZoom(projectId: string, zoomValue: number): void;
  setTimelineViewport(
    projectId: string,
    scale: number,
    offset: number,
  ): void;
  timelineTimeAtClientX(
    projectId: string,
    bounds: DOMRect,
    clientX: number,
  ): number | null;
  setTransitionDropCandidate(
    projectId: string,
    candidate?: Omit<EditorTransitionDropCandidateProjection, "projectId">,
  ): void;
  setTrackHeight(projectId: string, trackId: string, height: number): boolean;
  setTrackRemovalConfirmation(
    projectId: string,
    trackId: string | null,
  ): boolean;
  setUnsavedReturnDialogOpen(projectId: string, open: boolean): boolean;
  setTransitionContextMenu(
    projectId: string,
    transitionId: string,
    position: { x: number; y: number },
  ): boolean;
  clearTransitionContextMenu(projectId: string): boolean;
  setMediaPanelVisibility(projectId: string, open: boolean): boolean;
  setProductionPanelVisibility(projectId: string, open: boolean): boolean;
  initializeProjectView(projectId: string): void;
  clearProjectView(projectId: string): boolean;
}

export enum AccountIdentityProjectionState {
  Unresolved = "unresolved",
  Authenticated = "authenticated",
  Unauthenticated = "unauthenticated",
}

export interface AuthenticatedAccountIdentityProjection {
  state: AccountIdentityProjectionState;
  identity?: {
    accountId: string;
    email: string;
  };
  lastKnownIdentity?: {
    accountId: string;
    email: string;
  };
}

export interface MediaUploadRuntimeItem {
  file?: File;
  filename: string;
  status: MediaUploadRuntimeStatus;
  progressPercent?: number;
  source_id?: string;
  issue?: BrowserRuntimeIssue;
}

export type ProjectSaveOperationState =
  | { state: "idle" }
  | {
      state: "pending";
      operationId: string;
      projectId: string;
      expectedRevisionId: string;
      submittedComposition: ProjectCompositionConsistencyAggregate;
    }
  | {
      state: "failed";
      projectId: string;
      operationId: string;
      expectedRevisionId: string;
      submittedComposition: ProjectCompositionConsistencyAggregate;
      issue: BrowserRuntimeIssue;
    };

export interface InspectorDraftState {
  getProjection(): EditorInspectorDraftProjection;
  subscribeProjection(listener: () => void): () => void;
  useProjection(): EditorInspectorDraftProjection;
  getSrtImportDraft(projectId: string): SrtCaptionImportDraft | null;
  subscribeSrtImportDraft(
    projectId: string,
    listener: () => void,
  ): () => void;
  useSrtImportDraft(projectId: string): SrtCaptionImportDraft | null;
  setInspectorDraft(
    draft: EditorInspectorDraft,
    fieldErrors?: Record<string, string>,
  ): void;
  clearInspectorDraft(target: EditorInspectorDraft): void;
  setSrtFile(projectId: string, file: File | null): void;
  setSrtContent(projectId: string, content: string): void;
}

export interface EditorInteractionCursor {
  projectId: string;
  playheadFrame: number;
  selection: EditorSelection | null;
  selectedClipIds: string[];
}
