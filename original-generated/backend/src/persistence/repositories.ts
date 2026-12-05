import type { OwnedSourceMediaEntity } from "../domain/media";
import type {
  ImmutableProjectRevisionEntity,
  PersonalProjectEntity,
  PersonalReusableProjectTemplateEntity,
  PortableProjectPackageEntity,
} from "../domain/projects";
import type {
  DurableProductionJobLifecycleEntity,
  ProductionFailureDiagnostic,
} from "../domain/production";

export interface SqliteAccountAndSessionRepository {
  insertAccount(input: {
    accountId: string;
    email: string;
    emailKey: string;
    passwordVerifier: string;
  }): Promise<void>;

  findAccountByEmailKey(
    emailKey: string,
  ): Promise<{
    accountId: string;
    email: string;
    passwordVerifier: string;
  } | null>;

  findAccountById(
    accountId: string,
  ): Promise<{ accountId: string; email: string } | null>;

  insertSession(input: {
    sessionTokenHash: string;
    accountId: string;
  }): Promise<void>;

  findSessionByTokenHash(
    sessionTokenHash: string,
  ): Promise<{ accountId: string } | null>;

  deleteSessionByTokenHash(sessionTokenHash: string): Promise<boolean>;
}

export interface SqlitePersonalProjectRevisionRepository {
  listOwnedProjectsWithCurrentRevision(
    ownerAccountId: string,
  ): Promise<
    Array<{
      project: PersonalProjectEntity;
      revision: ImmutableProjectRevisionEntity;
    }>
  >;

  findOwnedCurrentRevision(
    ownerAccountId: string,
    projectId: string,
  ): Promise<{
    project: PersonalProjectEntity;
    revision: ImmutableProjectRevisionEntity;
  } | null>;

  findOwnedRevision(
    ownerAccountId: string,
    projectId: string,
    revisionId: string,
  ): Promise<ImmutableProjectRevisionEntity | null>;

  insertProjectWithInitialRevision(
    project: PersonalProjectEntity,
    revision: ImmutableProjectRevisionEntity,
  ): Promise<void>;

  appendRevisionAndUpdateProject(input: {
    ownerAccountId: string;
    projectId: string;
    expectedRevisionId: string;
    revision: ImmutableProjectRevisionEntity;
    modifiedAtUtc: string;
  }): Promise<void>;

  renameOwnedProject(
    ownerAccountId: string,
    projectId: string,
    name: string,
  ): Promise<PersonalProjectEntity | null>;

  deleteOwnedProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<boolean>;
}

export interface SqliteOwnedSourceMediaRepository {
  listReadySourcesByOwner(
    ownerAccountId: string,
  ): Promise<OwnedSourceMediaEntity[]>;

  findReadySourceByOwner(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<OwnedSourceMediaEntity | null>;

  /**
   * Inserts into the caller's active SQLite transaction using the connection
   * registered with the shared SqliteTransactionScope.
   */
  insertReadySourceWithinQuota(
    source: OwnedSourceMediaEntity,
  ): Promise<void>;

  /**
   * Reads the owner-scoped source and its references in the caller's active
   * SQLite transaction, using the connection registered with the shared
   * SqliteTransactionScope. References include saved revisions, templates,
   * and queued/processing productions through captured revision source rows.
   */
  findOwnedSourceForDeletion(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<{
    source: OwnedSourceMediaEntity;
    hasRetainingReferences: boolean;
  } | null>;

  /**
   * Rechecks the same references using the caller's active transaction
   * connection and distinguishes absence, retained references, and deletion.
   */
  deleteSourceMetadataIfUnreferenced(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<"deleted" | "not_found" | "referenced">;
}

export interface SqlitePersonalTemplateRepository {
  listOwnedTemplateChoices(
    ownerAccountId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    choices: Array<{ templateId: string; name: string }>;
    totalPages: number;
  }>;

  findOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<PersonalReusableProjectTemplateEntity | null>;

  insertTemplate(
    template: PersonalReusableProjectTemplateEntity,
  ): Promise<void>;

  updateOwnedTemplateName(
    ownerAccountId: string,
    templateId: string,
    name: string,
  ): Promise<boolean>;

  deleteOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<boolean>;
}

export interface SqlitePersonalTemplateChoicePageReader {
  listOwnedTemplateChoices(
    ownerAccountId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    choices: Array<{ templateId: string; name: string }>;
    totalPages: number;
  }>;
}

export interface SqlitePortableProjectPackageMetadataRepository {
  insertPackageRecord(
    packageRecord: PortableProjectPackageEntity,
  ): Promise<void>;

  findOwnedPackage(
    ownerAccountId: string,
    packageId: string,
  ): Promise<PortableProjectPackageEntity | null>;
}

export interface SqliteProductionJobLifecycleRepository {
  listOwnedJobsForProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<DurableProductionJobLifecycleEntity[]>;

  findOwnedJob(
    ownerAccountId: string,
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null>;

  findJobById(
    jobId: string,
  ): Promise<DurableProductionJobLifecycleEntity | null>;

  hasPendingSourceReference(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<boolean>;

  findByOwnerAndIdempotencyKey(
    ownerAccountId: string,
    key: string,
  ): Promise<DurableProductionJobLifecycleEntity | null>;

  insertQueuedJobWithinAccountLimit(
    job: DurableProductionJobLifecycleEntity,
  ): Promise<"inserted" | "idempotency_key_exists" | "account_limit_reached">;

  listRecoverableJobs(): Promise<DurableProductionJobLifecycleEntity[]>;

  claimNextEligibleJob(
    installationProcessingLimit: 3,
  ): Promise<DurableProductionJobLifecycleEntity | null>;

  markAttemptProcessing(
    jobId: string,
    attempt: number,
  ): Promise<boolean>;

  updateAttemptProgress(
    jobId: string,
    attempt: number,
    progress: number | null,
  ): Promise<boolean>;

  markRetryEligible(
    jobId: string,
    attempt: number,
  ): Promise<boolean>;

  cancelIfQueuedOrProcessing(
    ownerAccountId: string,
    jobId: string,
  ): Promise<boolean>;

  commitTerminalOutcome(input: {
    jobId: string;
    attempt: number;
    state: "succeeded" | "failed" | "canceled";
    artifactId?: string;
    diagnostic?: ProductionFailureDiagnostic;
  }): Promise<DurableProductionJobLifecycleEntity | null>;
}

export type SqliteServerProductionJobLifecycleRepository = Pick<
  SqliteProductionJobLifecycleRepository,
  | "listOwnedJobsForProject"
  | "findOwnedJob"
  | "findJobById"
  | "hasPendingSourceReference"
  | "findByOwnerAndIdempotencyKey"
  | "insertQueuedJobWithinAccountLimit"
  | "cancelIfQueuedOrProcessing"
  | "commitTerminalOutcome"
>;
