import type { QueryClient } from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IPersonalProjectLibrary,
  IProjectDuplicationMutation,
} from "../../contracts/library";
import type {
  ProjectDuplicationTransportRequest,
  ProjectLifecycleTransportResponse,
} from "../../contracts/transport/projects";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

interface ProjectDuplicationMutationVariables {
  projectId: string;
  request: ProjectDuplicationTransportRequest;
}

export class ProjectDuplicationMutation
  implements IProjectDuplicationMutation
{
  constructor(
    private readonly queryClient: QueryClient,
    private readonly projectLibraryInterface: ProjectLibraryInterface,
    private readonly personalProjectLibrary: IPersonalProjectLibrary,
  ) {}

  mutate(
    projectId: string,
    request: ProjectDuplicationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    // 
    // TODO: ProjectLibraryInterface identifies the missing atomic saved-revision duplication operation in SqlitePersonalProjectRevisionRepository; this browser mutation cannot guarantee the server-side duplicate commit semantics. TODO: related to component flow id(s) (ABReqId122)
    const mutation = this.queryClient.getMutationCache().build<
      ProjectLifecycleTransportResponse,
      BrowserRuntimeIssue,
      ProjectDuplicationMutationVariables,
      unknown
    >(this.queryClient, {
      mutationFn: ({ projectId: sourceProjectId, request: duplicationRequest }) =>
        this.projectLibraryInterface.duplicateProject(
          sourceProjectId,
          duplicationRequest.name,
        ),
      onSuccess: (duplicate) => this.onSuccess(duplicate),
      onError: (error) => this.onError(error),
    });

    return mutation.execute({ projectId, request });
  }

  // 
  onSuccess(duplicate: ProjectLifecycleTransportResponse): Promise<void> {
    return this.personalProjectLibrary.handleDuplicationSuccess(duplicate);
  }

  // 
  onError(error: BrowserRuntimeIssue): void {
    this.personalProjectLibrary.handleDuplicationFailure(error);
  }
}

// 
