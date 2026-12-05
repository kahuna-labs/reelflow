import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  ProjectSaveInterface as ProjectSaveInterfaceContract,
} from "../../contracts/editor";
import type {
  ProjectRevisionIdentityTransportResponse,
  ProjectRevisionSaveTransportRequest,
} from "../../contracts/transport/projects";
import type { ProjectCompositionConsistencyAggregate } from "../../types/domain";
import { SharedRestApiClient } from "../shared-rest-api-client";

function isProjectRevisionIdentity(
  value: unknown,
): value is ProjectRevisionIdentityTransportResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "project_id" in value &&
    typeof value.project_id === "string" &&
    "revision_id" in value &&
    typeof value.revision_id === "string"
  );
}

export class ProjectSaveInterface implements ProjectSaveInterfaceContract {
  private readonly inFlightProjectIds = new Set<string>();

  constructor(private readonly restClient: SharedRestApiClient) {}

  // 
  save(
    projectId: string,
    expectedRevisionId: string,
    compositionSnapshot: ProjectCompositionConsistencyAggregate,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    if (this.inFlightProjectIds.has(projectId)) {
      const issue: BrowserRuntimeIssue = {
        code: "project_save_in_progress",
        message: "A save for this project is already in progress.",
      };
      return Promise.reject(issue);
    }

    // The caller retains its save guard through snapshot reconciliation; this set prevents overlapping transport requests.
    this.inFlightProjectIds.add(projectId);

    return this.persistSnapshot(
      projectId,
      expectedRevisionId,
      compositionSnapshot,
    ).finally(() => {
      this.inFlightProjectIds.delete(projectId);
    });
  }

  saveSnapshot(
    projectId: string,
    expectedRevisionId: string,
    compositionSnapshot: ProjectCompositionConsistencyAggregate,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    return this.save(projectId, expectedRevisionId, compositionSnapshot);
  }

  saveRevision(
    projectId: string,
    request: ProjectRevisionSaveTransportRequest,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    return this.save(projectId, request.revision_id, request.composition);
  }

  private async persistSnapshot(
    projectId: string,
    expectedRevisionId: string,
    compositionSnapshot: ProjectCompositionConsistencyAggregate,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    const submittedComposition = structuredClone(compositionSnapshot);
    const request: ProjectRevisionSaveTransportRequest = {
      revision_id: expectedRevisionId,
      composition: submittedComposition,
    };

    const outcome = await this.restClient.send<
      ProjectRevisionSaveTransportRequest,
      ProjectRevisionIdentityTransportResponse
    >({
      method: "POST",
      path: "/api/projects/{project_id}/revisions",
      pathParams: { project_id: projectId },
      body: request,
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A failed project-save response must include a normalized issue.",
        );
      }

      if (outcome.requestId === undefined) {
        throw issue;
      }

      throw { ...issue, requestId: outcome.requestId };
    }

    const body = outcome.body;
    if (!isProjectRevisionIdentity(body)) {
      throw new TypeError(
        "A successful project-save response must include project_id and revision_id.",
      );
    }

    if (body.project_id !== projectId) {
      throw new TypeError(
        "The project-save response does not match the requested project.",
      );
    }

    return {
      project_id: body.project_id,
      revision_id: body.revision_id,
    };
  }
}

// 
