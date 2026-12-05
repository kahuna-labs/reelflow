import type {
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
} from "../../types/domain";

export interface PersonalProjectTransportRow {
  project_id: string;
  name: string;
  modified_at_utc: string;
  duration_seconds: number;
  resolution: {
    width: 1280;
    height: 720;
  };
  frame_rate: ProjectFrameRate;
  preview_thumbnail_url?: string;
}

export interface PersonalProjectCollectionTransportResponse {
  projects: PersonalProjectTransportRow[];
}

export interface GET_api_projects_project_id_ProjectOpen {
  method: "GET";
  path: "/api/projects/{project_id}";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProjectOpenTransportResponse;
}

export interface BlankProjectCreationTransportRequest {
  name: string;
  frameRate: ProjectFrameRate;
}

export interface ProjectRenameTransportResponse {
  project_id: string;
  name: string;
}

export interface ProjectRevisionSaveTransportRequest {
  revision_id: string;
  composition: ProjectCompositionConsistencyAggregate;
}

export interface ProjectDuplicationTransportRequest {
  name: string;
}

export interface POST_api_projects_from_template {
  method: "POST";
  path: "/api/projects/from-template";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: ProjectFromTemplateTransportRequest;
  responseBody: ProjectLifecycleTransportResponse;
}

export interface ProjectLifecycleTransportResponse {
  project_id: string;
  revision_id: string;
}

export interface ProjectRevisionIdentityTransportResponse {
  project_id: string;
  revision_id: string;
}

export interface GET_api_projects_ProjectCollection {
  method: "GET";
  path: "/api/projects";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: PersonalProjectCollectionTransportResponse;
}

export interface ProjectFromTemplateTransportRequest {
  name: string;
  template_id: string;
}

export interface ProjectDeletionTransportResponse {
  project_id: string;
}

export interface ProjectRenameTransportRequest {
  name: string;
}

export interface POST_api_projects_project_id_revisions_Save {
  method: "POST";
  path: "/api/projects/{project_id}/revisions";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: ProjectRevisionSaveTransportRequest;
  responseBody: ProjectRevisionIdentityTransportResponse;
}

export interface ProjectOpenTransportResponse {
  project_id: string;
  name: string;
  revision_id: string;
  composition: ProjectCompositionConsistencyAggregate;
  source_ids: string[];
}

export interface POST_api_projects_project_id_duplicate {
  method: "POST";
  path: "/api/projects/{project_id}/duplicate";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: ProjectDuplicationTransportRequest;
  responseBody: ProjectLifecycleTransportResponse;
}
