export interface PrivateDurableSourceAndPortablePackageFileBlobStore {
  stageObject(
    storageObjectId: string,
    bytes: AsyncIterable<Uint8Array>,
  ): Promise<void>;

  finalizeObject(storageObjectId: string): Promise<void>;

  readObject(storageObjectId: string): Promise<NodeJS.ReadableStream>;

  removeObject(storageObjectId: string): Promise<void>;
}
