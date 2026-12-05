import type {
  ProductionFailureDiagnostic,
  ProductionJobState,
  ProductionSettings,
} from "../../domain/production";

export interface ProductionJobSubmissionTransportRequest {
  project_id: string;
  revision_id: string;
  settings: ProductionSettings;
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

export interface ProductionHistoryTransportResponse {
  jobs: ProductionJobTransportProjection[];
}

export interface ProductionCancellationTransportResponse {
  job_id: string;
  state: ProductionJobState;
}
