import type { ProjectCompositionConsistencyAggregate } from "../../domain/composition";

export interface TemplateChoiceTransportRow {
  template_id: string;
  name: string;
}

export interface TemplateDeletionTransportResponse {
  template_id: string;
}

export interface TemplateCreationTransportRequest {
  project_id: string;
  revision_id: string;
  name: string;
}

export interface TemplateDetailTransportResponse {
  template_id: string;
  name: string;
  composition: ProjectCompositionConsistencyAggregate;
  source_ids: string[];
}

export interface TemplateLifecycleTransportResponse {
  template_id: string;
  name: string;
}

export interface TemplateRenameTransportRequest {
  name: string;
}

export interface TemplateChoicePageTransportResponse {
  choices: TemplateChoiceTransportRow[];
  page: number;
  pageSize: 20;
  totalPages: number;
}

export interface POST_api_templates_Create {
  method: "POST";
  path: "/api/templates";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: TemplateCreationTransportRequest;
  responseBody: TemplateLifecycleTransportResponse;
}

export interface PATCH_api_templates_template_id_Rename {
  method: "PATCH";
  path: "/api/templates/:template_id";
  pathParams: { template_id: string };
  queryParams: Record<string, never>;
  requestBody: TemplateRenameTransportRequest;
  responseBody: TemplateLifecycleTransportResponse;
}

export interface DELETE_api_templates_template_id_Remove {
  method: "DELETE";
  path: "/api/templates/{template_id}";
  pathParams: { template_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: TemplateDeletionTransportResponse;
}
