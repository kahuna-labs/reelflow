export type MediaUploadRuntimeStatus =
  | "uploading"
  | "processing"
  | "ready"
  | "failed";

export interface SourceMediaLibraryItemProjection {
  sourceId: string;
  filename: string;
  kind: SourceMediaKind;
  metadata: SourceMediaMetadata;
  thumbnailRepresentationId?: string;
  waveformRepresentationId?: string;
}

export enum SourceMediaKind {
  Video = "video",
  Image = "image",
  Audio = "audio",
}

export interface SourceMediaCollectionRuntimeProjection {
  accountId: string;
  state:
    | "unresolved"
    | "loading"
    | "confirmed"
    | "refreshing"
    | "last_known"
    | "unavailable";
  sources: SourceMediaLibraryItemProjection[];
}

export interface BrowserRuntimeIssue {
  code: string;
  message: string;
  correlationId?: string;
  requestId?: string;
  httpStatus?: number;
}

export type SourceMediaMetadata =
  | {
      kind: "video";
      durationSeconds: number;
      width: 640 | 1280;
      height: 360 | 720;
      frameRate: 24 | 25 | 30;
      hasAudio: boolean;
    }
  | {
      kind: "image";
      width: 640 | 1280;
      height: 360 | 720;
    }
  | {
      kind: "audio";
      durationSeconds: number;
      channels: 1 | 2;
      sampleRate: 44100 | 48000;
    };

export interface MediaUploadRuntimeItem {
  file: File;
  filename: string;
  status: MediaUploadRuntimeStatus;
  source_id?: string;
  issue?: BrowserRuntimeIssue;
}

export type MediaUploadRuntimeLedger = Map<File, MediaUploadRuntimeItem>;
