import type {
  ProjectCompositionConsistencyAggregate,
  ProjectFrameRate,
} from "../../domain/composition";

export interface ProjectFromTemplateTransportRequest {
  name: string;
  template_id: string;
}

export interface PersonalProjectCollectionTransportResponse {
  projects: PersonalProjectTransportRow[];
}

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

export interface ProjectDeletionTransportResponse {
  project_id: string;
}

export interface ProjectRenameTransportRequest {
  name: string;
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

export interface ProjectOpenTransportResponse {
  project_id: string;
  name: string;
  revision_id: string;
  composition: ProjectCompositionConsistencyAggregate;
  source_ids: string[];
}

export interface ProjectLifecycleTransportResponse {
  project_id: string;
  revision_id: string;
}

export interface ProjectRevisionIdentityTransportResponse {
  project_id: string;
  revision_id: string;
}
