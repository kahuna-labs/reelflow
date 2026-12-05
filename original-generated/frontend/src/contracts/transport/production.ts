import type {
  ProductionFailureDiagnostic,
  ProductionJobState,
  ProductionSettings,
} from "../../types/domain";

export interface ProductionJobSubmissionTransportRequest {
  project_id: string;
  revision_id: string;
  settings: ProductionSettings;
}

export interface POST_api_production_jobs_job_id_cancel {
  method: "POST";
  path: "/api/production-jobs/{job_id}/cancel";
  pathParams: { job_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProductionCancellationTransportResponse;
}

export interface POST_api_production_jobs_Submit {
  method: "POST";
  path: "/api/production-jobs";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  headers: { "Idempotency-Key"?: string };
  requestBody: ProductionJobSubmissionTransportRequest;
  responseBody: ProductionJobTransportProjection;
}

export interface ProductionHistoryTransportResponse {
  jobs: ProductionJobTransportProjection[];
}

export interface ProductionCancellationTransportResponse {
  job_id: string;
  state: ProductionJobState;
}

export interface GET_api_production_jobs_job_id_Status {
  method: "GET";
  path: "/api/production-jobs/{job_id}";
  pathParams: { job_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProductionJobTransportProjection;
}

export interface GET_api_production_jobs_job_id_artifact {
  method: "GET";
  path: "/api/production-jobs/{job_id}/artifact";
  pathParams: { job_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Blob;
  responseHeaders: {
    "Content-Type": "video/mp4";
    "Content-Disposition": string;
  };
}

export interface ProductionJobTransportProjection {
  job_id: string;
  project_id: string;
  revision_id: string;
  output_filename: string;
  submitted_at_utc: string;
  settings: ProductionSettings;
  state: ProductionJobState;
  attempts: number;
  progress: number | null;
  diagnostic?: ProductionFailureDiagnostic;
  artifact_id?: string;
}

export interface GET_api_projects_project_id_production_jobs_History {
  method: "GET";
  path: "/api/projects/{project_id}/production-jobs";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: ProductionHistoryTransportResponse;
}
