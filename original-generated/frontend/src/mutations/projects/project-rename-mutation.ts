import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
} from "../../contracts/transport/projects";
import type { IPersonalProjectLibrary } from "../../contracts/library";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const issue = value as Record<string, unknown>;
  return (
    typeof issue.code === "string" &&
    typeof issue.message === "string" &&
    (issue.correlationId === undefined ||
      typeof issue.correlationId === "string") &&
    (issue.requestId === undefined || typeof issue.requestId === "string") &&
    (issue.httpStatus === undefined || typeof issue.httpStatus === "number")
  );
}

export class ProjectRenameMutation {
  constructor(
    private readonly projectLibraryInterface: ProjectLibraryInterface,
    private readonly personalProjectLibrary: IPersonalProjectLibrary,
  ) {}

  async mutate(
    projectId: string,
    request: ProjectRenameTransportRequest,
  ): Promise<ProjectRenameTransportResponse> {
    let result: ProjectRenameTransportResponse;

    try {
      result = await this.projectLibraryInterface.renameProject(projectId, request);
    } catch (error: unknown) {
      if (isBrowserRuntimeIssue(error)) {
        this.onError(error);
      }

      throw error;
    }

    await this.onSuccess(result);
    return result;
  }

  //  Reconcile only the server-confirmed result through the library's existing collection-query flow.
  async onSuccess(project: ProjectRenameTransportResponse): Promise<void> {
    this.personalProjectLibrary.reconcileProjectRenameSuccess(project);
  }

  //  Preserve the confirmed collection and editable draft while reporting normalized failure.
  onError(error: BrowserRuntimeIssue): void {
    this.personalProjectLibrary.handleProjectRenameFailure(error);
  }
}

// 
