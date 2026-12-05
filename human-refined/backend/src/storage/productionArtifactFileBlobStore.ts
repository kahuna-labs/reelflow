export interface PrivateDurableProductionArtifactFileBlobStore {
  createAttemptOutput(
    jobId: string,
    attempt: number,
  ): Promise<{
    storageObjectId: string;
    privateOutputPath: string;
  }>;

  finalizeAttemptOutput(storageObjectId: string): Promise<void>;

  readFinalizedArtifact(
    storageObjectId: string,
  ): Promise<NodeJS.ReadableStream>;

  discardStagedAttemptOutput(storageObjectId: string): Promise<void>;

  removeArtifact(storageObjectId: string): Promise<void>;
}
