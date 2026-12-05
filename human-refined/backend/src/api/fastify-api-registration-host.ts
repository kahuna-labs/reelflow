import multipart from "@fastify/multipart";
import { productionDownloadFilename } from "../../../shared/download-filename";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { AuthenticationProducer } from "../authentication/authentication-producer";
import type { RuntimeConfig } from "../config/runtimeConfig";
import type {
  HttpErrorTransportBody,
} from "../contracts/transport/common";
import type {
  AccountRegistrationTransportRequest,
  AccountSignInTransportRequest,
} from "../contracts/transport/accounts";
import type {
  PortableProjectExportTransportRequest,
} from "../contracts/transport/packages";
import type {
  BlankProjectCreationTransportRequest,
  ProjectDeletionTransportResponse,
  ProjectDuplicationTransportRequest,
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
  PersonalProjectCollectionTransportResponse,
  ProjectOpenTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
  ProjectRevisionIdentityTransportResponse,
  ProjectRevisionSaveTransportRequest,
} from "../contracts/transport/projects";
import type {
  SourceMediaPropertiesTransportResponse,
  SourceRepresentationType,
  SourceWaveformTransportResponse,
} from "../contracts/transport/media";
import type {
  TemplateChoicePageTransportResponse,
  TemplateCreationTransportRequest,
  TemplateDetailTransportResponse,
  TemplateRenameTransportRequest,
} from "../contracts/transport/templates";
import type {
  ProductionHistoryTransportResponse,
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "../contracts/transport/production";
import type {
  AuthenticatedRequestPrincipal,
  ProtectedOperation,
} from "../security/accessControl";
import { PersonalProjectLifecycleController } from "./projects/personal-project-lifecycle-controller";
import { ProjectRevisionSaveController } from "./projects/project-revision-save-controller";
import { PersonalAccountRegistrationController } from "./accounts/personal-account-registration-controller";
import { TemplateLifecycleController } from "./templates/template-lifecycle-controller";
import { PortableProjectPackageController } from "./packages/portable-project-package-controller";
import { MediaAssetValidationController } from "./media/media-asset-validation-controller";
import { MediaLibraryController } from "./media/media-library-controller";
import { ProductionReadinessHandler } from "./production/production-readiness-handler";
import type { ProductionLifecycleController } from "./production/production-lifecycle-controller";
import { AccountOwnedContentRetrievalController } from "./protected/account-owned-content-retrieval-controller";
import { ProtectedOperationExecutionController } from "./protected-operation-execution-controller";
import type { FastifyCorsPolicy } from "../security/fastify-cors-policy";
import type { FastifyCsrfOriginGuard } from "../security/fastify-csrf-origin-guard";
import { FastifyRequestCorrelationHook } from "./fastify-request-correlation-hook";
import { FastifyHttpOutcomeMapper } from "./fastify-http-outcome-mapper";

type RouteMethod = "GET" | "POST" | "PATCH" | "DELETE";

interface RequiredRoute {
  method: RouteMethod;
  url: string;
}

type RevisionSaveRequest = FastifyRequest<{
  Params: { project_id: string };
  Body: ProjectRevisionSaveTransportRequest;
}>;

type RevisionIdentityRequest = FastifyRequest<{
  Params: { project_id: string };
}>;

type TemplateChoicesRequest = FastifyRequest<{
  Querystring: { page?: string; page_size?: string };
}>;

type TemplateDetailRequest = FastifyRequest<{
  Params: { template_id: string };
}>;

type ProjectRenameRequest = FastifyRequest<{
  Params: { project_id: string };
  Body: ProjectRenameTransportRequest;
}>;

type ProjectDeleteRequest = FastifyRequest<{
  Params: { project_id: string };
}>;

type ProjectDuplicateRequest = FastifyRequest<{
  Params: { project_id: string };
  Body: ProjectDuplicationTransportRequest;
}>;

type ProjectFromTemplateRequest = FastifyRequest<{
  Body: ProjectFromTemplateTransportRequest;
}>;

type PackageDownloadRequest = FastifyRequest<{
  Params: { package_id: string };
}>;

const requiredRoutes: readonly RequiredRoute[] = [
  { method: "GET", url: "/api/projects" },
  { method: "GET", url: "/api/projects/:project_id" },
  { method: "POST", url: "/api/accounts" },
  { method: "POST", url: "/api/sessions" },
  { method: "POST", url: "/api/session/logout" },
  { method: "POST", url: "/api/projects" },
  { method: "POST", url: "/api/projects/from-template" },
  { method: "POST", url: "/api/projects/:project_id/duplicate" },
  { method: "PATCH", url: "/api/projects/:project_id" },
  { method: "DELETE", url: "/api/projects/:project_id" },
  { method: "POST", url: "/api/projects/:project_id/revisions" },
  { method: "POST", url: "/api/projects/:project_id/packages" },
  { method: "GET", url: "/api/projects/:project_id/revision-identity" },
  { method: "GET", url: "/api/session/identity" },
  { method: "GET", url: "/api/templates" },
  { method: "GET", url: "/api/templates/:template_id" },
  { method: "POST", url: "/api/templates" },
  { method: "PATCH", url: "/api/templates/:template_id" },
  { method: "DELETE", url: "/api/templates/:template_id" },
  { method: "GET", url: "/api/media/sources" },
  { method: "POST", url: "/api/media/sources" },
  { method: "DELETE", url: "/api/media/sources/:source_id" },
  { method: "GET", url: "/api/media/sources/:source_id/preview" },
  { method: "GET", url: "/api/media/sources/:source_id/properties" },
  {
    method: "GET",
    url: "/api/media/sources/:source_id/representations/:representation_type",
  },
  { method: "GET", url: "/api/media/sources/:source_id/audio-preview" },
  { method: "GET", url: "/api/media/sources/:source_id/waveform" },
  { method: "POST", url: "/api/project-packages/import" },
  { method: "GET", url: "/api/project-packages/:package_id" },
  { method: "GET", url: "/api/production/readiness" },
  { method: "POST", url: "/api/production-jobs" },
  { method: "POST", url: "/api/production-jobs/:job_id/cancel" },
  { method: "GET", url: "/api/projects/:project_id/production-jobs" },
  { method: "GET", url: "/api/production-jobs/:job_id" },
  { method: "GET", url: "/api/production-jobs/:job_id/artifact" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readProtectedOperationFailure(
  error: unknown,
  requestId: string,
): { statusCode: number; body: HttpErrorTransportBody } | undefined {
  if (
    error instanceof Error &&
    isRecord(error) &&
    error.statusCode === 401 &&
    error.code === "unauthenticated"
  ) {
    return {
      statusCode: 401,
      body: {
        code: "unauthenticated",
        message: "Authentication required",
        correlationId: requestId,
      },
    };
  }

  if (
    !isRecord(error) ||
    typeof error.statusCode !== "number" ||
    !Number.isInteger(error.statusCode) ||
    !isRecord(error.transportBody) ||
    typeof error.transportBody.code !== "string" ||
    typeof error.transportBody.message !== "string"
  ) {
    return undefined;
  }

  return {
    statusCode: error.statusCode,
    body: {
      code: error.transportBody.code,
      message: error.transportBody.message,
      correlationId: requestId,
    },
  };
}

export class FastifyApiRegistrationHost {
  private registrationComplete = false;

  constructor(
    private readonly authenticationProducer: AuthenticationProducer,
    private readonly personalAccountRegistrationController: PersonalAccountRegistrationController,
    private readonly personalProjectLifecycleController: PersonalProjectLifecycleController,
    private readonly projectRevisionSaveController: ProjectRevisionSaveController,
    private readonly templateLifecycleController: TemplateLifecycleController,
    private readonly portableProjectPackageController: PortableProjectPackageController,
    private readonly mediaAssetValidationController: MediaAssetValidationController,
    private readonly mediaLibraryController: MediaLibraryController,
    private readonly productionReadinessHandler: ProductionReadinessHandler,
    private readonly productionLifecycleController: ProductionLifecycleController,
    private readonly accountOwnedContentRetrievalController: AccountOwnedContentRetrievalController,
    private readonly protectedOperationExecutionController: ProtectedOperationExecutionController,
    private readonly requestCorrelationHook: FastifyRequestCorrelationHook,
    private readonly httpOutcomeMapper: FastifyHttpOutcomeMapper,
    private readonly runtimeConfig: RuntimeConfig,
    private readonly corsPolicy: FastifyCorsPolicy,
    private readonly csrfOriginGuard: FastifyCsrfOriginGuard,
  ) {}

  async register_backend_routes(server: FastifyInstance): Promise<void> {
    if (this.registrationComplete) {
      throw new Error("The API route set has already been registered");
    }

    if (server.server.listening) {
      throw new Error("API routes cannot be registered after the server starts");
    }

    const routeKeys = new Set<string>();

    for (const route of requiredRoutes) {
      if (!route.url.startsWith("/api/")) {
        throw new Error(`Invalid API route registration: ${route.url}`);
      }

      const key = `${route.method} ${route.url}`;

      if (routeKeys.has(key) || server.hasRoute({ method: route.method, url: route.url })) {
        throw new Error(`Duplicate API route registration: ${key}`);
      }

      routeKeys.add(key);
    }

    const corsMethods = new Set<string>(
      requiredRoutes.map((route) => route.method),
    );
    if (corsMethods.has("GET")) {
      corsMethods.add("HEAD");
    }
    await this.corsPolicy.register(server, [...corsMethods]);

    if (
      !server.hasRequestDecorator("file") &&
      !server.hasPlugin("@fastify/multipart")
    ) {
      await server.register(multipart);
    }

    await server.register(async (api) => {
      api.setErrorHandler((error, request, reply) => {
        const failure = readProtectedOperationFailure(error, request.id);

        if (failure === undefined) {
          reply.send(error);
          return;
        }

        reply.code(failure.statusCode).send(failure.body);
      });

      api.addHook("onRequest", async (request, reply) => {
        this.requestCorrelationHook.attachRequestCorrelation(request, reply);
      });

      api.addHook("onResponse", async (_request, reply) => {
        this.httpOutcomeMapper.mapStatus(reply.statusCode);
      });

      api.get("/api/projects", (request, reply) =>
        this.dispatchProjectCollectionRead(request, reply),
      );

      api.get<{ Params: { project_id: string } }>(
        "/api/projects/:project_id",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_project",
            request.params.project_id,
            async (principal) => {
              const project: ProjectOpenTransportResponse =
                await this.accountOwnedContentRetrievalController.readProject(
                  principal.accountId,
                  request.params.project_id,
                );
              reply.send(project);
            },
          ),
      );

      api.post<{ Body: AccountRegistrationTransportRequest }>(
        "/api/accounts",
        (request, reply) =>
          this.personalAccountRegistrationController.registerAccount(
            request,
            reply,
          ),
      );

      api.post<{ Body: AccountSignInTransportRequest }>(
        "/api/sessions",
        (request, reply) => this.authenticationProducer.signIn(request, reply),
      );

      api.post("/api/session/logout", (request, reply) =>
        this.authenticationProducer.logout(request, reply),
      );

      api.post<{ Body: BlankProjectCreationTransportRequest }>(
        "/api/projects",
        (request, reply) => this.dispatchBlankProjectCreation(request, reply),
      );

      // The explicitly identified template-based creation path uses the saved template through its lifecycle owner.
      api.post<{ Body: ProjectFromTemplateTransportRequest }>(
        "/api/projects/from-template",
        (request, reply) => this.dispatchProjectFromTemplate(request, reply),
      );

      // Duplication reads and persists only the owner's saved revision after fresh authorization.
      api.post<{
        Params: { project_id: string };
        Body: ProjectDuplicationTransportRequest;
      }>(
        "/api/projects/:project_id/duplicate",
        (request, reply) => this.dispatchProjectDuplication(request, reply),
      );

      api.patch<{ Params: { project_id: string }; Body: ProjectRenameTransportRequest }>(
        "/api/projects/:project_id",
        (request, reply) => this.dispatchProjectRename(request, reply),
      );

      api.delete<{ Params: { project_id: string } }>(
        "/api/projects/:project_id",
        (request, reply) => this.dispatchProjectDeletion(request, reply),
      );

      // Save dispatch uses the concrete protected-controller signature and preserves the project path identity.
      api.post<{
        Params: { project_id: string };
        Body: ProjectRevisionSaveTransportRequest;
      }>(
        "/api/projects/:project_id/revisions",
        (request, reply) => this.dispatchRevisionSave(request, reply),
      );

      // Revision identity is read from the owner-scoped retrieval boundary, not inferred from a principal.
      api.get<{ Params: { project_id: string } }>(
        "/api/projects/:project_id/revision-identity",
        (request, reply) => this.dispatchRevisionIdentityRead(request, reply),
      );

      api.get("/api/session/identity", (request, reply) =>
        this.dispatchAccountIdentityRead(request, reply),
      );

      // Template choices are authenticated and owner-authorized before retrieval.
      api.get<{ Querystring: { page?: string; page_size?: string } }>(
        "/api/templates",
        (request, reply) => this.dispatchTemplateChoices(request, reply),
      );

      // Selected-template detail remains a separate fresh protected read.
      api.get<{ Params: { template_id: string } }>(
        "/api/templates/:template_id",
        (request, reply) => this.dispatchTemplateDetail(request, reply),
      );

      // Template creation, rename, and removal controllers own their existing authentication and protected-operation execution.
      api.post<{ Body: TemplateCreationTransportRequest }>(
        "/api/templates",
        (request, reply) =>
        this.dispatchController(request, reply, () =>
          this.templateLifecycleController.createTemplate(request, reply),
        ),
      );

      // Dispatch directly to the controller, whose concrete implementation performs the protected rename.
      api.patch<{
        Params: { template_id: string };
        Body: TemplateRenameTransportRequest;
      }>(
        "/api/templates/:template_id",
        (request, reply) =>
          this.dispatchController(request, reply, async () => {
            this.csrfOriginGuard.validateUnsafeRequestOrigin(
              request,
              this.runtimeConfig.application.origin,
            );

            await this.templateLifecycleController.renameTemplate(request, reply);
          }),
      );

      // Removal dispatches directly to the existing protected lifecycle owner.
      api.delete<{ Params: { template_id: string } }>(
        "/api/templates/:template_id",
        (request, reply) =>
          this.dispatchController(request, reply, () =>
            this.templateLifecycleController.removeTemplate(request, reply),
          ),
      );

      // The collection read is authenticated and owner-authorized before retrieval.
      api.get("/api/media/sources", (request, reply) =>
        this.dispatchSourceCollectionRead(request, reply),
      );

      // The media controller owns authentication, upload authorization, validation, and durable acceptance.
      api.post("/api/media/sources", (request, reply) =>
        this.dispatchController(request, reply, () =>
          this.mediaAssetValidationController.uploadSource(request, reply),
        ),
      );

      // Opening the browser confirmation prompt is client-side; this route handles only the confirmed deletion request.
      // Deletion receives the request-scoped principal only after the owner permit is granted.
      api.delete<{ Params: { source_id: string } }>(
        "/api/media/sources/:source_id",
        (request, reply) =>
          this.dispatchController(request, reply, async () => {
            this.protectedOperationExecutionController.validateUnsafeRequestOrigin(
              request,
              this.runtimeConfig.application.origin,
            );

            await this.dispatchProtectedOperation(
              request,
              reply,
              "delete_source_media",
              request.params.source_id,
              async () => this.mediaLibraryController.deleteSource(request, reply),
            );
          }),
      );

      // Preview content is derived only after the request passes the source-read gate.
      api.get<{
        Params: { source_id: string };
        Querystring: { playback?: string };
      }>(
        "/api/media/sources/:source_id/preview",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_private_source",
            request.params.source_id,
            async (principal) => {
              const result =
                await this.accountOwnedContentRetrievalController.readSourcePreview(
                  principal.accountId,
                  request.params.source_id,
                  request.query.playback === "1",
                );
              reply.type(result.contentType).send(result.body);
            },
          ),
      );

      // Properties are read through the owner-scoped retrieval component and include its verified digest.
      api.get<{ Params: { source_id: string } }>(
        "/api/media/sources/:source_id/properties",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_private_source",
            request.params.source_id,
            async (principal) => {
              const result: SourceMediaPropertiesTransportResponse =
                await this.accountOwnedContentRetrievalController.readSourceProperties(
                  principal.accountId,
                  request.params.source_id,
                );
              reply.send(result);
            },
          ),
      );

      // Representation types are validated before the source-read gate or retrieval.
      api.get<{
        Params: {
          source_id: string;
          representation_type: SourceRepresentationType;
        };
      }>(
        "/api/media/sources/:source_id/representations/:representation_type",
        (request, reply) => {
          const representationType: unknown =
            request.params.representation_type;

          if (
            representationType !== "thumbnail" &&
            representationType !== "waveform"
          ) {
            return this.sendBoundaryError(
              request,
              reply,
              400,
              "invalid_representation",
              "The requested source representation is invalid.",
            );
          }

          return this.dispatchProtectedOperation(
            request,
            reply,
            "read_private_source",
            request.params.source_id,
            async (principal) => {
              const result =
                await this.accountOwnedContentRetrievalController.readSourceRepresentation(
                  principal.accountId,
                  request.params.source_id,
                  representationType,
                );
              reply.type(result.contentType).send(result.body);
            },
          );
        },
      );

      // The audio-preview route returns only the owner-authorized source stream.
      api.get<{ Params: { source_id: string } }>(
        "/api/media/sources/:source_id/audio-preview",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_private_source",
            request.params.source_id,
            async (principal) => {
              const result =
                await this.accountOwnedContentRetrievalController.readPrivateAudioSource(
                  principal.accountId,
                  request.params.source_id,
                );
              reply.type(result.contentType).send(result.body);
            },
          ),
      );

      // Waveform JSON is returned only after the protected source-read succeeds.
      api.get<{ Params: { source_id: string } }>(
        "/api/media/sources/:source_id/waveform",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_private_source",
            request.params.source_id,
            async (principal) => {
              const result: SourceWaveformTransportResponse =
                await this.accountOwnedContentRetrievalController.readSourceWaveform(
                  principal.accountId,
                  request.params.source_id,
                );
              reply.send(result);
            },
          ),
      );

      // The package controller validates and commits complete imports before confirming acceptance.
      api.post("/api/project-packages/import", (request, reply) =>
        this.dispatchController(request, reply, () =>
          this.portableProjectPackageController.readPackageStream(
            request,
            reply,
          ),
        ),
      );

      // The package controller independently authorizes the requested saved revision and its source inputs.
      api.post<{
        Params: { project_id: string };
        Body: PortableProjectExportTransportRequest;
      }>(
        "/api/projects/:project_id/packages",
        (request, reply) =>
          this.dispatchController(request, reply, () =>
            this.portableProjectPackageController.exportProject(
              request,
              reply,
            ),
          ),
      );

      // The package controller performs fresh protected access before streaming the completed package.
      api.get<{ Params: { package_id: string } }>(
        "/api/project-packages/:package_id",
        (request, reply) =>
          this.dispatchController(request, reply, () =>
            this.portableProjectPackageController.downloadPackage(
              request as PackageDownloadRequest,
              reply,
            ),
          ),
      );

      api.get("/api/production/readiness", (request, reply) =>
        this.productionReadinessHandler.readiness(request, reply),
      );

      api.post<{
        Body: ProductionJobSubmissionTransportRequest;
        Headers: { "idempotency-key"?: string };
      }>("/api/production-jobs", (request, reply) =>
        this.dispatchController(request, reply, () =>
          this.productionLifecycleController.submitProduction(request, reply),
        ),
      );

      api.post<{ Params: { job_id: string } }>(
        "/api/production-jobs/:job_id/cancel",
        (request, reply) =>
          this.dispatchController(request, reply, async () => {
            this.csrfOriginGuard.validateUnsafeRequestOrigin(
              request,
              this.runtimeConfig.application.origin,
            );

            await this.productionLifecycleController.cancelProduction(
              request,
              reply,
            );
          }),
      );

      api.get<{ Params: { job_id: string } }>(
        "/api/production-jobs/:job_id",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_production_status",
            request.params.job_id,
            async (principal) => {
              const result: ProductionJobTransportProjection =
                await this.accountOwnedContentRetrievalController.getProductionJobStatus(
                  principal.accountId,
                  request.params.job_id,
                );
              reply.send(result);
            },
          ),
      );

      api.get<{ Params: { project_id: string } }>(
        "/api/projects/:project_id/production-jobs",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_production_history",
            request.params.project_id,
            async (principal) => {
              const history: ProductionHistoryTransportResponse =
                await this.accountOwnedContentRetrievalController.readProductionHistory(
                  principal.accountId,
                  request.params.project_id,
                );
              reply.send(history);
            },
          ),
      );

      api.get<{ Params: { job_id: string } }>(
        "/api/production-jobs/:job_id/artifact",
        (request, reply) =>
          this.dispatchProtectedOperation(
            request,
            reply,
            "read_production_artifact",
            request.params.job_id,
            async (principal) => {
              let artifact: Awaited<
                ReturnType<
                  AccountOwnedContentRetrievalController["readProductionArtifact"]
                >
              >;

              try {
                artifact =
                  await this.accountOwnedContentRetrievalController.readProductionArtifact(
                    principal.accountId,
                    request.params.job_id,
                  );
              } catch {
                this.sendBoundaryError(
                  request,
                  reply,
                  503,
                  "production_artifact_unavailable",
                  "The requested production artifact is unavailable.",
                );
                return;
              }

              if (artifact === null) {
                this.sendBoundaryError(
                  request,
                  reply,
                  404,
                  "production_artifact_unavailable",
                  "The requested production artifact is unavailable.",
                );
                return;
              }

              const encodedFilename = encodeURIComponent(productionDownloadFilename(artifact.filename)).replace(
                /['()*]/g,
                (character) =>
                  `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
              );

              reply
                .type(artifact.contentType)
                .header(
                  "Content-Disposition",
                  `attachment; filename*=UTF-8''${encodedFilename}`,
                )
                .send(artifact.body);
            },
          ),
      );

      for (const route of requiredRoutes) {
        if (!api.hasRoute({ method: route.method, url: route.url })) {
          throw new Error(
            `Required API route was not registered: ${route.method} ${route.url}`,
          );
        }
      }
    });

    this.registrationComplete = true;
  }

  async dispatchRevisionSave(
    request: RevisionSaveRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // The path project ID is the protected resource; the save controller independently validates the submitted snapshot and commits it.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "save_project",
      request.params.project_id,
      async (principal) =>
        this.projectRevisionSaveController.saveRevision(
          request,
          reply,
          principal,
        ),
    );
  }

  async dispatchRevisionIdentityRead(
    request: RevisionIdentityRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // The read is protected independently and returns only the existing current revision identity.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "read_revision_identity",
      request.params.project_id,
      async (principal) => {
        const result: ProjectRevisionIdentityTransportResponse =
          await this.accountOwnedContentRetrievalController.readRevisionIdentity(
            principal.accountId,
            request.params.project_id,
          );
        reply.send(result);
      },
    );
  }

  private async dispatchAccountIdentityRead(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    reply.send(await this.authenticationProducer.readIdentity(request));
  }

  private async dispatchProjectCollectionRead(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    await this.dispatchProtectedOperation(
      request,
      reply,
      "read_project_collection",
      await this.resolveAccountId(request),
      async (principal) => {
        const collection: PersonalProjectCollectionTransportResponse =
          await this.accountOwnedContentRetrievalController.readProjectCollection(
            principal.accountId,
          );
        reply.send(collection);
      },
    );
  }

  private async dispatchBlankProjectCreation(
    request: FastifyRequest<{ Body: BlankProjectCreationTransportRequest }>,
    reply: FastifyReply,
  ): Promise<void> {
    // Project creation uses the authenticated account identity; the lifecycle controller persists the initial project revision.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "create_project",
      await this.resolveAccountId(request),
      async (principal) => {
        const result: ProjectLifecycleTransportResponse =
          await this.personalProjectLifecycleController.createBlankProject(
            principal.accountId,
            request.body,
          );
        reply.code(201).send(result);
      },
    );
  }

  private async dispatchProjectFromTemplate(
    request: ProjectFromTemplateRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // The request supplies only the name and selected saved-template identity.
    const templateId =
      isRecord(request.body) && typeof request.body.template_id === "string"
        ? request.body.template_id
        : "";
    await this.dispatchProtectedOperation(
      request,
      reply,
      "create_project_from_template",
      templateId,
      async (principal) => {
        const result: ProjectLifecycleTransportResponse =
          await this.personalProjectLifecycleController.createProjectFromTemplate(
            principal.accountId,
            request.body,
            request.id,
          );
        reply.code(201).send(result);
      },
    );
  }

  private async dispatchProjectDuplication(
    request: ProjectDuplicateRequest,
    reply: FastifyReply,
  ): Promise<void> {
    await this.dispatchController(request, reply, async () => {
      this.protectedOperationExecutionController.validateUnsafeRequestOrigin(
        request,
        this.runtimeConfig.application.origin,
      );

      await this.dispatchProtectedOperation(
        request,
        reply,
        "duplicate_project",
        request.params.project_id,
        async (principal) => {
          const result: ProjectLifecycleTransportResponse =
            await this.personalProjectLifecycleController.duplicateProject(
              principal.accountId,
              request.params.project_id,
              request.body,
            );
          reply.code(201).send(result);
        },
      );
    });
  }

  private async dispatchProjectRename(
    request: ProjectRenameRequest,
    reply: FastifyReply,
  ): Promise<void> {
    await this.dispatchProtectedOperation(
      request,
      reply,
      "rename_project",
      request.params.project_id,
      async (principal) => {
        const result: ProjectRenameTransportResponse =
          await this.personalProjectLifecycleController.renameProject(
            principal.accountId,
            request.params.project_id,
            request.body,
            request.id,
          );
        reply.send(result);
      },
    );
  }

  private async dispatchProjectDeletion(
    request: ProjectDeleteRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // Deletion is dispatched only after fresh project-owner authorization.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "delete_project",
      request.params.project_id,
      async (principal) => {
        const result: ProjectDeletionTransportResponse =
          await this.personalProjectLifecycleController.deleteProject(
            principal.accountId,
            request.params.project_id,
            request.id,
          );
        reply.send(result);
      },
    );
  }

  private async dispatchTemplateChoices(
    request: TemplateChoicesRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const pageText = request.query.page;
    const pageSizeText = request.query.page_size;

    if (
      typeof pageText !== "string" ||
      !/^[1-9]\d*$/.test(pageText) ||
      pageSizeText !== "20"
    ) {
      this.sendBoundaryError(
        request,
        reply,
        400,
        "invalid_template_page",
        "A positive page and page_size=20 are required.",
      );
      return;
    }

    const page = Number(pageText);

    if (!Number.isSafeInteger(page)) {
      this.sendBoundaryError(
        request,
        reply,
        400,
        "invalid_template_page",
        "A positive page and page_size=20 are required.",
      );
      return;
    }

    // The account identity scopes the template collection; the controller still applies the fresh owner decision.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "read_template_collection",
      await this.resolveAccountId(request),
      async (principal) => {
        const result: TemplateChoicePageTransportResponse =
          await this.accountOwnedContentRetrievalController.readTemplateCollection(
            principal.accountId,
            page,
            20,
          );
        reply.send(result);
      },
    );
  }

  private async dispatchTemplateDetail(
    request: TemplateDetailRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // The selected template is read only after fresh owner authorization.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "read_template",
      request.params.template_id,
      async (principal) => {
        const result: TemplateDetailTransportResponse =
          await this.accountOwnedContentRetrievalController.readTemplate(
            principal.accountId,
            request.params.template_id,
          );
        reply.send(result);
      },
    );
  }

  private async dispatchSourceCollectionRead(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    // The account-scoped collection uses its authenticated owner as the collection resource.
    await this.dispatchProtectedOperation(
      request,
      reply,
      "read_source_collection",
      await this.resolveAccountId(request),
      async (principal) => {
        const collection =
          await this.accountOwnedContentRetrievalController.readSourceCollection(
            principal.accountId,
          );
        reply.send(collection);
      },
    );
  }

  private async resolveAccountId(request: FastifyRequest): Promise<string> {
    const principal =
      await this.authenticationProducer.resolveSession(request);
    return principal.accountId;
  }

  private async dispatchProtectedOperation(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: ProtectedOperation,
    resourceId: string,
    handler: (
      principal: AuthenticatedRequestPrincipal,
    ) => Promise<void>,
  ): Promise<FastifyReply> {
    await this.dispatchController(request, reply, async () => {
      const principal =
        await this.protectedOperationExecutionController.resolveAuthenticatedPrincipal(
          request,
        );

      await this.protectedOperationExecutionController.executeProtectedOperation(
        request,
        principal,
        operation,
        resourceId,
        handler,
      );
    });

    // Returning the reply keeps Fastify's async route lifecycle open while a
    // protected handler streams media or another binary response.
    return reply;
  }

  private async dispatchController(
    request: FastifyRequest,
    reply: FastifyReply,
    operation: () => Promise<void>,
  ): Promise<FastifyReply> {
    try {
      await operation();
    } catch (error: unknown) {
      const failure = readProtectedOperationFailure(error, request.id);

      if (failure === undefined) {
        throw error;
      }

      reply.code(failure.statusCode).send(failure.body);
    }

    // Keep Fastify's async route lifecycle open for controller-owned streams.
    return reply;
  }

  private sendBoundaryError(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    code: string,
    message: string,
  ): void {
    const body: HttpErrorTransportBody = {
      code,
      message,
      correlationId: request.id,
    };

    reply.code(statusCode).send(body);
  }
}

// Processing Flow Analysis coverage index: these IDs touch host registration or dispatch; dependency-only, client, and worker behavior remains with its owning component.
