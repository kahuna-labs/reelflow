import { randomUUID } from "node:crypto";
import { finished } from "node:stream/promises";

import type { PortableProjectPackageEntity } from "../domain/projects";
import type { SqlitePortableProjectPackageMetadataRepository } from "../persistence/repositories";
import { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";
import { DurableMediaStorage } from "../storage/durable-media-storage";

export class PortableProjectPackageLifecycleDataAccessManager {
  // The repository adapter must use the connectivity provider backing this transaction scope.
  constructor(
    private readonly packageRepository: SqlitePortableProjectPackageMetadataRepository,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
    private readonly durableMediaStorage: DurableMediaStorage,
  ) {}

  private async verifyCompleteObjectIsReadable(
    storageObjectId: string,
  ): Promise<void> {
    const stream = await this.durableMediaStorage.readObject(storageObjectId);
    const completion = finished(stream);
    stream.resume();
    await completion;
  }

  /**  */
  async readCommittedPackage(
    ownerAccountId: string,
    packageId: string,
  ): Promise<PortableProjectPackageEntity> {
    const packageRecord = await this.packageRepository.findOwnedPackage(
      ownerAccountId,
      packageId,
    );

    if (packageRecord === null) {
      throw new Error("Committed portable project package is unavailable");
    }

    await this.verifyCompleteObjectIsReadable(packageRecord.storageObjectId);
    return packageRecord;
  }

  /**  */
  async persistCompletedPackage(input: {
    ownerAccountId: string;
    revisionId: string;
    suggestedFilename: string;
    bytes: AsyncIterable<Uint8Array>;
  }): Promise<PortableProjectPackageEntity> {
    const packageRecord: PortableProjectPackageEntity = {
      packageId: randomUUID(),
      ownerAccountId: input.ownerAccountId,
      revisionId: input.revisionId,
      suggestedFilename: input.suggestedFilename,
      storageObjectId: randomUUID(),
    };

    try {
      await this.durableMediaStorage.stageObject(
        packageRecord.storageObjectId,
        input.bytes,
      );
      await this.durableMediaStorage.finalizeObject(
        packageRecord.storageObjectId,
      );
      await this.verifyCompleteObjectIsReadable(packageRecord.storageObjectId);

      await this.sqliteTransactionScope.run(async () => {
        await this.packageRepository.insertPackageRecord(packageRecord);
      });

      return packageRecord;
    } catch (error: unknown) {
      await this.durableMediaStorage.removeObject(packageRecord.storageObjectId);
      throw error;
    }
  }
}

// 
