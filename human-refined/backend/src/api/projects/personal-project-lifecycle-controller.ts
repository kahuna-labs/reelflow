import { ProjectFrameRate } from "../../domain/composition";
import type { ProjectCompositionConsistencyAggregate } from "../../domain/composition";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type {
  BlankProjectCreationTransportRequest,
  ProjectDeletionTransportResponse,
  ProjectDuplicationTransportRequest,
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
} from "../../contracts/transport/projects";
import type { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import type { ReusableTemplateLifecycleDataAccessManager } from "../../data-access/reusable-template-lifecycle-data-access-manager";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireProjectName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError("A project name is required");
  }

  return value;
}

function requireIdentifier(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${fieldName} is required`);
  }

  return value;
}

class ProjectLifecycleHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly transportBody: HttpErrorTransportBody,
  ) {
    super(transportBody.message);
    this.name = "ProjectLifecycleHttpError";
  }
}

function unavailableProjectError(
  correlationId: string,
): ProjectLifecycleHttpError {
  return new ProjectLifecycleHttpError(404, {
    code: "resource_unavailable",
    message: "The requested project is unavailable.",
    correlationId,
  });
}

function unavailableTemplateError(
  correlationId: string,
): ProjectLifecycleHttpError {
  return new ProjectLifecycleHttpError(404, {
    code: "resource_unavailable",
    message: "The requested template is unavailable.",
    correlationId,
  });
}

function projectValidationError(
  message: string,
  correlationId: string,
): ProjectLifecycleHttpError {
  return new ProjectLifecycleHttpError(422, {
    code: "validation_error",
    message,
    correlationId,
  });
}

function requireValidProjectName(
  value: unknown,
  correlationId: string,
): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw projectValidationError(
      "A non-blank project name is required.",
      correlationId,
    );
  }

  return value;
}

function requireValidIdentifier(
  value: unknown,
  fieldName: string,
  correlationId: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw projectValidationError(
      `A valid ${fieldName} is required.`,
      correlationId,
    );
  }

  return value;
}

function requireProjectFrameRate(value: unknown): ProjectFrameRate {
  if (
    value !== ProjectFrameRate.F24 &&
    value !== ProjectFrameRate.F25 &&
    value !== ProjectFrameRate.F30
  ) {
    throw new TypeError("The project frame rate is invalid");
  }

  return value;
}

export class PersonalProjectLifecycleController {
  constructor(
    private readonly projectDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    private readonly templateLifecycleDataAccessManager: ReusableTemplateLifecycleDataAccessManager,
  ) {}

  /**
   * ownerAccountId must come from the freshly authenticated and protected
   * request context; it must never be taken from client-supplied project data.
   */
  async createBlankProject(
    ownerAccountId: string,
    request: BlankProjectCreationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    const name = requireProjectName(request.name);
    const frameRate = requireProjectFrameRate(request.frameRate);

    const composition: ProjectCompositionConsistencyAggregate = {
      canvas: {
        width: 1280,
        height: 720,
        backgroundColor: { red: 0, green: 0, blue: 0 },
      },
      frameRate,
      tracks: [],
      clips: [],
      transitions: [],
    };

    const created =
      await this.projectDataAccessManager.createProjectFromSavedComposition(
        ownerAccountId,
        name,
        composition,
        [],
      );

    return {
      project_id: created.project.projectId,
      revision_id: created.revision.revisionId,
    };
  }

  async duplicateProject(
    ownerAccountId: string,
    projectId: string,
    request: ProjectDuplicationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    const sourceProjectId = requireIdentifier(projectId, "project_id");
    const name = requireProjectName(request.name);
    const savedSource =
      await this.projectDataAccessManager.readCurrentRevisionAndSourceReferences(
        ownerAccountId,
        sourceProjectId,
      );

    if (savedSource === null) {
      throw new Error("Project is unavailable");
    }

    const created =
      await this.projectDataAccessManager.createProjectFromSavedComposition(
        ownerAccountId,
        name,
        savedSource.revision.composition,
        savedSource.revision.sourceIds,
      );

    return {
      project_id: created.project.projectId,
      revision_id: created.revision.revisionId,
    };
  }

  async createProjectFromTemplate(
    ownerAccountId: string,
    request: ProjectFromTemplateTransportRequest,
    correlationId: string,
  ): Promise<ProjectLifecycleTransportResponse> {
    const details: Record<string, unknown> = isRecord(request) ? request : {};
    const name = requireValidProjectName(details.name, correlationId);
    const templateId = requireValidIdentifier(
      details.template_id,
      "template_id",
      correlationId,
    );
    const template =
      await this.templateLifecycleDataAccessManager.readTemplateForProjectCreation(
        ownerAccountId,
        templateId,
      );

    if (template === null) {
      throw unavailableTemplateError(correlationId);
    }

    const created =
      await this.projectDataAccessManager.createProjectFromSavedComposition(
        ownerAccountId,
        name,
        template.composition,
        template.sourceIds,
      );

    return {
      project_id: created.project.projectId,
      revision_id: created.revision.revisionId,
    };
  }

  async renameProject(
    ownerAccountId: string,
    projectId: string,
    request: ProjectRenameTransportRequest,
    correlationId: string,
  ): Promise<ProjectRenameTransportResponse> {
    const details: Record<string, unknown> = isRecord(request) ? request : {};
    requireValidIdentifier(projectId, "project_id", correlationId);
    const name = requireValidProjectName(details.name, correlationId);
    const project =
      await this.projectDataAccessManager.renameOwnedProject(
        ownerAccountId,
        projectId,
        name,
      );

    if (project === null) {
      throw unavailableProjectError(correlationId);
    }

    return { project_id: project.projectId, name: project.name };
  }

  async deleteProject(
    ownerAccountId: string,
    projectId: string,
    correlationId: string,
  ): Promise<ProjectDeletionTransportResponse> {
    requireValidIdentifier(projectId, "project_id", correlationId);
    const deleted = await this.projectDataAccessManager.deleteOwnedProject(
      ownerAccountId,
      projectId,
    );

    if (!deleted) {
      throw unavailableProjectError(correlationId);
    }

    return { project_id: projectId };
  }
}
