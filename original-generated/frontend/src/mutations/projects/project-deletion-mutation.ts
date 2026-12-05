import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IPersonalProjectLibrary,
  IProjectDeletionMutation,
} from "../../contracts/library";
import type { ProjectDeletionTransportResponse } from "../../contracts/transport/projects";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (!isRecord(value)) {
    return false;
  }

  return (
    typeof value.code === "string" &&
    typeof value.message === "string" &&
    (value.correlationId === undefined ||
      typeof value.correlationId === "string") &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.httpStatus === undefined || typeof value.httpStatus === "number")
  );
}

export class ProjectDeletionMutation implements IProjectDeletionMutation {
  constructor(
    private readonly projectLibraryInterface: ProjectLibraryInterface,
    private readonly personalProjectLibrary: IPersonalProjectLibrary,
  ) {}

  // 
  async mutate(projectId: string): Promise<ProjectDeletionTransportResponse> {
    let response: ProjectDeletionTransportResponse;

    try {
      response = await this.projectLibraryInterface.deleteProject(projectId);
    } catch (error: unknown) {
      if (isBrowserRuntimeIssue(error)) {
        this.onError(error, projectId);
      }

      throw error;
    }

    await this.onSuccess(response, projectId);
    return response;
  }

  // 
  async onSuccess(
    response: ProjectDeletionTransportResponse,
    requestedProjectId: string,
  ): Promise<void> {
    if (response.project_id !== requestedProjectId) {
      throw new TypeError(
        "Project deletion response does not match the requested project.",
      );
    }

    this.personalProjectLibrary.reconcileProjectDeletionSuccess(
      response.project_id,
    );
  }

  // 
  onError(
    error: BrowserRuntimeIssue,
    requestedProjectId: string,
  ): void {
    this.personalProjectLibrary.handleProjectDeletionFailure(
      requestedProjectId,
      error,
    );
  }
}

// 
