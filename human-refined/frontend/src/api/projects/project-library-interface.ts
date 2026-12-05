import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  BlankProjectCreationTransportRequest,
  PersonalProjectCollectionTransportResponse,
  ProjectDeletionTransportResponse,
  ProjectDuplicationTransportRequest,
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
} from "../../contracts/transport/projects";
import { ProjectFrameRate } from "../../types/domain";
import { SharedRestApiClient } from "../shared-rest-api-client";

export class ProjectLibraryInterface {
  constructor(private readonly restClient: SharedRestApiClient) {}

  async projectCollection(): Promise<PersonalProjectCollectionTransportResponse> {
    // 
    const outcome = await this.restClient.send<
      void,
      PersonalProjectCollectionTransportResponse
    >({
      method: "GET",
      path: "/api/projects",
      responseType: "json",
    });

    return this.requireResponseBody(outcome);
  }

  async createBlankProject(
    details: BlankProjectCreationTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    // 
    if (details.name.trim().length === 0) {
      throw new TypeError("Project name is required.");
    }

    if (
      details.frameRate !== ProjectFrameRate.F24 &&
      details.frameRate !== ProjectFrameRate.F25 &&
      details.frameRate !== ProjectFrameRate.F30
    ) {
      throw new TypeError("Project frame rate must be 24, 25, or 30 fps.");
    }

    const outcome = await this.restClient.send<
      BlankProjectCreationTransportRequest,
      ProjectLifecycleTransportResponse
    >({
      method: "POST",
      path: "/api/projects",
      body: details,
      responseType: "json",
    });

    return this.requireResponseBody(outcome);
  }

  async renameProject(
    projectId: string,
    details: ProjectRenameTransportRequest,
  ): Promise<ProjectRenameTransportResponse> {
    // 
    const outcome = await this.restClient.send<
      ProjectRenameTransportRequest,
      ProjectRenameTransportResponse
    >({
      method: "PATCH",
      path: "/api/projects/{project_id}",
      pathParams: { project_id: projectId },
      body: details,
      responseType: "json",
    });

    const result = this.requireResponseBody(outcome);
    if (result.project_id !== projectId) {
      throw new TypeError("Project rename response does not match the requested project.");
    }

    return result;
  }

  async deleteProject(
    projectId: string,
  ): Promise<ProjectDeletionTransportResponse> {
    // 
    const outcome = await this.restClient.send<
      void,
      ProjectDeletionTransportResponse
    >({
      method: "DELETE",
      path: "/api/projects/{project_id}",
      pathParams: { project_id: projectId },
      responseType: "json",
    });

    const result = this.requireResponseBody(outcome);
    if (result.project_id !== projectId) {
      throw new TypeError("Project deletion response does not match the requested project.");
    }

    return result;
  }

  async duplicateProject(
    projectId: string,
    name: string,
  ): Promise<ProjectLifecycleTransportResponse> {
    const request: ProjectDuplicationTransportRequest = { name };
    const outcome = await this.restClient.send<
      ProjectDuplicationTransportRequest,
      ProjectLifecycleTransportResponse
    >({
      method: "POST",
      path: "/api/projects/{project_id}/duplicate",
      pathParams: { project_id: projectId },
      body: request,
      responseType: "json",
    });

    return this.requireResponseBody(outcome);
  }

  async createProjectFromTemplate(
    name: string,
    templateId: string,
  ): Promise<ProjectLifecycleTransportResponse> {
    // 
    const request: ProjectFromTemplateTransportRequest = {
      name,
      template_id: templateId,
    };
    const outcome = await this.restClient.send<
      ProjectFromTemplateTransportRequest,
      ProjectLifecycleTransportResponse
    >({
      method: "POST",
      path: "/api/projects/from-template",
      body: request,
      responseType: "json",
    });

    return this.requireResponseBody(outcome);
  }

  private requireResponseBody<T>(outcome: {
    ok: boolean;
    body?: T;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }): T {
    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        throw new TypeError("Failed REST transport outcome has no normalized issue.");
      }

      const requestId = outcome.requestId;
      if (requestId === undefined) {
        throw issue;
      }

      throw { ...issue, requestId };
    }

    const body = outcome.body;
    if (body === undefined) {
      throw new TypeError("Successful REST transport outcome has no response body.");
    }

    return body;
  }
}

/*  */
