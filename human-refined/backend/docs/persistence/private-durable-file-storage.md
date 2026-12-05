# Private Durable File Storage

- **PersistenceAuthorityId:** `private_durable_file_storage`
- **TechnologyKind:** `embedded_file_store`
- **App-Facing Persistence Access Style:** `file_blob_store`
- **AuthoritativeOwner:** `DurableMediaStorage` for original source and portable-project package bytes; `ProductionRenderWorker` for finalized production-artifact bytes.
- **What it stores:** Immutable original source bytes, complete portable-project package bytes, and finalized decodable MP4 artifact bytes, each addressed by its persisted opaque storage identity.
- **Accessing components/services:** `DurableMediaStorage`, `MediaAssetValidationController`, `MediaLibraryController`, `AccountOwnedContentRetrievalController`, `PortableProjectPackageController`, `PortableProjectPackageLifecycleDataAccessManager`, `ProductionRenderWorker`, `ProductionArtifactDownloadService`.
- **Backed domain artifacts:** Original bytes of `OwnedSourceMediaEntity`; package bytes of `PortableProjectPackageEntity`; artifact bytes referenced by `DurableProductionJobLifecycleEntity`.

## Private Durable File Objects

private durable file objects
  media_sources.storage_object_id              -> immutable original source bytes
  portable_project_packages.storage_object_id  -> complete portable-project package bytes
  production_jobs.artifact_id                  -> finalized MP4 artifact bytes

## Private Availability Conditions

- Storage object identities are opaque and independent of filenames. File access does not authorize retrieval.
- Staged and partial objects remain inaccessible as accepted resources until complete finalization.
- Original source bytes remain immutable after acceptance.
- A package record is committed only when its complete package bytes are durably retrievable.
- Production artifacts remain private until verified, durably finalized, and referenced by a succeeded job. Failed and canceled jobs expose no completed artifact.
