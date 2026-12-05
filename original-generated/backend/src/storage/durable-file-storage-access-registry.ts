import { MediaAssetValidationController } from "../api/media/media-asset-validation-controller";
import { MediaLibraryController } from "../api/media/media-library-controller";
import { PortableProjectPackageController } from "../api/packages/portable-project-package-controller";
import { AccountOwnedContentRetrievalController } from "../api/protected/account-owned-content-retrieval-controller";
import { ImmutableSourceMediaStorageDataAccessManager } from "../data-access/immutable-source-media-storage-data-access-manager";
import { PortableProjectPackageLifecycleDataAccessManager } from "../data-access/portable-project-package-lifecycle-data-access-manager";
import { DurableMediaStorage } from "./durable-media-storage";

interface RegisteredFileStorageParticipants {
  readonly durable_media_storage: DurableMediaStorage;
  readonly immutable_source_media_storage_data_access_manager: ImmutableSourceMediaStorageDataAccessManager;
  readonly portable_project_package_lifecycle_data_access_manager: PortableProjectPackageLifecycleDataAccessManager;
  readonly media_asset_validation_controller: MediaAssetValidationController;
  readonly media_library_controller: MediaLibraryController;
  readonly account_owned_content_retrieval_controller: AccountOwnedContentRetrievalController;
  readonly portable_project_package_controller: PortableProjectPackageController;
}

export class DurableFileStorageAccessRegistry {
  private participants: RegisteredFileStorageParticipants | undefined;

  register_file_storage_participants(
    durable_media_storage: DurableMediaStorage,
    immutable_source_media_storage_data_access_manager: ImmutableSourceMediaStorageDataAccessManager,
    portable_project_package_lifecycle_data_access_manager: PortableProjectPackageLifecycleDataAccessManager,
    media_asset_validation_controller: MediaAssetValidationController,
    media_library_controller: MediaLibraryController,
    account_owned_content_retrieval_controller: AccountOwnedContentRetrievalController,
    portable_project_package_controller: PortableProjectPackageController,
  ): void {
    if (this.participants !== undefined) {
      throw new Error("File-storage participants are already registered");
    }

    if (!(durable_media_storage instanceof DurableMediaStorage)) {
      throw new TypeError("A valid DurableMediaStorage instance is required");
    }

    if (
      !(
        immutable_source_media_storage_data_access_manager instanceof
        ImmutableSourceMediaStorageDataAccessManager
      )
    ) {
      throw new TypeError(
        "A valid ImmutableSourceMediaStorageDataAccessManager instance is required",
      );
    }

    if (
      !(
        portable_project_package_lifecycle_data_access_manager instanceof
        PortableProjectPackageLifecycleDataAccessManager
      )
    ) {
      throw new TypeError(
        "A valid PortableProjectPackageLifecycleDataAccessManager instance is required",
      );
    }

    if (
      !(media_asset_validation_controller instanceof MediaAssetValidationController)
    ) {
      throw new TypeError("A valid MediaAssetValidationController instance is required");
    }

    if (!(media_library_controller instanceof MediaLibraryController)) {
      throw new TypeError("A valid MediaLibraryController instance is required");
    }

    if (
      !(
        account_owned_content_retrieval_controller instanceof
        AccountOwnedContentRetrievalController
      )
    ) {
      throw new TypeError(
        "A valid AccountOwnedContentRetrievalController instance is required",
      );
    }

    if (
      !(
        portable_project_package_controller instanceof
        PortableProjectPackageController
      )
    ) {
      throw new TypeError(
        "A valid PortableProjectPackageController instance is required",
      );
    }

    const participantInstances = new Set<object>([
      durable_media_storage,
      immutable_source_media_storage_data_access_manager,
      portable_project_package_lifecycle_data_access_manager,
      media_asset_validation_controller,
      media_library_controller,
      account_owned_content_retrieval_controller,
      portable_project_package_controller,
    ]);

    if (participantInstances.size !== 7) {
      throw new Error("File-storage participants must be distinct instances");
    }

    this.participants = Object.freeze({
      durable_media_storage,
      immutable_source_media_storage_data_access_manager,
      portable_project_package_lifecycle_data_access_manager,
      media_asset_validation_controller,
      media_library_controller,
      account_owned_content_retrieval_controller,
      portable_project_package_controller,
    });

    Object.freeze(this);
  }
}

// 
