import type { ProjectFrameRate } from "../types/domain";

export interface ConcurrencyContract {
  browserComposition: {
    scope: "project";
    gestureCommit: "one accepted pointer gesture produces one history command";
    asyncResponse: "apply only when project, request, and submitted-snapshot identities still match";
    staleProjectSave: "reject with 409 revision_conflict; preserve the working draft";
  };
  sourceUpload: {
    limitBytesPerAccount: 314572800;
    perFileLimitBytes: 52428800;
    quotaCommit: "serialize quota checks/reservations with source metadata commitment";
    acceptance: "commit only when original bytes and metadata are durably retrievable";
  };
  projectPersistence: {
    save: "compare expected current revision and append revision/update modified time in one SQLite transaction";
    createOrDuplicate: "commit project, initial revision, and source associations atomically";
    sourceDeletion: "recheck ownership and retaining references at deletion time";
  };
  production: {
    jobsInFlightPerAccount: 20;
    processingJobsInstallationWide: 3;
    attemptsPerJob: 3;
    idempotency: "same account, operation, key, and equivalent request resolves to the same job for at least 24 hours; changed values conflict";
    terminalOutcome: "durable compare-and-set; exactly one terminal state commits";
    cancellation: "arbitrate against success in the durable job lifecycle";
  };
  filePersistence: {
    databaseAndFilesystem: "coordinate explicitly; SQLite transactions do not include file operations";
    artifactPublication: "verify and durably finalize before committing the successful artifact reference";
    failure: "remove staged files or leave them inaccessible when the associated database operation fails";
  };
}

export interface BoundaryValidationRules {
  accountRegistration: {
    email: "trimmed ASCII case-insensitive uniqueness";
    password: "salted expensive one-way hashing; no minimum length specified";
    registrationCreatesSession: false;
  };
  blankProjectCreation: {
    name: "required";
    frameRate: ProjectFrameRate;
    defaultFrameRate: 30;
    initialCanvas: {
      width: 1280;
      height: 720;
      background: "black";
    };
  };
  projectRevisionSave: {
    expectedRevision: "must match current saved revision";
    staleRevisionStatus: 409;
    invalidCompositionStatus: 422;
    composition: "ProjectCompositionConsistencyAggregate";
  };
  mediaSource: {
    maximumFileSizeBytes: 52428800;
    accountCommittedSourceQuotaBytes: 314572800;
    validateDecodedContent: true;
    invalidOrUnsupportedMediaStatus: 422;
    oversizedSourceStatus: 413;
    quotaExceededStatus: 429;
  };
  portableProjectImport: {
    validateArchiveContentsAndPaths: true;
    validateEmbeddedMedia: true;
    enforceSourceAndCompositionLimits: true;
    invalidPackageOrMediaStatus: 422;
    oversizedEmbeddedSourceStatus: 413;
    quotaExceededStatus: 429;
    commitOnlyAfterAllSourcesAndProjectAreDurable: true;
  };
  productionSubmission: {
    resolution: {
      width: 1280;
      height: 720;
    };
    frameRate: ProjectFrameRate;
    quality: "draft" | "balanced" | "high_quality";
    compositionDurationSeconds: {
      minimum: 2;
      maximum?: number;
    };
    inFlightAccountLimit: 20;
    installationProcessingLimit: 3;
    idempotencyKey?: {
      minimumLength: 1;
      maximumLength: 128;
      characters: "printable ASCII";
      changedEquivalentRequestStatus: 409;
      inFlightLimitStatus: 429;
      invalidRequestStatus: 422;
    };
  };
}

export interface ErrorHandlingContract {
  component: string;
  source:
    | "external_input"
    | "protected_request"
    | "transport"
    | "persistence"
    | "media_processing"
    | "worker_attempt";
  propagation: string;
  recovery: string;
  rollbackOrPreservation: string;
  degradation: string;
}
