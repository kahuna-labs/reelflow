import type { SourceMediaKind, SourceMediaMetadata } from "../../domain/media";

export interface SourceMediaTransportRow {
  source_id: string;
  filename: string;
  kind: SourceMediaKind;
  state: "ready";
  metadata: SourceMediaMetadata;
}

export interface SourceMediaCollectionTransportResponse {
  sources: SourceMediaTransportRow[];
}

export type SourceMediaUploadTransportResponse = SourceMediaTransportRow;

export interface SourceMediaDeletionTransportResponse {
  source_id: string;
}

export interface SourceMediaPropertiesTransportResponse {
  source_id: string;
  media_type: SourceMediaKind;
  metadata: SourceMediaMetadata;
  sha256Hex: string;
}

export type SourceRepresentationType = "thumbnail" | "waveform";

export interface SourceWaveformTransportResponse {
  source_id: string;
  representation_type: "waveform";
  source_time_interval: {
    start_seconds: number;
    end_seconds: number;
  };
  samples: number[];
}
