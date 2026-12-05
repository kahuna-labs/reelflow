import type {
  SourceMediaKind,
  SourceMediaMetadata,
} from "../../types/domain";

export interface POST_api_media_sources_Upload {
  method: "POST";
  path: "/api/media/sources";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: FormData;
  responseBody: SourceMediaUploadTransportResponse;
  wireFormat: "multipart/form-data";
  filePartName: typeof SOURCE_MEDIA_UPLOAD_FILE_PART_NAME;
}

export const SOURCE_MEDIA_UPLOAD_FILE_PART_NAME = "file" as const;

export interface SourceMediaCollectionTransportResponse {
  sources: SourceMediaTransportRow[];
}

export type SourceRepresentationType = "thumbnail" | "waveform";

export interface SourceMediaPropertiesTransportResponse {
  source_id: string;
  media_type: SourceMediaKind;
  metadata: SourceMediaMetadata;
  sha256Hex: string;
}

export interface SourceWaveformTransportResponse {
  source_id: string;
  representation_type: "waveform";
  source_time_interval: {
    start_seconds: number;
    end_seconds: number;
  };
  samples: number[];
}

export interface SourceMediaDeletionTransportResponse {
  source_id: string;
}

export interface SourceMediaTransportRow {
  source_id: string;
  filename: string;
  kind: SourceMediaKind;
  state: "ready";
  metadata: SourceMediaMetadata;
}

export type SourceMediaUploadTransportResponse = SourceMediaTransportRow;
