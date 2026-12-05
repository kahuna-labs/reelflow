import { readFileSync } from "node:fs";
import type { FastifyRequest } from "fastify";
import Fastify, { type FastifyInstance } from "fastify";

import { getRuntimeConfig } from "../config/runtimeConfig";
import { registerDemoResetRoute } from "./demo-reset-route";
import type { RuntimeConfig } from "../config/runtimeConfig";
import { AccountOwnedContentRetrievalController } from "./protected/account-owned-content-retrieval-controller";
import { PersonalAccountRegistrationController } from "./accounts/personal-account-registration-controller";
import { MediaAssetValidationController } from "./media/media-asset-validation-controller";
import { MediaLibraryController } from "./media/media-library-controller";
import { PortableProjectPackageController } from "./packages/portable-project-package-controller";
import { PersonalProjectLifecycleController } from "./projects/personal-project-lifecycle-controller";
import { ProjectRevisionSaveController } from "./projects/project-revision-save-controller";
import { ProductionLifecycleController } from "./production/production-lifecycle-controller";
import { ProductionReadinessHandler } from "./production/production-readiness-handler";
import { FastifyApiRegistrationHost } from "./fastify-api-registration-host";
import { FastifyHttpOutcomeMapper } from "./fastify-http-outcome-mapper";
import { FastifyRequestCorrelationHook } from "./fastify-request-correlation-hook";
import { AuthenticationProducer } from "../authentication/authentication-producer";
import { IdentityAndAuthenticationStateDataAccessManager } from "../data-access/identity-and-authentication-state-data-access-manager";
import { ImmutableSourceMediaStorageDataAccessManager } from "../data-access/immutable-source-media-storage-data-access-manager";
import { PortableProjectPackageLifecycleDataAccessManager } from "../data-access/portable-project-package-lifecycle-data-access-manager";
import { ProductionJobLifecycleDataAccessManager } from "../data-access/production-job-lifecycle-data-access-manager";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { ReusableTemplateLifecycleDataAccessManager } from "../data-access/reusable-template-lifecycle-data-access-manager";
import type { AuthenticatedRequestPrincipal, AccessControlContract, ProtectedOperation } from "../security/accessControl";
import { OwnerAuthorizationProducer } from "../security/owner-authorization-producer";
import { FastifyCorsPolicy } from "../security/fastify-cors-policy";
import { FastifyCsrfOriginGuard } from "../security/fastify-csrf-origin-guard";
import { DurableFileStorageAccessRegistry } from "../storage/durable-file-storage-access-registry";
import { DurableMediaStorage } from "../storage/durable-media-storage";
import {
  SQLiteDatastore,
  SQLitePortableProjectPackageMetadataRepository,
} from "../persistence/sqlite-datastore";
import { SqliteConnectivityProvider } from "../persistence/sqlite-connectivity-provider";
import { SqliteOwnedSourceMediaMetadataRepository } from "../persistence/sqlite-owned-source-media-repository";
import { SqliteProductionJobLifecycleRepositoryAdapter } from "../persistence/sqlite-production-job-lifecycle-repository";
import { SqlitePersonalTemplateRepository } from "../persistence/sqlite-personal-template-repository";
import { SqlitePersonalTemplateChoicePageRepository } from "../persistence/sqlite-personal-template-choice-page-repository";
import { SqlitePersistenceBoundary } from "../persistence/sqlite-persistence-boundary";
import { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";
import { ProtectedOperationExecutionController } from "../api/protected-operation-execution-controller";
import { TemplateLifecycleController } from "./templates/template-lifecycle-controller";

class AccessControlFailure extends Error {
  constructor(
    readonly statusCode: number,
    readonly transportBody: {
      code: string;
      message: string;
      correlationId: string;
    },
  ) {
    super(transportBody.message);
  }
}

/** Adapts the existing HTTP access contract to persisted session and owner participants. */
class RequestAccessControlAdapter implements AccessControlContract {
  constructor(
    private readonly authentication: AuthenticationProducer,
    private readonly ownerAuthorization: OwnerAuthorizationProducer,
  ) {}

  async resolvePrincipal(request: Request): Promise<AuthenticatedRequestPrincipal> {
    const cookie = request.headers.get("cookie");
    const fastifyRequest = {
      headers: cookie === null ? {} : { cookie },
    } as unknown as FastifyRequest;
    return this.authentication.resolveSession(fastifyRequest);
  }

  async authorizeOwnerOperation(
    principal: AuthenticatedRequestPrincipal,
    operation: ProtectedOperation,
    resourceId: string,
  ): Promise<"permit" | "deny"> {
    return this.ownerAuthorization.authorizeOwnerOperation(
      principal,
      operation,
      resourceId,
    );
  }

  async executeProtectedOperation<T>(
    request: Request,
    operation: ProtectedOperation,
    resourceId: string,
    handler: () => Promise<T>,
  ): Promise<T> {
    const principal = await this.resolvePrincipal(request);
    const decision = await this.authorizeOwnerOperation(
      principal,
      operation,
      resourceId,
    );
    if (decision !== "permit") {
      throw this.failure(404, "resource_unavailable", "Resource is unavailable", request);
    }
    return handler();
  }

  validateUnsafeOrigin(request: Request, configuredApplicationOrigin: string): void {
    if (request.headers.get("origin") !== configuredApplicationOrigin) {
      throw this.failure(
        403,
        "origin_not_allowed",
        "Request origin is not allowed",
        request,
      );
    }
  }

  private failure(
    statusCode: number,
    code: string,
    message: string,
    request: Request,
  ): AccessControlFailure {
    return new AccessControlFailure(statusCode, {
      code,
      message,
      correlationId: request.headers.get("x-request-id") ?? "",
    });
  }
}

async function initializeSchema(
  sqliteConnectivityProvider: SqliteConnectivityProvider,
  sqliteDatastore: SQLiteDatastore,
): Promise<void> {
  const connection = sqliteConnectivityProvider.getConnection();
  connection.pragma("foreign_keys = ON");
  const tables = connection
      .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all();

  if (tables.length === 0) {
    const schema = readFileSync(
      new URL("../persistence/sqlite_application_store.sql", import.meta.url),
      "utf8",
    );
    connection.exec(schema);
  } else {
    const actualTableNames = new Set(tables.map((table) => table.name));
    const requiredTableNames = [
      "accounts",
      "sessions",
      "media_sources",
      "project_revisions",
      "personal_projects",
      "project_revision_sources",
      "project_templates",
      "template_sources",
      "portable_project_packages",
      "production_jobs",
    ];
    if (requiredTableNames.some((tableName) => !actualTableNames.has(tableName))) {
      throw new Error("The configured SQLite application schema is incomplete.");
    }
  }

  connection.exec("CREATE TABLE IF NOT EXISTS production_artifact_deletions (storage_object_id TEXT PRIMARY KEY)");

  await sqliteDatastore.execute((database) => {
    database.pragma("foreign_keys = ON");
  });
}

/** Construct, register, and listen with the real persistence and request participants. */
export async function startApplicationServer(
  runtimeConfig: RuntimeConfig = getRuntimeConfig(),
): Promise<FastifyInstance> {
  const sqliteConnectivityProvider = new SqliteConnectivityProvider(runtimeConfig);
  sqliteConnectivityProvider.initialize();
  const sqliteDatastore = new SQLiteDatastore(runtimeConfig);
  await initializeSchema(sqliteConnectivityProvider, sqliteDatastore);

  const sqliteTransactionScope = new SqliteTransactionScope(sqliteConnectivityProvider);
  const durableMediaStorage = new DurableMediaStorage(runtimeConfig);
  const identityDataAccess = new IdentityAndAuthenticationStateDataAccessManager(
    sqliteDatastore,
    sqliteConnectivityProvider,
    sqliteTransactionScope,
  );
  const sourceDataAccess = new ImmutableSourceMediaStorageDataAccessManager(
    new SqliteOwnedSourceMediaMetadataRepository(
      sqliteConnectivityProvider,
      sqliteTransactionScope,
    ),
    sqliteTransactionScope,
    durableMediaStorage,
  );
  const projectDataAccess = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
    sqliteConnectivityProvider,
    sqliteTransactionScope,
    sourceDataAccess,
    durableMediaStorage,
  );
  await projectDataAccess.flushProductionArtifactDeletions();
  const templateChoicePage = new SqlitePersonalTemplateChoicePageRepository(
    sqliteConnectivityProvider,
  );
  const templateRepository = new SqlitePersonalTemplateRepository(
    sqliteConnectivityProvider,
    sqliteTransactionScope,
    templateChoicePage,
  );
  const templateDataAccess = new ReusableTemplateLifecycleDataAccessManager(
    templateRepository,
    sqliteTransactionScope,
    templateChoicePage,
  );
  const packageDataAccess = new PortableProjectPackageLifecycleDataAccessManager(
    new SQLitePortableProjectPackageMetadataRepository(
      sqliteConnectivityProvider,
    ),
    sqliteTransactionScope,
    durableMediaStorage,
  );
  const productionDataAccess = new ProductionJobLifecycleDataAccessManager(
    new SqliteProductionJobLifecycleRepositoryAdapter(
      sqliteConnectivityProvider,
      sqliteTransactionScope,
    ),
    sqliteTransactionScope,
  );

  const authentication = new AuthenticationProducer(identityDataAccess, runtimeConfig.application.session_cookie);
  const ownerAuthorization = new OwnerAuthorizationProducer(
    projectDataAccess,
    templateDataAccess,
    sourceDataAccess,
    packageDataAccess,
    productionDataAccess,
  );
  const protectedOperations = new ProtectedOperationExecutionController(
    authentication,
    ownerAuthorization,
  );
  const accessControl = new RequestAccessControlAdapter(
    authentication,
    ownerAuthorization,
  );
  const requestCorrelationHook = new FastifyRequestCorrelationHook();
  const httpOutcomeMapper = new FastifyHttpOutcomeMapper();
  const accountOwnedContent = new AccountOwnedContentRetrievalController(
    ownerAuthorization,
    projectDataAccess,
    templateDataAccess,
    sourceDataAccess,
    productionDataAccess,
    durableMediaStorage,
    runtimeConfig,
  );
  const mediaAssetValidationController = new MediaAssetValidationController(
    protectedOperations,
    authentication,
    sourceDataAccess,
    durableMediaStorage,
    runtimeConfig,
  );
  const portablePackageController = new PortableProjectPackageController(
    authentication,
    protectedOperations,
    requestCorrelationHook,
    projectDataAccess,
    mediaAssetValidationController,
    sourceDataAccess,
    accountOwnedContent,
    packageDataAccess,
    durableMediaStorage,
  );
  const mediaLibraryController = new MediaLibraryController(sourceDataAccess);

  const sqlitePersistenceBoundary = new SqlitePersistenceBoundary();
  sqlitePersistenceBoundary.register_sqlite_participants(
    sqliteDatastore,
    sqliteConnectivityProvider,
    sqliteTransactionScope,
    identityDataAccess,
    projectDataAccess,
    templateDataAccess,
    sourceDataAccess,
    packageDataAccess,
    productionDataAccess,
  );
  const fileStorageRegistry = new DurableFileStorageAccessRegistry();
  fileStorageRegistry.register_file_storage_participants(
    durableMediaStorage,
    sourceDataAccess,
    packageDataAccess,
    mediaAssetValidationController,
    mediaLibraryController,
    accountOwnedContent,
    portablePackageController,
  );

  const templateLifecycleController = new TemplateLifecycleController(
    authentication,
    protectedOperations,
    projectDataAccess,
    templateDataAccess,
  );
  const host = new FastifyApiRegistrationHost(
    authentication,
    new PersonalAccountRegistrationController(identityDataAccess, authentication),
    new PersonalProjectLifecycleController(projectDataAccess, templateDataAccess),
    new ProjectRevisionSaveController(projectDataAccess),
    templateLifecycleController,
    portablePackageController,
    mediaAssetValidationController,
    mediaLibraryController,
    new ProductionReadinessHandler(),
    new ProductionLifecycleController(
      protectedOperations,
      productionDataAccess,
      accountOwnedContent,
    ),
    accountOwnedContent,
    protectedOperations,
    requestCorrelationHook,
    httpOutcomeMapper,
    runtimeConfig,
    new FastifyCorsPolicy(runtimeConfig),
    new FastifyCsrfOriginGuard(accessControl, runtimeConfig),
  );

  const server = Fastify();
  server.addHook("onClose", async () => {
    const database = sqliteDatastore;
    await database.execute((connection) => {
      if (connection.open) connection.close();
    });
    const connection = sqliteConnectivityProvider.getConnection();
    if (connection.open) connection.close();
  });

  try {
    await host.register_backend_routes(server);
    registerDemoResetRoute(server, runtimeConfig);
    await server.listen({
      host: runtimeConfig.application.listen_host,
      port: runtimeConfig.application.listen_port,
    });
    return server;
  } catch (error: unknown) {
    await server.close().catch(() => undefined);
    throw error;
  }
}
