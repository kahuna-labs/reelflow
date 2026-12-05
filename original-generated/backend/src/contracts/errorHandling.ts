export type ErrorSource =
  | "external_input"
  | "protected_request"
  | "transport"
  | "persistence"
  | "media_processing"
  | "worker_attempt";

export interface SafeRuntimeError {
  code: string;
  message: string;
  correlationId?: string;
  requestId?: string;
  httpStatus?: number;
}

export interface ErrorHandlingContract {
  component: string;
  source: ErrorSource;
  propagation: string;
  recovery: string;
  rollbackOrPreservation: string;
  degradation: string;
}

export const errorHandlingContracts: ErrorHandlingContract[] = [
  {
    component:
      "SharedRestApiClient, SharedRestResponseInterpreter, FastifyRequestCorrelationHook, FastifyHttpOutcomeMapper",
    source: "transport",
    propagation:
      "Return normalized HTTP outcomes and preserve JSON code, message, and correlationId. Capture X-Request-ID separately as requestId. Server JSON errors contain string code, message, and correlationId fields.",
    recovery:
      "Mutation retries are explicit at their owning UI unless a production-worker retry is specified. Keep transport classification separate from domain commit or acceptance.",
    rollbackOrPreservation:
      "Transport completion does not confirm account creation, session invalidation, a saved revision, package acceptance, or job acceptance.",
    degradation:
      "Show a contextual safe error; do not expose secrets, raw renderer stderr, sensitive filesystem paths, or another account's information.",
  },
  {
    component:
      "PersonalAccountRegistrationController, AuthenticationProducer, IdentityAndAuthenticationStateDataAccessManager, AccountAccessInterface, PersonalAccountFormAccessEntry, PersonalAccountFormRootAction, AuthenticationIdentityProjectionBoundary",
    source: "external_input",
    propagation:
      "Registration and sign-in errors remain on the account form. Registration validation uses 422 and duplicate normalized email uses 409; invalid credentials use 401. Failed identity reads remain unresolved.",
    recovery:
      "Keep fields editable and permit explicit retry after settlement. Clear the password only after confirmed sign-in or departure. Clear the identity projection only after confirmed session invalidation.",
    rollbackOrPreservation:
      "Failed registration creates no account; failed sign-in creates no session. Persist sessions before issuing the cookie and store only the session-token hash.",
    degradation:
      "Keep the visitor at the account form on failed or unavailable requests. Registration does not establish a session or authenticated identity.",
  },
  {
    component:
      "ProjectLibraryInterface, ProjectCollectionQuery, ProjectOpenQuery, PersonalProjectLibrary, project lifecycle mutations",
    source: "protected_request",
    propagation:
      "Report errors beside the affected project action or query. A failed first collection read is unavailable, not an empty library; a failed refresh leaves verified results last-known.",
    recovery:
      "Expose explicit retry through the existing query. Keep rename, duplication, creation, and import drafts after failure. A successful create/duplicate/import is followed by a separate protected project-open read.",
    rollbackOrPreservation:
      "Do not optimistically patch collection membership or persisted names. A failed follow-up open does not reverse a confirmed create, duplicate, or import.",
    degradation:
      "Keep the library visible and do not initialize or navigate to a partial, stale, mismatched, or unauthorized project response.",
  },
  {
    component:
      "ProjectRevisionSaveController, ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager, ProjectSaveInterface, ProjectSaveMutation, ProductionPreflightSaveMutation, BrowserRuntimeEditor, EditorCompositionState",
    source: "external_input",
    propagation:
      "Report 422 composition validation and 409 revision_conflict distinctly; return the committed revision identity only after the SQLite transaction commits.",
    recovery:
      "Keep the draft and allow a later explicit save. A conflict or failed production preflight blocks production; do not automatically merge or retry the save.",
    rollbackOrPreservation:
      "Append the immutable revision and update modified time in one transaction. On validation, conflict, or persistence failure, preserve the prior revision and timestamp. Reconcile success against the submitted snapshot so edits made while saving remain dirty.",
    degradation:
      "Keep the editor usable, retain save errors in context, and do not claim unsaved work is saved or navigate on a failed Save-and-return.",
  },
  {
    component:
      "MediaAssetValidationController, MediaLibraryController, ImmutableSourceMediaStorageDataAccessManager, DurableMediaStorage, MediaAssetInterface, SourceMediaCollectionQuery, EditorMediaLibraryPanel, EditorMediaLibrary",
    source: "media_processing",
    propagation:
      "Associate errors with the relevant upload, source item, or collection. Upload errors distinguish 422 invalid media, 413 source-size limit, and 429 source quota; referenced-source deletion returns 409.",
    recovery:
      "Retain failed original File objects for explicit retry. Offer explicit collection and inspection retries through the existing queries. Do not automatically retry user uploads or deletions.",
    rollbackOrPreservation:
      "Rejected uploads do not create ready assets or consume committed quota. Coordinate byte and metadata operations; compensate or leave staged files inaccessible on failure. Release quota only after successful source deletion.",
    degradation:
      "Keep failed media non-ready; retain sources after failed or reference-restricted deletion. Show an honest unavailable-representation placeholder without changing readiness.",
  },
  {
    component:
      "CompositionAuthoringController, EditorCompositionState, InspectorDraftState, BrowserRuntimeEditor, AudioMixController, CaptionEditingController, EffectStackController, TransitionEditingController",
    source: "external_input",
    propagation:
      "Return actionable field or gesture feedback to the relevant inspector, timeline, canvas, caption tool, effect stack, transition marker, or audio envelope.",
    recovery:
      "Reject invalid pointer, keyboard, inspector, SRT, effect, transition, audio, track, and project-settings candidates without accepting them. Escape or pointer cancellation clears the active gesture candidate. Inspector Cancel clears only its draft.",
    rollbackOrPreservation:
      "Commit an accepted composition operation as one project-scoped history command. A rejected or canceled edit preserves the last valid composition; SRT import is all-or-nothing. Undo/redo restore one command and retain at least 20 reversible edits.",
    degradation:
      "Keep shared timeline, preview, selection, and inspector projections on the last accepted composition. Draft values do not enter save or production before Apply.",
  },
  {
    component:
      "CompositionPreviewController, EditorCanvasPreview, AudioEditingSurface",
    source: "media_processing",
    propagation:
      "Show actionable preview, decode, waveform, or audio-presentation errors in the editor. Discard stale samples whose project, playhead, or composition-version identity does not match.",
    recovery:
      "Use the existing preview lifecycle and cleanup; keep playback scheduling bounded to the existing single loop. Release acquired resources on pause or project teardown.",
    rollbackOrPreservation:
      "Preview failure does not mutate or discard the working composition or saved revision. Preserve the last valid frame and do not substitute unrelated media or a decorative waveform.",
    degradation:
      "Keep the editor usable while reporting unavailable preview/audio data. Preview pixels exclude editor decorations and unapplied inspector drafts.",
  },
  {
    component:
      "PortableProjectPackageInterface, PortableProjectImportMutation, PortableProjectDialogs, PersonalProjectLibrary, PortableProjectPackageController, PortableProjectPackageLifecycleDataAccessManager",
    source: "media_processing",
    propagation:
      "Report structured, redacted import/export errors in the library or editor dialog. Import distinguishes invalid package/media (422), an embedded source over 50 MiB (413), and source-quota exhaustion (429).",
    recovery:
      "Preserve the selected input and permit explicit retry after settlement. Do not automatically retry package import or export.",
    rollbackOrPreservation:
      "Validate package, paths, composition, references, and embedded media before acceptance. Coordinate file finalization and database changes explicitly; rollback database changes and remove or isolate staged/finalized files after failure.",
    degradation:
      "Do not expose partial projects, sources, packages, or downloads. Export is available only after a complete package is durably retrievable.",
  },
  {
    component:
      "ProductionLifecycleController, ProductionJobLifecycleDataAccessManager, ProductionJobSubmissionMutation, EditorProductionSettingsDialog, ProductionPanel",
    source: "protected_request",
    propagation:
      "Report 422 invalid input, 409 changed request under an idempotency key, and 429 per-account in-flight limit distinctly. Add a job to confirmed history only from a durable accepted-job response.",
    recovery:
      "Keep settings drafts after failure and permit explicit resubmission after settlement. Do not synthesize an idempotency key; equivalent caller-key requests resolve to the same logical job for at least 24 hours.",
    rollbackOrPreservation:
      "Persist the captured revision, settings, and idempotency association transactionally before returning acceptance. A failed submission creates no accepted partial job; full worker capacity leaves valid work queued.",
    degradation:
      "Keep the editor usable during encoding. Do not mutate confirmed history or close the dialog on request completion alone.",
  },
  {
    component:
      "ProductionHistoryQuery, ProductionStatusQuery, ProductionCancellationInterface, ProductionCancellationMutation, BrowserRuntimeProductionPanel, ProductionArtifactDownloadService",
    source: "protected_request",
    propagation:
      "Keep read failures contextual and distinguish current confirmed results from last-known data. A failed status read is not terminal. Treat a terminal-job cancellation conflict as rejected, not canceled.",
    recovery:
      "Retry reads through their existing queries; poll status every two seconds while the panel is open and the last confirmed state is queued or processing. On uncertain cancellation, refresh status and keep retry disabled until a successful matching read.",
    rollbackOrPreservation:
      "Do not change status optimistically. Cancellation and success arbitrate to one durable terminal result. Download only after a fresh successful status read confirms succeeded and the artifact response validates.",
    degradation:
      "Retain last-known status as stale, or show unavailable without prior confirmation. Never offer partial artifacts or claim the user saved a browser-offered download.",
  },
  {
    component:
      "FastifyApiRegistrationHost, ProtectedOperationExecutionController, OwnerAuthorizationProducer, FastifyCorsPolicy, FastifyCsrfOriginGuard",
    source: "protected_request",
    propagation:
      "Return documented JSON errors and non-disclosing authorization outcomes. Keep correlation, CORS response exposure, and unsafe-Origin admission distinct from domain outcomes.",
    recovery:
      "Reject absent/invalid principals and denied or missing permits before invoking private handlers. Required route or lifecycle registration failures prevent partial startup.",
    rollbackOrPreservation:
      "Do not proceed to retrieval or mutation after failed authentication, Origin admission, or owner authorization.",
    degradation:
      "Fail closed without disclosing private data, resource metadata, or another account's information.",
  },
  {
    component:
      "PersonalProjectLifecycleController, ProjectRevisionSaveController, TemplateLifecycleController, IdentityAndAuthenticationStateDataAccessManager, ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager, ReusableTemplateLifecycleDataAccessManager, ProductionJobLifecycleDataAccessManager",
    source: "persistence",
    propagation:
      "Return committed results only after their owning SQLite transaction succeeds; return safe structured errors on rejection or persistence failure.",
    recovery:
      "Use the established explicit client retry paths. Do not report a failed transaction as a committed account, project, revision, template, or job mutation.",
    rollbackOrPreservation:
      "Use SQLite transactions for database-only atomic operations. Creation, revision append, associations, and project modification time commit together where specified.",
    degradation:
      "Leave prior authoritative records intact after failed transactions; do not include filesystem effects within an asserted SQLite transaction.",
  },
  {
    component:
      "ProductionRenderWorker, ProductionJobLifecycleDataAccessManager_A, SqliteTransactionScope_A",
    source: "worker_attempt",
    propagation:
      "Persist redacted production diagnostics with correlation ID when available, UTC timestamp, attempt, and description. Do not expose raw renderer stderr or sensitive paths.",
    recovery:
      "Recover the original durable job and captured inputs after restart. Retry retryable/interrupted work as the same job for no more than three total attempts; retry failed progress checkpoints and worker recovery/queue initialization without creating replacement jobs.",
    rollbackOrPreservation:
      "Commit claims, checkpoints, retries, and terminal outcomes only after SQLite commit. Verify and durably finalize output before attaching an artifact reference. Cancellation and success cannot both commit.",
    degradation:
      "Keep partial or abandoned output inaccessible. Permanently invalid input or exhausted attempts becomes an honest terminal failure; accepted queued jobs remain durable.",
  },
];
