import type { ImmutableSourceMediaStorageDataAccessManager } from "../data-access/immutable-source-media-storage-data-access-manager";
import type { PortableProjectPackageLifecycleDataAccessManager } from "../data-access/portable-project-package-lifecycle-data-access-manager";
import type { ProductionJobLifecycleDataAccessManager } from "../data-access/production-job-lifecycle-data-access-manager";
import { OwnedSourceUnavailableError } from "../data-access/immutable-source-media-storage-data-access-manager";
import type { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import type { ReusableTemplateLifecycleDataAccessManager } from "../data-access/reusable-template-lifecycle-data-access-manager";
import type { ImmutableProjectRevisionEntity } from "../domain/projects";
import type {
  AuthenticatedRequestPrincipal,
  ProtectedOperation,
} from "./accessControl";

export type AuthorizationDecision = "permit" | "deny";
export type OwnerAuthorizationDecision = AuthorizationDecision;

export class OwnerAuthorizationProducer {
  constructor(
    private readonly projectOwnershipAndImmutableRevisionHistoryDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    private readonly reusableTemplateLifecycleDataAccessManager: ReusableTemplateLifecycleDataAccessManager,
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
    private readonly portableProjectPackageLifecycleDataAccessManager: PortableProjectPackageLifecycleDataAccessManager,
    private readonly productionJobLifecycleDataAccessManager: ProductionJobLifecycleDataAccessManager,
  ) {}

  async authorizeOwnerOperation(
    principal: AuthenticatedRequestPrincipal,
    operation: ProtectedOperation,
    resourceId: string,
  ): Promise<OwnerAuthorizationDecision> {
    switch (operation) {
      case "read_template_collection": {
        return this.authorizeTemplateCollectionRead(principal, resourceId);
      }

      case "read_template": {
        return this.authorizeTemplateRead(principal, resourceId);
      }

      case "rename_template": {
        // 
        return this.authorizeTemplateOwner(principal, resourceId);
      }

      case "remove_template": {
        // 
        return this.authorizeTemplateOwner(principal, resourceId);
      }

      case "read_project":
      case "save_project":
      case "duplicate_project":
      case "delete_project":
      case "rename_project":
      case "read_revision_identity": {
        if (operation === "read_project") {
          // 
        } else if (operation === "save_project") {
          // 
        } else if (operation === "read_revision_identity") {
          // 
        } else if (operation === "rename_project") {
          // 
        } else if (operation === "duplicate_project") {
          // 
        } else {
          // 
        }

        return this.authorizeProjectOwner(principal, resourceId);
      }

      case "read_project_collection": {
        return this.authorizeProjectCollectionRead(principal, resourceId);
      }

      case "create_project_from_template": {
        // 
        return this.authorizeTemplateRead(principal, resourceId);
      }

      case "create_template": {
        // The dedicated gate path supplies the project and revision identities; fail closed otherwise.
        return "deny";
      }

      case "read_private_source":
      case "read_export_input": {
        // 
        return this.authorizeSourceOwner(principal, resourceId);
      }

      case "read_source_collection": {
        return this.authorizeSourceCollectionRead(principal, resourceId);
      }

      case "read_production_input": {
        return this.authorizeProductionInput(principal, resourceId);
      }

      case "delete_source_media": {
        // 
        return this.authorizeSourceOwner(principal, resourceId);
      }

      case "upload_source_media": {
        // 
        return "permit";
      }

      case "import_project_package": {
        // 
        return "permit";
      }

      case "create_project": {
        return "permit";
      }

      case "submit_production": {
        // 
        return this.authorizeProjectOwner(principal, resourceId);
      }

      case "read_production_history": {
        // 
        return this.authorizeProjectOwner(principal, resourceId);
      }

      case "read_production_status": {
        // 
        return this.authorizeProductionJobOwner(principal, resourceId);
      }

      case "cancel_production": {
        // 
        return this.authorizeProductionJobOwner(principal, resourceId);
      }

      case "read_production_artifact": {
        return this.authorizeProductionJobOwner(principal, resourceId);
      }

      case "export_project_package": {
        // 
        return this.authorizeProjectOwner(principal, resourceId);
      }

      case "download_project_package": {
        return this.authorizePackageDownload(principal, resourceId);
      }

      default: {
        // Unknown operation values are denied.
        return "deny";
      }
    }
  }

  async authorizeProjectCollectionRead(
    principal: AuthenticatedRequestPrincipal,
    ownerAccountId: string,
  ): Promise<OwnerAuthorizationDecision> {
    // The collection route supplies the authenticated account as its resource identity.
    return principal.accountId === ownerAccountId ? "permit" : "deny";
  }

  async authorizeSourceCollectionRead(
    principal: AuthenticatedRequestPrincipal,
    ownerAccountId: string,
  ): Promise<OwnerAuthorizationDecision> {
    // The collection route supplies the authenticated account as its resource identity.
    return principal.accountId === ownerAccountId ? "permit" : "deny";
  }

  async authorizeTemplateCollectionRead(
    principal: AuthenticatedRequestPrincipal,
    ownerAccountId: string,
  ): Promise<OwnerAuthorizationDecision> {
    // 
    return principal.accountId === ownerAccountId ? "permit" : "deny";
  }

  async authorizeTemplateInput(
    principal: AuthenticatedRequestPrincipal,
    sourceId: string,
  ): Promise<OwnerAuthorizationDecision> {
    // Template detail and creation authorization check each referenced source before retrieval or persistence.
    return this.authorizeSourceOwner(principal, sourceId);
  }

  async authorizeProductionInput(
    principal: AuthenticatedRequestPrincipal,
    sourceId: string,
  ): Promise<OwnerAuthorizationDecision> {
    // Production revision retrieval requests this fresh decision for each associated source before submission.
    return this.authorizeSourceOwner(principal, sourceId);
  }

  async authorizeTemplateCreation(
    principal: AuthenticatedRequestPrincipal,
    projectId: string,
    revisionId: string,
  ): Promise<OwnerAuthorizationDecision> {
    let revision: ImmutableProjectRevisionEntity | null;
    try {
      revision =
        await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readOwnedRevision(
          principal.accountId,
          projectId,
          revisionId,
        );
    } catch (error: unknown) {
      if (error instanceof OwnedSourceUnavailableError) {
        return "deny";
      }
      throw error;
    }

    if (revision === null || revision.projectId !== projectId) {
      return "deny";
    }

    for (const sourceId of revision.sourceIds) {
      if ((await this.authorizeTemplateInput(principal, sourceId)) !== "permit") {
        return "deny";
      }
    }

    return "permit";
  }

  async authorizePackageDownload(
    principal: AuthenticatedRequestPrincipal,
    packageId: string,
  ): Promise<OwnerAuthorizationDecision> {
    try {
      const packageRecord =
        await this.portableProjectPackageLifecycleDataAccessManager.readCommittedPackage(
          principal.accountId,
          packageId,
        );

      return packageRecord.ownerAccountId === principal.accountId
        ? "permit"
        : "deny";
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        error.message === "Committed portable project package is unavailable"
      ) {
        return "deny";
      }

      throw error;
    }
  }

  private async authorizeProjectOwner(
    principal: AuthenticatedRequestPrincipal,
    projectId: string,
  ): Promise<OwnerAuthorizationDecision> {
    const identity =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readCurrentRevisionIdentity(
        principal.accountId,
        projectId,
      );

    if (identity === null) {
      return "deny";
    }

    return identity.project_id === projectId ? "permit" : "deny";
  }

  private async authorizeTemplateOwner(
    principal: AuthenticatedRequestPrincipal,
    templateId: string,
  ): Promise<OwnerAuthorizationDecision> {
    const template =
      await this.reusableTemplateLifecycleDataAccessManager.readOwnedTemplate(
        principal.accountId,
        templateId,
      );

    if (template === null || template.ownerAccountId !== principal.accountId) {
      return "deny";
    }

    return "permit";
  }

  private async authorizeTemplateRead(
    principal: AuthenticatedRequestPrincipal,
    templateId: string,
  ): Promise<OwnerAuthorizationDecision> {
    const template =
      await this.reusableTemplateLifecycleDataAccessManager.readOwnedTemplate(
        principal.accountId,
        templateId,
      );

    if (template === null || template.ownerAccountId !== principal.accountId) {
      return "deny";
    }

    for (const sourceId of template.sourceIds) {
      if ((await this.authorizeTemplateInput(principal, sourceId)) !== "permit") {
        return "deny";
      }
    }

    return "permit";
  }

  private async authorizeSourceOwner(
    principal: AuthenticatedRequestPrincipal,
    sourceId: string,
  ): Promise<OwnerAuthorizationDecision> {
    try {
      const source =
        await this.immutableSourceMediaStorageDataAccessManager.readReadyOwnedSource(
          principal.accountId,
          sourceId,
        );

      return source.ownerAccountId === principal.accountId ? "permit" : "deny";
    } catch (error: unknown) {
      if (error instanceof Error && error.message === "Source is unavailable") {
        return "deny";
      }

      throw error;
    }
  }

  private async authorizeProductionJobOwner(
    principal: AuthenticatedRequestPrincipal,
    jobId: string,
  ): Promise<OwnerAuthorizationDecision> {
    const job =
      await this.productionJobLifecycleDataAccessManager.findOwnedJob(
        principal.accountId,
        jobId,
      );

    if (job === null) {
      return "deny";
    }

    return job.ownerAccountId === principal.accountId ? "permit" : "deny";
  }
}

// 
