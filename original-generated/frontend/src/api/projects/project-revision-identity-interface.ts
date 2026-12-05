import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { ProjectRevisionIdentityTransportResponse } from "../../contracts/transport/projects";
import { SharedRestApiClient } from "../shared-rest-api-client";

export class ProjectRevisionIdentityInterface {
  constructor(private readonly client: SharedRestApiClient) {}

  // 
  async read(
    projectId: string,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    const outcome = await this.client.send<
      void,
      ProjectRevisionIdentityTransportResponse
    >({
      method: "GET",
      path: "/api/projects/{project_id}/revision-identity",
      pathParams: { project_id: projectId },
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue: BrowserRuntimeIssue | undefined = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A failed revision identity request must include a normalized issue.",
        );
      }
      throw issue;
    }

    const response = outcome.body;
    if (response === undefined) {
      throw new TypeError(
        "A successful revision identity request must include a response body.",
      );
    }
    if (
      typeof response !== "object" ||
      response === null ||
      typeof response.project_id !== "string" ||
      typeof response.revision_id !== "string"
    ) {
      throw new TypeError("The revision identity response is invalid.");
    }
    if (response.project_id !== projectId) {
      throw new TypeError(
        "The revision identity response does not match the requested project.",
      );
    }

    return {
      project_id: response.project_id,
      revision_id: response.revision_id,
    };
  }
}

// 
