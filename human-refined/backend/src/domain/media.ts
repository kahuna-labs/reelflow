export { SourceMediaKind } from "./enums";

export type SourceMediaMetadata =
  | {
      kind: "video";
      durationSeconds: number;
      width: number;
      height: number;
      frameRate: number | null;
      hasAudio: boolean;
      requiresPlaybackConversion?: true;
    }
  | {
      kind: "image";
      width: number;
      height: number;
    }
  | {
      kind: "audio";
      durationSeconds: number;
      channels: number;
      sampleRate: number;
      requiresPlaybackConversion?: true;
    };

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function positiveInteger(value: unknown): value is number {
  return positiveNumber(value) && Number.isSafeInteger(value);
}

export function isSourceMediaMetadata(value: unknown): value is SourceMediaMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const metadata = value as Record<string, unknown>;
  const playbackValid = metadata.requiresPlaybackConversion === undefined ||
    metadata.requiresPlaybackConversion === true;

  switch (metadata.kind) {
    case "video":
      return positiveInteger(metadata.width) && positiveInteger(metadata.height) &&
        positiveNumber(metadata.durationSeconds) &&
        (metadata.frameRate === null || positiveNumber(metadata.frameRate)) &&
        typeof metadata.hasAudio === "boolean" && playbackValid;
    case "image":
      return positiveInteger(metadata.width) && positiveInteger(metadata.height);
    case "audio":
      return positiveInteger(metadata.channels) && positiveInteger(metadata.sampleRate) &&
        positiveNumber(metadata.durationSeconds) && playbackValid;
    default:
      return false;
  }
}

export interface OwnedSourceMediaEntity {
  sourceId: string;
  ownerAccountId: string;
  filename: string;
  byteSize: number;
  sha256Hex: string;
  metadata: SourceMediaMetadata;
  storageObjectId: string;
}
