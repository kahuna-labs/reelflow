import type {
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
} from "../domain/composition";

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
    composition: ProjectCompositionConsistencyAggregate;
  };
  mediaSource: {
    maximumFileSizeBytes: number;
    accountCommittedSourceQuotaBytes: number;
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
