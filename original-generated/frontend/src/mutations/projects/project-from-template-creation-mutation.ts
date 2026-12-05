import type { QueryClient } from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IProjectFromTemplateCreationMutation,
  IPersonalProjectLibrary,
} from "../../contracts/library";
import type {
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
} from "../../contracts/transport/projects";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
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

function requireBrowserRuntimeIssue(value: unknown): BrowserRuntimeIssue {
  if (isBrowserRuntimeIssue(value)) {
    return value;
  }

  throw value;
}

export class ProjectFromTemplateCreationMutation
  implements IProjectFromTemplateCreationMutation
{
  constructor(
    private readonly queryClient: QueryClient,
    private readonly projectLibraryInterface: ProjectLibraryInterface,
    private readonly personalProjectLibrary: IPersonalProjectLibrary,
  ) {}

  mutate(
    request: ProjectFromTemplateTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    //  Creation is confirmed only by the protected API result.
    const mutation = this.queryClient.getMutationCache().build<
      ProjectLifecycleTransportResponse,
      unknown,
      ProjectFromTemplateTransportRequest,
      void
    >(this.queryClient, {
      mutationFn: (variables) =>
        this.projectLibraryInterface.createProjectFromTemplate(
          variables.name,
          variables.template_id,
        ),
      onSuccess: (project) => this.onSuccess(project),
      onError: (error) =>
        this.onError(requireBrowserRuntimeIssue(error)),
    });

    return mutation.execute(request);
  }

  onSuccess(project: ProjectLifecycleTransportResponse): Promise<void> {
    //  The library reconciles the collection and separately performs the protected project open.
    return this.personalProjectLibrary.handleTemplateProjectCreationSuccess(
      project,
    );
  }

  onError(error: BrowserRuntimeIssue): void {
    //  Preserve the library and form draft; expose only the normalized issue.
    this.personalProjectLibrary.handleTemplateProjectCreationFailure(error);
  }
}

// 
