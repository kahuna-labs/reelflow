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
