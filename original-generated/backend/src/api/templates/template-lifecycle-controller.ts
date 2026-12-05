import type { FastifyReply, FastifyRequest } from "fastify";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type {
  TemplateCreationTransportRequest,
  TemplateDeletionTransportResponse,
  TemplateLifecycleTransportResponse,
  TemplateRenameTransportRequest,
} from "../../contracts/transport/templates";
import type { ImmutableProjectRevisionEntity } from "../../domain/projects";
import { AuthenticationProducer } from "../../authentication/authentication-producer";
import { ProtectedOperationExecutionController } from "../protected-operation-execution-controller";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import { ReusableTemplateLifecycleDataAccessManager } from "../../data-access/reusable-template-lifecycle-data-access-manager";

function parseTemplateCreationRequest(
  value: unknown,
): TemplateCreationTransportRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  if (
    !("project_id" in value) ||
    typeof value.project_id !== "string" ||
    !("revision_id" in value) ||
    typeof value.revision_id !== "string" ||
    !("name" in value) ||
    typeof value.name !== "string"
  ) {
    return null;
  }

  return {
    project_id: value.project_id,
    revision_id: value.revision_id,
    name: value.name,
  };
}

function readNonBlankName(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }

  return value;
}

export class TemplateLifecycleController {
  constructor(
    private readonly authenticationProducer: AuthenticationProducer,
    private readonly protectedOperationExecutionController: ProtectedOperationExecutionController,
    private readonly projectOwnershipAndImmutableRevisionHistoryDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    private readonly reusableTemplateLifecycleDataAccessManager: ReusableTemplateLifecycleDataAccessManager,
  ) {}

  private sendError(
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

  // 
  async renameTemplate(
    request: FastifyRequest<{
      Params: { template_id: string };
      Body: TemplateRenameTransportRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    const templateId = request.params.template_id;
    const principal = await this.authenticationProducer.resolveSession(request);

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      "rename_template",
      templateId,
      async (authorizedPrincipal) => {
        const name = readNonBlankName(request.body?.name);
        if (name === null) {
          this.sendError(
            request,
            reply,
            422,
            "validation_error",
            "A non-blank template name is required.",
          );
          return;
        }

        let persisted: { templateId: string; name: string } | null;
        try {
          // The data-access manager commits the name update before resolving.
          persisted =
            await this.reusableTemplateLifecycleDataAccessManager.renameOwnedTemplate(
              authorizedPrincipal.accountId,
              templateId,
              name,
            );
        } catch {
          this.sendError(
            request,
            reply,
            500,
            "template_persistence_failed",
            "The template could not be renamed.",
          );
          return;
        }

        if (persisted === null) {
          this.sendError(
            request,
            reply,
            404,
            "template_unavailable",
            "The template is unavailable.",
          );
          return;
        }

        const response: TemplateLifecycleTransportResponse = {
          template_id: persisted.templateId,
          name: persisted.name,
        };
        reply.code(200).send(response);
      },
    );
  }

  // 
  async createTemplate(
    request: FastifyRequest<{ Body: TemplateCreationTransportRequest }>,
    reply: FastifyReply,
  ): Promise<void> {
    const principal = await this.authenticationProducer.resolveSession(request);
    const input = parseTemplateCreationRequest(request.body);

    if (input === null) {
      this.sendError(
        request,
        reply,
        422,
        "validation_error",
        "The template creation request is invalid.",
      );
      return;
    }

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      "create_template",
      input.project_id,
      async (authorizedPrincipal) => {
        const name = readNonBlankName(input.name);
        if (name === null) {
          this.sendError(
            request,
            reply,
            422,
            "validation_error",
            "A non-blank template name is required.",
          );
          return;
        }

        let revision: ImmutableProjectRevisionEntity | null;
        try {
          revision =
            await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readOwnedRevision(
              authorizedPrincipal.accountId,
              input.project_id,
              input.revision_id,
            );
        } catch {
          this.sendError(
            request,
            reply,
            500,
            "template_input_unavailable",
            "The saved project revision could not be retrieved.",
          );
          return;
        }

        if (revision === null || revision.projectId !== input.project_id) {
          this.sendError(
            request,
            reply,
            404,
            "template_input_unavailable",
            "The saved project revision is unavailable.",
          );
          return;
        }

        let template;
        try {
          template =
            await this.reusableTemplateLifecycleDataAccessManager.createFromSavedRevision(
              authorizedPrincipal.accountId,
              revision,
              name,
            );
        } catch {
          this.sendError(
            request,
            reply,
            500,
            "template_persistence_failed",
            "The template could not be created.",
          );
          return;
        }

        const response: TemplateLifecycleTransportResponse = {
          template_id: template.templateId,
          name: template.name,
        };
        reply.code(201).send(response);
      },
    );
  }

  // 
  async removeTemplate(
    request: FastifyRequest<{ Params: { template_id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const templateId = request.params.template_id;
    const principal = await this.authenticationProducer.resolveSession(request);

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      "remove_template",
      templateId,
      async (authorizedPrincipal) => {
        let removed: boolean;
        try {
          // The data-access manager confirms removal only after its transaction commits.
          removed =
            await this.reusableTemplateLifecycleDataAccessManager.removeTemplate(
              authorizedPrincipal.accountId,
              templateId,
            );
        } catch {
          this.sendError(
            request,
            reply,
            500,
            "template_persistence_failed",
            "The template could not be removed.",
          );
          return;
        }

        if (!removed) {
          this.sendError(
            request,
            reply,
            404,
            "template_unavailable",
            "The template is unavailable.",
          );
          return;
        }

        const response: TemplateDeletionTransportResponse = {
          template_id: templateId,
        };
        reply.code(200).send(response);
      },
    );
  }
}

