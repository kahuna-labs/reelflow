import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { link, mkdir, open, rm, rmdir, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { PrivateDurableSourceAndPortablePackageFileBlobStore } from "../contracts/storage";
import type { RuntimeConfig } from "../config/runtimeConfig";
import type { PrivateDurableProductionArtifactFileBlobStore } from "./productionArtifactFileBlobStore";

export class DurableMediaStorage
  implements
    PrivateDurableSourceAndPortablePackageFileBlobStore,
    PrivateDurableProductionArtifactFileBlobStore
{
  constructor(private readonly config: RuntimeConfig) {}

  private objectPaths(storageObjectId: string): {
    root: string;
    identityHash: string;
    stagedPath: string;
    finalizedPath: string;
  } {
    const root = resolve(this.config.private_storage.source_and_package_root);
    const identityHash = createHash("sha256")
      .update(storageObjectId, "utf8")
      .digest("hex");

    return {
      root,
      identityHash,
      stagedPath: join(root, `${identityHash}.staged`),
      finalizedPath: join(root, `${identityHash}.object`),
    };
  }

  private productionArtifactPaths(storageObjectId: string): {
    root: string;
    objectDirectory: string;
    stagedPath: string;
    finalizedPath: string;
  } {
    if (storageObjectId.length === 0) {
      throw new TypeError("A production artifact storage identity is required.");
    }

    const root = resolve(this.config.private_storage.production_artifact_root);
    const identityHash = createHash("sha256")
      .update(storageObjectId, "utf8")
      .digest("hex");
    const objectDirectory = join(root, identityHash);

    return {
      root,
      objectDirectory,
      stagedPath: join(objectDirectory, "attempt.mp4"),
      finalizedPath: join(objectDirectory, "artifact.mp4"),
    };
  }

  private async syncFile(filePath: string): Promise<void> {
    const file = await open(filePath, "r");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
  }

  private async syncDirectory(directoryPath: string): Promise<void> {
    const directory = await open(directoryPath, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  async stageObject(
    storageObjectId: string,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<void> {
    const { root, identityHash, stagedPath } =
      this.objectPaths(storageObjectId);
    await mkdir(root, { recursive: true });

    const temporaryPath = join(
      root,
      `${identityHash}.${randomUUID()}.partial`,
    );

    try {
      await pipeline(
        Readable.from(bytes),
        createWriteStream(temporaryPath, { flags: "wx" }),
      );
      await this.syncFile(temporaryPath);

      // Publish the staged name only after the complete byte stream is written.
      await link(temporaryPath, stagedPath);
      await unlink(temporaryPath);
      await this.syncDirectory(root);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async finalizeObject(storageObjectId: string): Promise<void> {
    const { root, stagedPath, finalizedPath } =
      this.objectPaths(storageObjectId);

    // Linking publishes complete bytes atomically and does not replace an
    // existing immutable object.
    await link(stagedPath, finalizedPath);
    await this.syncDirectory(root);
    await unlink(stagedPath);
    await this.syncDirectory(root);
  }

  async readObject(
    storageObjectId: string,
  ): Promise<NodeJS.ReadableStream> {
    const { finalizedPath } = this.objectPaths(storageObjectId);
    const file = await open(finalizedPath, "r");
    return file.createReadStream();
  }

  async removeObject(storageObjectId: string): Promise<void> {
    const { root, stagedPath, finalizedPath } =
      this.objectPaths(storageObjectId);
    await mkdir(root, { recursive: true });
    await rm(stagedPath, { force: true });
    await rm(finalizedPath, { force: true });
    await this.syncDirectory(root);
  }

  async stageAndFinalizeSource(
    storageObjectId: string,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<void> {
    // 
    await this.stageObject(storageObjectId, bytes);
    await this.finalizeObject(storageObjectId);
  }

  async removeOriginalSourceBytes(storageObjectId: string): Promise<void> {
    // 
    await this.removeObject(storageObjectId);
  }

  async readSourceBytes(
    storageObjectId: string,
  ): Promise<NodeJS.ReadableStream> {
    // 
    return this.readObject(storageObjectId);
  }

  async stageFile(
    storageObjectId: string,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<void> {
    // 
    await this.stageObject(storageObjectId, bytes);
  }

  async read(storageObjectId: string): Promise<NodeJS.ReadableStream> {
    // 
    return this.readObject(storageObjectId);
  }

  async readOriginalBytes(
    storageObjectId: string,
  ): Promise<NodeJS.ReadableStream> {
    // 
    return this.readObject(storageObjectId);
  }

  async finalizeFile(storageObjectId: string): Promise<void> {
    // 
    await this.finalizeObject(storageObjectId);
  }

  async createAttemptOutput(
    jobId: string,
    attempt: number,
  ): Promise<{ storageObjectId: string; privateOutputPath: string }> {
    if (jobId.trim().length === 0 || !Number.isInteger(attempt) || attempt < 1) {
      throw new TypeError("A production job and positive attempt are required.");
    }

    await mkdir(
      resolve(this.config.private_storage.production_artifact_root),
      { recursive: true },
    );

    for (;;) {
      const storageObjectId = randomUUID();
      const paths = this.productionArtifactPaths(storageObjectId);

      try {
        await mkdir(paths.objectDirectory);
        return {
          storageObjectId,
          privateOutputPath: paths.stagedPath,
        };
      } catch (error: unknown) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EEXIST"
        ) {
          continue;
        }

        throw error;
      }
    }
  }

  async finalizeAttemptOutput(storageObjectId: string): Promise<void> {
    const paths = this.productionArtifactPaths(storageObjectId);
    await this.syncFile(paths.stagedPath);
    await link(paths.stagedPath, paths.finalizedPath);
    await this.syncDirectory(paths.objectDirectory);
    await unlink(paths.stagedPath);
    await this.syncDirectory(paths.objectDirectory);
  }

  async readFinalizedArtifact(
    storageObjectId: string,
  ): Promise<NodeJS.ReadableStream> {
    const { finalizedPath } = this.productionArtifactPaths(storageObjectId);
    const file = await open(finalizedPath, "r");
    return file.createReadStream();
  }

  async removeArtifact(storageObjectId: string): Promise<void> {
    const paths = this.productionArtifactPaths(storageObjectId);
    await rm(paths.stagedPath, { force: true });
    await rm(paths.finalizedPath, { force: true });
    try {
      await rmdir(paths.objectDirectory);
      await this.syncDirectory(paths.root);
    } catch (error: unknown) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error;
    }
  }

  async discardStagedAttemptOutput(storageObjectId: string): Promise<void> {
    const paths = this.productionArtifactPaths(storageObjectId);
    await rm(paths.stagedPath, { force: true });

    try {
      await rmdir(paths.objectDirectory);
      await this.syncDirectory(paths.root);
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTEMPTY")
      ) {
        return;
      }

      throw error;
    }
  }
}
