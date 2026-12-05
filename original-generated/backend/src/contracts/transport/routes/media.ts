import type {
  SourceMediaCollectionTransportResponse,
  SourceMediaDeletionTransportResponse,
  SourceMediaPropertiesTransportResponse,
  SourceRepresentationType,
  SourceMediaUploadTransportResponse,
  SourceWaveformTransportResponse,
} from "../media";

export const SOURCE_MEDIA_UPLOAD_FILE_PART_NAME = "file" as const;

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

export interface GET_api_media_sources_Collection {
  method: "GET";
  path: "/api/media/sources";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: SourceMediaCollectionTransportResponse;
}

export interface DELETE_api_media_sources_source_id_Delete {
  method: "DELETE";
  path: "/api/media/sources/{source_id}";
  pathParams: { source_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: SourceMediaDeletionTransportResponse;
}

export interface GET_api_media_sources_source_id_preview {
  method: "GET";
  path: "/api/media/sources/{source_id}/preview";
  pathParams: { source_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Blob;
}

export interface GET_api_media_sources_source_id_properties {
  method: "GET";
  path: "/api/media/sources/{source_id}/properties";
  pathParams: { source_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: SourceMediaPropertiesTransportResponse;
}

export interface GET_api_media_sources_source_id_representations_representation_type {
  method: "GET";
  path: "/api/media/sources/{source_id}/representations/{representation_type}";
  pathParams: {
    source_id: string;
    representation_type: SourceRepresentationType;
  };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Blob;
}

export interface GET_api_media_sources_source_id_audio_preview {
  method: "GET";
  path: "/api/media/sources/{source_id}/audio-preview";
  pathParams: { source_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Blob;
}

export interface GET_api_media_sources_source_id_waveform {
  method: "GET";
  path: "/api/media/sources/{source_id}/waveform";
  pathParams: { source_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: SourceWaveformTransportResponse;
}
