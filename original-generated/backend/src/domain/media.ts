export { SourceMediaKind } from "./enums";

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

export interface OwnedSourceMediaEntity {
  sourceId: string;
  ownerAccountId: string;
  filename: string;
  byteSize: number;
  sha256Hex: string;
  metadata: SourceMediaMetadata;
  storageObjectId: string;
}
