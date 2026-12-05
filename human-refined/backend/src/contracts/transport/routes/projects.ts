import type {
  BlankProjectCreationTransportRequest,
  ProjectDeletionTransportResponse,
  ProjectLifecycleTransportResponse,
  ProjectRenameTransportRequest,
  ProjectRenameTransportResponse,
  ProjectRevisionIdentityTransportResponse,
} from "../projects";

export interface POST_api_projects_CreateBlankProject {
  method: "POST";
  path: "/api/projects";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: BlankProjectCreationTransportRequest;
  responseBody: ProjectLifecycleTransportResponse;
}

export interface PATCH_api_projects_project_id_Rename {
  method: "PATCH";
  path: "/api/projects/{project_id}";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: ProjectRenameTransportRequest;
  responseBody: ProjectRenameTransportResponse;
}

export interface DELETE_api_projects_project_id_Delete {
  method: "DELETE";
  path: "/api/projects/{project_id}";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProjectDeletionTransportResponse;
}

export interface GET_api_projects_project_id_revision_identity {
  method: "GET";
  path: "/api/projects/{project_id}/revision-identity";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProjectRevisionIdentityTransportResponse;
}
