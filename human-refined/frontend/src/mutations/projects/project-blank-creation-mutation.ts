import {
  MutationObserver,
  type QueryClient,
} from "@tanstack/react-query";

import type { IPersonalProjectLibrary } from "../../contracts/library";
import type {
  BrowserRuntimeIssue,
} from "../../contracts/httpTransport";
import type {
  BlankProjectCreationTransportRequest,
  ProjectLifecycleTransportResponse,
} from "../../contracts/transport/projects";
import type { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

export class ProjectBlankCreationMutation {
  private readonly mutationObserver: MutationObserver<
    ProjectLifecycleTransportResponse,
    BrowserRuntimeIssue,
    BlankProjectCreationTransportRequest,
    void
  >;

  constructor(
    queryClient: QueryClient,
    projectLibraryInterface: ProjectLibraryInterface,
    private readonly personalProjectLibrary: IPersonalProjectLibrary,
  ) {
    this.mutationObserver = new MutationObserver(queryClient, {
      mutationFn: (request) => {
        // 
        return projectLibraryInterface.createBlankProject(request);
      },
      retry: false,
      onSuccess: (project) => this.onSuccess(project),
      onError: (error) => this.onError(error),
    });
  }

  mutate(
    request: BlankProjectCreationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    return this.mutationObserver.mutate(request);
  }

  onSuccess(project: ProjectLifecycleTransportResponse): void {
    // 
    this.personalProjectLibrary.onBlankProjectCreationSuccess(project);
  }

  onError(error: BrowserRuntimeIssue): void {
    // 
    this.personalProjectLibrary.onBlankProjectCreationError(error);
  }
}

// 
