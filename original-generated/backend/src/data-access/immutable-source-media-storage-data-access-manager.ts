import { randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";

import type { OwnedSourceMediaEntity } from "../domain/media";
import type { SqliteOwnedSourceMediaRepository } from "../persistence/repositories";
import type { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";
import type { DurableMediaStorage } from "../storage/durable-media-storage";

const maximumCommittedSourceBytes = 300 * 1024 * 1024;

interface StagedImportedSource {
  storageObjectId: string;
  state: "staged" | "finalized";
}

interface SourceByteBackup {
  storageObjectId: string;
  chunks: Buffer[];
}

export type SourceDeletionOutcome =
  | { outcome: "deleted" }
  | { outcome: "not_found" }
  | { outcome: "referenced" };

class SourceDeletionRejected extends Error {
  constructor(readonly outcome: "not_found" | "referenced") {
    super(`Source deletion was rejected: ${outcome}`);
  }
}

export class SourceFileSizeLimitError extends Error {
  constructor() {
    super("The source file exceeds the supported size limit.");
    this.name = "SourceFileSizeLimitError";
  }
}

export class SourceQuotaExceededError extends Error {
  constructor() {
    super("The account's committed source-media quota is full.");
    this.name = "SourceQuotaExceededError";
  }
}

function isSourceQuotaExceededFailure(error: unknown): boolean {
  return (
    error instanceof SourceQuotaExceededError ||
    (error instanceof Error && error.message === "source_quota_exceeded")
  );
}

export class OwnedSourceUnavailableError extends Error {
  constructor() {
    super("Source is unavailable");
    this.name = "OwnedSourceUnavailableError";
  }
}

export class ImmutableSourceMediaStorageDataAccessManager {
  private readonly stagedImportedSources = new Map<string, StagedImportedSource>();

  constructor(
    private readonly sourceMediaRepository: SqliteOwnedSourceMediaRepository,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
    private readonly durableMediaStorage: DurableMediaStorage,
  ) {}

  async listReadyOwnedSources(
    ownerAccountId: string,
  ): Promise<OwnedSourceMediaEntity[]> {
    return this.sourceMediaRepository.listReadySourcesByOwner(ownerAccountId);
  }

  /**
   * Checks whether an import can fit the current owner quota without reserving
   * bytes. The source insert trigger rechecks the quota during commitment.
   */
  async checkImportQuota(
    ownerAccountId: string,
    additionalSourceBytes: number,
  ): Promise<void> {
    if (
      ownerAccountId.length === 0 ||
      !Number.isSafeInteger(additionalSourceBytes) ||
      additionalSourceBytes < 0
    ) {
      throw new TypeError("The import quota check input is invalid");
    }

    const committedSources =
      await this.sourceMediaRepository.listReadySourcesByOwner(ownerAccountId);
    const committedBytes = committedSources.reduce(
      (total, source) => total + source.byteSize,
      0,
    );

    if (
      !Number.isSafeInteger(committedBytes) ||
      committedBytes + additionalSourceBytes > maximumCommittedSourceBytes
    ) {
      throw new SourceQuotaExceededError();
    }
  }

  // 
  async reserveAndCommitSource(source: OwnedSourceMediaEntity): Promise<void> {
    try {
      await this.durableMediaStorage.finalizeObject(source.storageObjectId);
      await this.sqliteTransactionScope.run(() =>
        this.sourceMediaRepository.insertReadySourceWithinQuota(source),
      );
    } catch (error: unknown) {
      // removeObject is the shared cleanup path for staged and finalized bytes.
      await this.durableMediaStorage.removeObject(source.storageObjectId);
      if (isSourceQuotaExceededFailure(error)) {
        throw new SourceQuotaExceededError();
      }
      throw error;
    }
  }

  // 
  async checkReferencesAndDeleteMetadata(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<boolean> {
    return this.deleteUnreferencedSource(ownerAccountId, sourceId);
  }

  // 
  async readReadyOwnedSource(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<OwnedSourceMediaEntity> {
    const source = await this.sourceMediaRepository.findReadySourceByOwner(
      ownerAccountId,
      sourceId,
    );

    if (source === null) {
      throw new OwnedSourceUnavailableError();
    }

    return source;
  }

  // 
  async deleteUnreferencedSource(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<boolean> {
    const result = await this.deleteUnreferencedSourceWithOutcome(
      ownerAccountId,
      sourceId,
    );
    return result.outcome === "deleted";
  }

  /**
   * Rechecks ownership and every retaining reference before deleting bytes and
   * metadata. The repository treats queued/processing production references
   * as retained through each job's captured immutable revision associations.
   */
  async deleteUnreferencedSourceWithOutcome(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<SourceDeletionOutcome> {
    const compensation: { backup?: SourceByteBackup } = {};

    try {
      return await this.sqliteTransactionScope.run<SourceDeletionOutcome>(
        async () => {
          const ownedSource =
            await this.sourceMediaRepository.findOwnedSourceForDeletion(
              ownerAccountId,
              sourceId,
            );

          if (ownedSource === null) {
            return { outcome: "not_found" };
          }

          if (ownedSource.hasRetainingReferences) {
            return { outcome: "referenced" };
          }

          const chunks = await this.readOriginalObject(
            ownedSource.source.storageObjectId,
          );
          compensation.backup = {
            storageObjectId: ownedSource.source.storageObjectId,
            chunks,
          };

          await this.durableMediaStorage.removeObject(
            ownedSource.source.storageObjectId,
          );

          const metadataDeletionOutcome =
            await this.sourceMediaRepository.deleteSourceMetadataIfUnreferenced(
              ownerAccountId,
              sourceId,
            );

          if (metadataDeletionOutcome !== "deleted") {
            throw new SourceDeletionRejected(metadataDeletionOutcome);
          }

          return { outcome: "deleted" };
        },
      );
    } catch (error: unknown) {
      const backup = compensation.backup;

      if (backup !== undefined) {
        await this.restoreOriginalObject(backup);
      }

      if (error instanceof SourceDeletionRejected) {
        return { outcome: error.outcome };
      }

      throw error;
    }
  }

  // 
  async stageImportedSourceBytes(
    sourceId: string,
    originalBytes: AsyncIterable<Uint8Array>,
  ): Promise<string> {
    if (this.stagedImportedSources.has(sourceId)) {
      throw new Error("Imported source bytes are already staged");
    }

    const storageObjectId = randomUUID();

    try {
      await this.durableMediaStorage.stageObject(storageObjectId, originalBytes);
    } catch (error: unknown) {
      await this.durableMediaStorage.removeObject(storageObjectId);
      throw error;
    }

    this.stagedImportedSources.set(sourceId, {
      storageObjectId,
      state: "staged",
    });

    return storageObjectId;
  }

  // 
  async finalizeImportedSourceBytes(sourceId: string): Promise<void> {
    const stagedSource = this.stagedImportedSources.get(sourceId);

    if (stagedSource === undefined || stagedSource.state !== "staged") {
      throw new Error("Staged imported source bytes are unavailable");
    }

    try {
      await this.durableMediaStorage.finalizeObject(
        stagedSource.storageObjectId,
      );
    } catch (error: unknown) {
      await this.durableMediaStorage.removeObject(stagedSource.storageObjectId);
      this.stagedImportedSources.delete(sourceId);
      throw error;
    }

    this.stagedImportedSources.set(sourceId, {
      storageObjectId: stagedSource.storageObjectId,
      state: "finalized",
    });
  }

  // 
  async commitImportedSourceMetadata(
    sources: OwnedSourceMediaEntity[],
  ): Promise<void> {
    const committedSources = sources.map((source) => {
      const stagedSource = this.stagedImportedSources.get(source.sourceId);

      if (stagedSource === undefined || stagedSource.state !== "finalized") {
        throw new Error("Finalized imported source bytes are unavailable");
      }

      if (source.storageObjectId !== stagedSource.storageObjectId) {
        throw new TypeError("Imported source storage identity is inconsistent");
      }

      return {
        source: {
          ...source,
          storageObjectId: stagedSource.storageObjectId,
        },
        storageObjectId: stagedSource.storageObjectId,
      };
    });

    if (committedSources.length === 0) {
      return;
    }

    try {
      // The imported-source writer below participates in this transaction, so
      // a later project or association failure rolls back the full batch.
      await this.sqliteTransactionScope.run(() =>
        this.commitImportedSourceMetadataWithinTransaction(
          committedSources.map(({ source }) => source),
        ),
      );
    } catch (error: unknown) {
      for (const committedSource of committedSources) {
        await this.durableMediaStorage.removeObject(
          committedSource.storageObjectId,
        );
        this.stagedImportedSources.delete(committedSource.source.sourceId);
      }

      if (isSourceQuotaExceededFailure(error)) {
        throw new SourceQuotaExceededError();
      }
      throw error;
    }

    for (const committedSource of committedSources) {
      this.stagedImportedSources.delete(committedSource.source.sourceId);
    }
  }

  /**
   * Inserts imported source metadata using the caller's active SQLite
   * transaction so project, revision, and source associations can commit
   * together.
   */
  async commitImportedSourceMetadataWithinTransaction(
    sources: readonly OwnedSourceMediaEntity[],
  ): Promise<void> {
    this.sqliteTransactionScope.assertActiveTransaction();

    const committedSources = sources.map((source) => {
      const stagedSource = this.stagedImportedSources.get(source.sourceId);

      if (stagedSource === undefined || stagedSource.state !== "finalized") {
        throw new Error("Finalized imported source bytes are unavailable");
      }

      return {
        ...source,
        storageObjectId: stagedSource.storageObjectId,
      };
    });

    try {
      for (const source of committedSources) {
        await this.sourceMediaRepository.insertReadySourceWithinQuota(source);
      }
    } catch (error: unknown) {
      if (isSourceQuotaExceededFailure(error)) {
        throw new SourceQuotaExceededError();
      }
      throw error;
    }
  }

  /**
   * Releases staging references only after the enclosing SQLite transaction
   * has committed imported source metadata.
   */
  completeImportedSourceMetadataCommit(
    sources: readonly OwnedSourceMediaEntity[],
  ): void {
    for (const source of sources) {
      this.stagedImportedSources.delete(source.sourceId);
    }
  }

  /** Removes one staged or finalized import object and its local tracking. */
  async discardImportedSourceBytes(sourceId: string): Promise<void> {
    const stagedSource = this.stagedImportedSources.get(sourceId);

    if (stagedSource === undefined) {
      return;
    }

    await this.durableMediaStorage.removeObject(stagedSource.storageObjectId);
    this.stagedImportedSources.delete(sourceId);
  }

  // 
  async readSourceMetadata(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<OwnedSourceMediaEntity> {
    return this.readReadyOwnedSource(ownerAccountId, sourceId);
  }

  private async readOriginalObject(
    storageObjectId: string,
  ): Promise<Buffer[]> {
    const sourceStream = new Readable().wrap(
      await this.durableMediaStorage.readObject(storageObjectId),
    );
    const chunks: Buffer[] = [];

    for await (const chunk of sourceStream) {
      chunks.push(Buffer.from(chunk));
    }

    return chunks;
  }

  private async restoreOriginalObject(backup: SourceByteBackup): Promise<void> {
    await this.durableMediaStorage.removeObject(backup.storageObjectId);
    await this.durableMediaStorage.stageObject(
      backup.storageObjectId,
      this.bufferedBytes(backup.chunks),
    );
    await this.durableMediaStorage.finalizeObject(backup.storageObjectId);
  }

  private async *bufferedBytes(
    chunks: readonly Buffer[],
  ): AsyncGenerator<Uint8Array> {
    for (const chunk of chunks) {
      yield chunk;
    }
  }
}

// 
