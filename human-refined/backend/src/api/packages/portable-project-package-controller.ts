import { Buffer } from "node:buffer";
import { sanitizeDownloadFilename } from "../../../../shared/download-filename";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TextDecoder } from "node:util";

import archiver from "archiver";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyReply, FastifyRequest } from "fastify";
import * as yauzl from "yauzl";

import { AuthenticationProducer } from "../../authentication/authentication-producer";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type {
  PortableProjectExportTransportRequest,
  PortableProjectExportTransportResponse,
  PortableProjectImportTransportResponse,
} from "../../contracts/transport/packages";
import type { AccountOwnedContentRetrievalController } from "../protected/account-owned-content-retrieval-controller";
import type { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import type { ImmutableSourceMediaStorageDataAccessManager } from "../../data-access/immutable-source-media-storage-data-access-manager";
import type { PortableProjectPackageLifecycleDataAccessManager } from "../../data-access/portable-project-package-lifecycle-data-access-manager";
import type {
  ImmutableProjectRevisionEntity,
  PersonalProjectEntity,
  PortableProjectPackageEntity,
} from "../../domain/projects";
import {
  ProjectFrameRate,
  VisualEffectKind,
  VisualTransitionKind,
} from "../../domain/composition";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
  VisualTransitionKind as VisualTransitionKindType,
} from "../../domain/composition";
import type {
  OwnedSourceMediaEntity,
  SourceMediaMetadata,
} from "../../domain/media";
import type { AuthenticatedRequestPrincipal } from "../../security/accessControl";
import { FastifyRequestCorrelationHook } from "../fastify-request-correlation-hook";
import { ProtectedOperationExecutionController } from "../protected-operation-execution-controller";
import type { DurableMediaStorage } from "../../storage/durable-media-storage";
import {
  InvalidMediaInputError,
  MediaAssetValidationController,
} from "../media/media-asset-validation-controller";
import {
  SourceFileSizeLimitError,
  SourceQuotaExceededError,
} from "../../data-access/immutable-source-media-storage-data-access-manager";

const maximumTracks = 5;
const minimumTracks = 1;
const maximumClips = 100;
const maximumDistinctSources = 20;
export const PORTABLE_PROJECT_PACKAGE_MAXIMUM_BYTES = 1024 * 1024 * 1024;

export const portableProjectPackageFormat = {
  format: "reelflow-portable-project",
  version: 1,
  manifestEntry: "manifest.json",
  compositionEntry: "composition.json",
  mediaEntryPrefix: "media/",
} as const;

export interface PortableProjectPackageManifest
  extends Record<string, unknown> {
  format: typeof portableProjectPackageFormat.format;
  version: typeof portableProjectPackageFormat.version;
  projectName: string;
  compositionEntry: typeof portableProjectPackageFormat.compositionEntry;
  sources: readonly {
    reference: string;
    filename: string;
    entry: string;
  }[];
}

export interface PortableProjectPackageSerializationContract {
  parse(
    entries: ReadonlyMap<string, AsyncIterable<Uint8Array>>,
  ): Promise<{
    projectName: string;
    composition: ProjectCompositionConsistencyAggregate;
    sources: readonly {
      packageReference: string;
      filename: string;
      originalBytes: AsyncIterable<Uint8Array>;
    }[];
  }>;
  serialize(input: {
    projectName: string;
    revision: ImmutableProjectRevisionEntity;
    sourceBytes: ReadonlyMap<string, AsyncIterable<Uint8Array>>;
    sourceFilenames: ReadonlyMap<string, string>;
  }): Promise<AsyncIterable<Uint8Array>>;
}

const maximumPortableSourceBytes = 50 * 1024 * 1024;

interface PortablePackageSource {
  packageReference: string;
  filename: string;
  entry: string;
  byteSize: number;
  originalBytes: AsyncIterable<Uint8Array>;
}

interface ValidatedPortablePackage {
  projectName: string;
  composition: ProjectCompositionConsistencyAggregate;
  sources: readonly PortablePackageSource[];
}

class PortablePackageControllerError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly safeMessage: string,
  ) {
    super(safeMessage);
    this.name = "PortablePackageControllerError";
  }
}

class InvalidPortableProjectPackageError extends Error {
  constructor() {
    super("The portable project package is invalid");
    this.name = "InvalidPortableProjectPackageError";
  }
}

class PackageInputReadError extends Error {
  constructor() {
    super("The submitted portable project package could not be read");
    this.name = "PackageInputReadError";
  }
}

class PackageSizeLimitError extends Error {
  constructor() {
    super("The portable project package exceeds the upload size limit");
    this.name = "PackageSizeLimitError";
  }
}

interface RemappedPackageSources {
  composition: ProjectCompositionConsistencyAggregate;
  sourceIds: string[];
  mapping: ReadonlyMap<string, string>;
}

interface StagedImportedSource {
  sourceId: string;
  storageObjectId: string;
  byteSize: number;
  sha256Hex: string;
}

interface ImportedSourceInput {
  sourceId: string;
  filename: string;
  metadata: SourceMediaMetadata;
  byteSize: number;
  sha256Hex: string;
  storageObjectId: string;
}

interface EmbeddedSourceInput {
  sourceId: string;
  filename: string;
  byteSize: number;
  originalBytes: AsyncIterable<Uint8Array>;
}

interface AuthorizedExportSource {
  sourceId: string;
  source: OwnedSourceMediaEntity;
  bytes: NodeJS.ReadableStream;
}

interface SourceByteMeasurement {
  byteSize: number;
}

async function* measureAndHashSourceBytes(
  bytes: AsyncIterable<Uint8Array>,
  hash: Hash,
  measurement: SourceByteMeasurement,
): AsyncIterable<Uint8Array> {
  for await (const chunk of bytes) {
    if (!(chunk instanceof Uint8Array)) {
      throw new InvalidPortableProjectPackageError();
    }
    measurement.byteSize += chunk.byteLength;
    if (
      !Number.isSafeInteger(measurement.byteSize) ||
      measurement.byteSize > maximumPortableSourceBytes
    ) {
      throw new SourceFileSizeLimitError();
    }
    hash.update(chunk);
    yield chunk;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isArrayOf<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
): value is T[] {
  return Array.isArray(value) && value.every(isItem);
}

function isCanvasRgbColor(value: unknown): value is CanvasRgbColor {
  return (
    isRecord(value) &&
    isFiniteNumber(value.red) &&
    isFiniteNumber(value.green) &&
    isFiniteNumber(value.blue)
  );
}

function isProjectFrameAlignedInterval(
  value: unknown,
): value is ProjectFrameAlignedInterval {
  return (
    isRecord(value) &&
    isFiniteNumber(value.startFrame) &&
    isFiniteNumber(value.durationFrames)
  );
}

function isCanvasRelativeVisualGeometry(
  value: unknown,
): value is CanvasRelativeVisualGeometry {
  return (
    isRecord(value) &&
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isFiniteNumber(value.widthPercent) &&
    isFiniteNumber(value.heightPercent) &&
    isFiniteNumber(value.rotationDegrees) &&
    isBoolean(value.flipHorizontal) &&
    isBoolean(value.flipVertical) &&
    isFiniteNumber(value.opacityPercent) &&
    (value.fit === "contain" || value.fit === "cover") &&
    isRecord(value.crop) &&
    isFiniteNumber(value.crop.x) &&
    isFiniteNumber(value.crop.y) &&
    isFiniteNumber(value.crop.width) &&
    isFiniteNumber(value.crop.height) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isAudioEnvelopePoint(value: unknown): value is AudioEnvelopePoint {
  return (
    isRecord(value) &&
    isString(value.pointId) &&
    isFiniteNumber(value.timeSeconds) &&
    isFiniteNumber(value.gainPercent)
  );
}

function isAudioClipMixProperties(
  value: unknown,
): value is AudioClipMixProperties {
  return (
    isRecord(value) &&
    isFiniteNumber(value.gainPercent) &&
    isBoolean(value.muted) &&
    isFiniteNumber(value.fadeInSeconds) &&
    isFiniteNumber(value.fadeOutSeconds) &&
    (value.fadeInStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeInStartGainPercent) &&
        value.fadeInStartGainPercent >= 0 &&
        value.fadeInStartGainPercent <= 100)) &&
    (value.fadeInEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeInEndGainPercent) &&
        value.fadeInEndGainPercent >= 0 &&
        value.fadeInEndGainPercent <= 100)) &&
    (value.fadeOutStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutStartGainPercent) &&
        value.fadeOutStartGainPercent >= 0 &&
        value.fadeOutStartGainPercent <= 100)) &&
    (value.fadeOutEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutEndGainPercent) &&
        value.fadeOutEndGainPercent >= 0 &&
        value.fadeOutEndGainPercent <= 100)) &&
    isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
  );
}

function isCaptionVisualProperties(
  value: unknown,
): value is CaptionVisualProperties {
  return (
    isRecord(value) &&
    isString(value.text) &&
    isString(value.fontFamilyId) &&
    isBoolean(value.bold) &&
    isBoolean(value.italic) &&
    isFiniteNumber(value.fontSizePixels) &&
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isCanvasRgbColor(value.textColor) &&
    isCanvasRgbColor(value.backgroundColor) &&
    isFiniteNumber(value.backgroundOpacityPercent) &&
    isFiniteNumber(value.opacityPercent) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isVisualEffectParameters(
  value: unknown,
): value is VisualEffectParameters {
  if (!isRecord(value)) {
    return false;
  }

  switch (value.kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      return isFiniteNumber(value.amountPercent);
    case VisualEffectKind.HueShift:
      return isFiniteNumber(value.degrees);
    case VisualEffectKind.Exposure:
      return isFiniteNumber(value.stops);
    case VisualEffectKind.Gamma:
      return isFiniteNumber(value.gamma);
    case VisualEffectKind.GaussianBlur:
      return isFiniteNumber(value.radiusPixels);
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      return isFiniteNumber(value.strengthPercent);
    case VisualEffectKind.Pixelate:
      return isFiniteNumber(value.blockSizePixels);
    case VisualEffectKind.ChromaKey:
      return (
        isCanvasRgbColor(value.keyColor) &&
        isFiniteNumber(value.tolerancePercent)
      );
    default:
      return false;
  }
}

function isVisualEffectStackEntry(
  value: unknown,
): value is VisualEffectStackEntryEntity {
  return (
    isRecord(value) &&
    isString(value.effectEntryId) &&
    isVisualEffectParameters(value.parameters)
  );
}

function isTimelineTrack(value: unknown): value is TimelineTrackEntity {
  if (
    !isRecord(value) ||
    !isString(value.trackId) ||
    !isString(value.name) ||
    !isBoolean(value.locked) ||
    !isBoolean(value.muted)
  ) {
    return false;
  }

  if (value.kind === "visual") {
    return isBoolean(value.visible);
  }

  if (value.kind === "audio") {
    return (
      isFiniteNumber(value.gainPercent) &&
      isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
    );
  }

  return false;
}

function isTimelineClip(value: unknown): value is TimelineClipEntity {
  if (
    !isRecord(value) ||
    !isString(value.clipId) ||
    !isString(value.trackId) ||
    !isProjectFrameAlignedInterval(value.interval) ||
    (value.groupId !== undefined && !isString(value.groupId))
  ) {
    return false;
  }

  switch (value.kind) {
    case "video":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry) &&
        (value.embeddedAudio === undefined ||
          (isRecord(value.embeddedAudio) &&
            isBoolean(value.embeddedAudio.enabled) &&
            isAudioClipMixProperties(value.embeddedAudio.mix)))
      );
    case "image":
      return (
        isString(value.sourceId) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    case "audio":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isAudioClipMixProperties(value.mix)
      );
    case "caption":
      return (
        isCaptionVisualProperties(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    default:
      return false;
  }
}

function isVisualTransitionKind(
  value: unknown,
): value is VisualTransitionKindType {
  switch (value) {
    case VisualTransitionKind.CrossDissolve:
    case VisualTransitionKind.Pixelate:
    case VisualTransitionKind.FadeThroughBlack:
    case VisualTransitionKind.FadeThroughWhite:
    case VisualTransitionKind.WipeLeft:
    case VisualTransitionKind.WipeRight:
    case VisualTransitionKind.SlideLeft:
    case VisualTransitionKind.SlideRight:
    case VisualTransitionKind.DipToSolidColor:
      return true;
    default:
      return false;
  }
}

function isTimelineTransition(
  value: unknown,
): value is TimelineTransitionEntity {
  return (
    isRecord(value) &&
    isString(value.transitionId) &&
    isString(value.outgoingClipId) &&
    isString(value.incomingClipId) &&
    isVisualTransitionKind(value.kind) &&
    isFiniteNumber(value.durationFrames) &&
    (value.dipColor === undefined || isCanvasRgbColor(value.dipColor))
  );
}

function isProjectComposition(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  return (
    isRecord(value) &&
    isRecord(value.canvas) &&
    value.canvas.width === 1280 &&
    value.canvas.height === 720 &&
    isCanvasRgbColor(value.canvas.backgroundColor) &&
    (value.frameRate === ProjectFrameRate.F24 ||
      value.frameRate === ProjectFrameRate.F25 ||
      value.frameRate === ProjectFrameRate.F30) &&
    isArrayOf(value.tracks, isTimelineTrack) &&
    isArrayOf(value.clips, isTimelineClip) &&
    isArrayOf(value.transitions, isTimelineTransition)
  );
}

function sourceIdsFromComposition(
  composition: ProjectCompositionConsistencyAggregate,
): string[] {
  const sourceIds = new Set<string>();

  for (const clip of composition.clips) {
    if (clip.kind !== "caption") {
      sourceIds.add(clip.sourceId);
    }
  }

  return [...sourceIds];
}

function hasValidFrameInterval(interval: ProjectFrameAlignedInterval): boolean {
  const endFrame = interval.startFrame + interval.durationFrames;
  return (
    Number.isSafeInteger(interval.startFrame) &&
    interval.startFrame >= 0 &&
    Number.isSafeInteger(interval.durationFrames) &&
    interval.durationFrames > 0 &&
    Number.isSafeInteger(endFrame)
  );
}

function parseImportComposition(
  value: unknown,
): ProjectCompositionConsistencyAggregate {
  if (!isProjectComposition(value)) {
    throw new InvalidPortableProjectPackageError();
  }

  if (
    value.tracks.length < minimumTracks ||
    value.tracks.length > maximumTracks ||
    value.clips.length > maximumClips ||
    sourceIdsFromComposition(value).length > maximumDistinctSources
  ) {
    throw new InvalidPortableProjectPackageError();
  }

  const trackKinds = new Map<string, "visual" | "audio">();

  for (const track of value.tracks) {
    if (trackKinds.has(track.trackId)) {
      throw new InvalidPortableProjectPackageError();
    }
    trackKinds.set(track.trackId, track.kind);
  }

  const clipById = new Map<string, TimelineClipEntity>();
  for (const clip of value.clips) {
    if (clipById.has(clip.clipId) || !hasValidFrameInterval(clip.interval)) {
      throw new InvalidPortableProjectPackageError();
    }
    const trackKind = trackKinds.get(clip.trackId);
    const requiredKind = clip.kind === "audio" ? "audio" : "visual";

    if (trackKind !== requiredKind) {
      throw new InvalidPortableProjectPackageError();
    }
    clipById.set(clip.clipId, clip);
  }

  const transitionIds = new Set<string>();
  for (const transition of value.transitions) {
    const outgoingClip = clipById.get(transition.outgoingClipId);
    const incomingClip = clipById.get(transition.incomingClipId);
    if (
      transitionIds.has(transition.transitionId) ||
      !Number.isSafeInteger(transition.durationFrames) ||
      transition.durationFrames <= 0 ||
      outgoingClip === undefined ||
      incomingClip === undefined ||
      outgoingClip.clipId === incomingClip.clipId ||
      outgoingClip.kind === "audio" ||
      incomingClip.kind === "audio" ||
      outgoingClip.trackId !== incomingClip.trackId ||
      outgoingClip.interval.startFrame +
        outgoingClip.interval.durationFrames !==
        incomingClip.interval.startFrame
    ) {
      throw new InvalidPortableProjectPackageError();
    }
    transitionIds.add(transition.transitionId);
  }

  return value;
}

function validateArchiveEntryName(entry: yauzl.Entry): boolean {
  const name = entry.fileName;
  const isDirectory = name.endsWith("/");
  const normalizedName = isDirectory ? name.slice(0, -1) : name;

  if (
    normalizedName.length === 0 ||
    normalizedName.startsWith("/") ||
    normalizedName.startsWith("\\") ||
    normalizedName.includes("\\") ||
    normalizedName.includes("\0") ||
    /^[A-Za-z]:/.test(normalizedName) ||
    normalizedName
      .split("/")
      .some((segment) => segment.length === 0 || segment === "." || segment === "..") ||
    (entry.generalPurposeBitFlag & 0x1) !== 0
  ) {
    return false;
  }

  const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const fileType = mode & 0o170000;

  if (
    fileType === 0o120000 ||
    (mode & 0o111) !== 0 ||
    (!isDirectory &&
      /\.(?:exe|dll|so|dylib|com|bat|cmd|ps1|sh|jar|class|wasm)$/i.test(
        normalizedName,
      ))
  ) {
    return false;
  }

  return true;
}

function inspectZipArchive(
  archivePath: string,
): Promise<ReadonlyMap<string, number>> {
  return new Promise<ReadonlyMap<string, number>>((resolve, reject) => {
    yauzl.open(
      archivePath,
      {
        lazyEntries: true,
        autoClose: false,
        validateEntrySizes: true,
      },
      (openError, zipFile) => {
        if (openError !== null || zipFile === undefined) {
          reject(new InvalidPortableProjectPackageError());
          return;
        }

        const entries = new Map<string, number>();
        const seenNames = new Set<string>();
        let settled = false;

        const fail = (error: Error): void => {
          if (settled) {
            return;
          }

          settled = true;
          zipFile.close();
          reject(error);
        };

        zipFile.on("error", () => {
          fail(new InvalidPortableProjectPackageError());
        });

        zipFile.on("end", () => {
          if (settled) {
            return;
          }

          settled = true;
          zipFile.close();
          resolve(entries);
        });

        zipFile.on("entry", (entry) => {
          if (
            !validateArchiveEntryName(entry) ||
            entry.fileName.endsWith("/") ||
            seenNames.has(entry.fileName) ||
            !Number.isSafeInteger(entry.uncompressedSize) ||
            entry.uncompressedSize < 0
          ) {
            fail(new InvalidPortableProjectPackageError());
            return;
          }

          seenNames.add(entry.fileName);
          entries.set(entry.fileName, entry.uncompressedSize);
          zipFile.readEntry();
        });

        zipFile.readEntry();
      },
    );
  });
}

function openZipArchive(archivePath: string): Promise<yauzl.ZipFile> {
  return new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(
      archivePath,
      {
        lazyEntries: true,
        autoClose: false,
        validateEntrySizes: true,
      },
      (openError, zipFile) => {
        if (openError !== null || zipFile === undefined) {
          reject(new InvalidPortableProjectPackageError());
          return;
        }
        resolve(zipFile);
      },
    );
  });
}

function findZipEntry(
  zipFile: yauzl.ZipFile,
  entryName: string,
): Promise<yauzl.Entry> {
  return new Promise<yauzl.Entry>((resolve, reject) => {
    let settled = false;
    const fail = (): void => {
      if (!settled) {
        settled = true;
        reject(new InvalidPortableProjectPackageError());
      }
    };
    const onError = (): void => fail();
    const onEnd = (): void => fail();

    zipFile.on("error", onError);
    zipFile.on("end", onEnd);
    zipFile.on("entry", (entry) => {
      if (entry.fileName === entryName) {
        settled = true;
        zipFile.removeListener("error", onError);
        zipFile.removeListener("end", onEnd);
        resolve(entry);
        return;
      }
      zipFile.readEntry();
    });
    zipFile.readEntry();
  });
}

async function* readReadableStream(
  stream: Readable,
): AsyncIterable<Uint8Array> {
  const streamEvents = stream as EventEmitter;
  let pendingChunk: unknown;
  let hasPendingChunk = false;
  let ended = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;

  const signal = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };
  const onData = (chunk: unknown): void => {
    stream.pause();
    pendingChunk = chunk;
    hasPendingChunk = true;
    signal();
  };
  const onEnd = (): void => {
    ended = true;
    signal();
  };
  const onError = (error: Error): void => {
    failure = error;
    signal();
  };
  const onClose = (): void => {
    if (!ended && failure === undefined) {
      failure = new InvalidPortableProjectPackageError();
      signal();
    }
  };

  streamEvents.on("data", onData);
  streamEvents.once("end", onEnd);
  streamEvents.once("error", onError);
  streamEvents.once("close", onClose);

  try {
    stream.resume();
    while (true) {
      if (hasPendingChunk) {
        const chunk = pendingChunk;
        pendingChunk = undefined;
        hasPendingChunk = false;
        if (Buffer.isBuffer(chunk)) {
          yield chunk;
        } else if (
          typeof chunk === "object" &&
          chunk !== null &&
          ArrayBuffer.isView(chunk)
        ) {
          yield new Uint8Array(
            chunk.buffer,
            chunk.byteOffset,
            chunk.byteLength,
          );
        } else {
          throw new InvalidPortableProjectPackageError();
        }
        if (!ended && failure === undefined) {
          stream.resume();
        }
        continue;
      }

      if (failure !== undefined) {
        throw failure;
      }
      if (ended) {
        return;
      }

      await new Promise<void>((resolve) => {
        wake = resolve;
        stream.resume();
      });
    }
  } finally {
    streamEvents.removeListener("data", onData);
    streamEvents.removeListener("end", onEnd);
    streamEvents.removeListener("error", onError);
    streamEvents.removeListener("close", onClose);
  }
}

function readArchiveEntry(
  archivePath: string,
  entryName: string,
): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]: async function* () {
      let zipFile: yauzl.ZipFile | undefined;
      let stream: Readable | undefined;

      try {
        zipFile = await openZipArchive(archivePath);
        const entry = await findZipEntry(zipFile, entryName);
        stream = await new Promise<Readable>((resolve, reject) => {
          zipFile?.openReadStream(entry, (readError, readStream) => {
            if (readError !== null || readStream === null) {
              reject(new InvalidPortableProjectPackageError());
              return;
            }
            resolve(readStream);
          });
        });

        for await (const chunk of readReadableStream(stream)) {
          yield chunk;
        }
      } catch {
        throw new InvalidPortableProjectPackageError();
      } finally {
        stream?.destroy();
        zipFile?.close();
      }
    },
  };
}

function hasAsyncIterator(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof
      (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] ===
      "function"
  );
}

async function* streamBytes(
  stream: NodeJS.ReadableStream,
): AsyncIterable<Uint8Array> {
  if (!hasAsyncIterator(stream)) {
    throw new TypeError("The source stream is not asynchronously iterable");
  }

  for await (const chunk of stream) {
    if (Buffer.isBuffer(chunk)) {
      yield chunk;
    } else if (ArrayBuffer.isView(chunk)) {
      yield new Uint8Array(
        chunk.buffer,
        chunk.byteOffset,
        chunk.byteLength,
      );
    } else {
      throw new TypeError("The source stream returned a non-binary chunk");
    }
  }
}

function hasOnlyKeys(
  value: Readonly<Record<string, unknown>>,
  expectedKeys: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === expectedKeys.length &&
    keys.every((key) => expectedKeys.includes(key))
  );
}

function isSafePackageFilename(value: unknown): value is string {
  return (
    isString(value) &&
    value.trim().length > 0 &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0")
  );
}

function portableMediaEntry(packageReference: string): string {
  return `${portableProjectPackageFormat.mediaEntryPrefix}${packageReference}.bin`;
}

async function readEntryBytes(
  bytes: AsyncIterable<Uint8Array>,
  maximumBytes = PORTABLE_PROJECT_PACKAGE_MAXIMUM_BYTES,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let byteSize = 0;

  try {
    for await (const chunk of bytes) {
      byteSize += chunk.byteLength;
      if (!Number.isSafeInteger(byteSize) || byteSize > maximumBytes) {
        throw new InvalidPortableProjectPackageError();
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    throw new InvalidPortableProjectPackageError();
  }

  return Buffer.concat(chunks, byteSize);
}

async function readEntryJson(
  bytes: AsyncIterable<Uint8Array>,
): Promise<unknown> {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await readEntryBytes(bytes),
    );
    return JSON.parse(text) as unknown;
  } catch {
    throw new InvalidPortableProjectPackageError();
  }
}

function buildPortablePackageSerialization(
  input: Parameters<PortableProjectPackageSerializationContract["serialize"]>[0],
): {
  manifest: PortableProjectPackageManifest;
  composition: ProjectCompositionConsistencyAggregate;
} {
  const composition = parseImportComposition(input.revision.composition);
  const sourceIds = sourceIdsFromComposition(composition);
  const revisionSourceIds = [...input.revision.sourceIds];

  if (
    !isString(input.projectName) ||
    input.projectName.trim().length === 0 ||
    new Set(revisionSourceIds).size !== revisionSourceIds.length ||
    revisionSourceIds.length !== sourceIds.length ||
    sourceIds.some((sourceId) => !revisionSourceIds.includes(sourceId)) ||
    input.sourceBytes.size !== revisionSourceIds.length ||
    input.sourceFilenames.size !== revisionSourceIds.length
  ) {
    throw new PortablePackageControllerError(
      404,
      "resource_unavailable",
      "The requested project export inputs are unavailable",
    );
  }

  const sourceMapping = new Map<string, string>();
  const manifestSources: PortableProjectPackageManifest["sources"][number][] =
    [];

  for (const [index, sourceId] of revisionSourceIds.entries()) {
    const filename = input.sourceFilenames.get(sourceId);
    if (
      !input.sourceBytes.has(sourceId) ||
      !isSafePackageFilename(filename)
    ) {
      throw new PortablePackageControllerError(
        404,
        "resource_unavailable",
        "The requested project export inputs are unavailable",
      );
    }

    const packageReference = `source-${index + 1}`;
    sourceMapping.set(sourceId, packageReference);
    manifestSources.push({
      reference: packageReference,
      filename,
      entry: portableMediaEntry(packageReference),
    });
  }

  const serializedComposition = structuredClone(
    composition,
  ) as ProjectCompositionConsistencyAggregate;

  for (const clip of serializedComposition.clips) {
    if (clip.kind === "caption") {
      continue;
    }
    const packageReference = sourceMapping.get(clip.sourceId);
    if (packageReference === undefined) {
      throw new InvalidPortableProjectPackageError();
    }
    clip.sourceId = packageReference;
  }

  return {
    manifest: {
      format: portableProjectPackageFormat.format,
      version: portableProjectPackageFormat.version,
      projectName: input.projectName,
      compositionEntry: portableProjectPackageFormat.compositionEntry,
      sources: manifestSources,
    },
    composition: serializedComposition,
  };
}

async function parsePortableProjectPackageEntries(
  entries: ReadonlyMap<string, AsyncIterable<Uint8Array>>,
): Promise<{
  projectName: string;
  composition: ProjectCompositionConsistencyAggregate;
  sources: readonly {
    packageReference: string;
    filename: string;
    originalBytes: AsyncIterable<Uint8Array>;
  }[];
}> {
  const manifestBytes = entries.get(portableProjectPackageFormat.manifestEntry);
  if (manifestBytes === undefined) {
    throw new InvalidPortableProjectPackageError();
  }

  const rawManifest = await readEntryJson(manifestBytes);
  if (
    !isRecord(rawManifest) ||
    !hasOnlyKeys(rawManifest, [
      "format",
      "version",
      "projectName",
      "compositionEntry",
      "sources",
    ]) ||
    rawManifest.format !== portableProjectPackageFormat.format ||
    rawManifest.version !== portableProjectPackageFormat.version ||
    !isString(rawManifest.projectName) ||
    rawManifest.projectName.trim().length === 0 ||
    rawManifest.compositionEntry !== portableProjectPackageFormat.compositionEntry ||
    !Array.isArray(rawManifest.sources) ||
    rawManifest.sources.length > maximumDistinctSources
  ) {
    throw new InvalidPortableProjectPackageError();
  }

  const manifestSources: PortableProjectPackageManifest["sources"][number][] =
    [];
  const sourceReferences = new Set<string>();
  for (const rawSource of rawManifest.sources) {
    if (
      !isRecord(rawSource) ||
      !hasOnlyKeys(rawSource, ["reference", "filename", "entry"]) ||
      !isString(rawSource.reference) ||
      !/^source-[1-9][0-9]*$/.test(rawSource.reference) ||
      sourceReferences.has(rawSource.reference) ||
      !isSafePackageFilename(rawSource.filename) ||
      rawSource.entry !== portableMediaEntry(rawSource.reference)
    ) {
      throw new InvalidPortableProjectPackageError();
    }

    sourceReferences.add(rawSource.reference);
    manifestSources.push({
      reference: rawSource.reference,
      filename: rawSource.filename,
      entry: rawSource.entry,
    });
  }

  const expectedEntries = new Set([
    portableProjectPackageFormat.manifestEntry,
    portableProjectPackageFormat.compositionEntry,
    ...manifestSources.map((source) => source.entry),
  ]);
  if (
    expectedEntries.size !== entries.size ||
    [...entries.keys()].some((entryName) => !expectedEntries.has(entryName))
  ) {
    throw new InvalidPortableProjectPackageError();
  }

  const compositionBytes = entries.get(
    portableProjectPackageFormat.compositionEntry,
  );
  if (compositionBytes === undefined) {
    throw new InvalidPortableProjectPackageError();
  }
  const composition = parseImportComposition(
    await readEntryJson(compositionBytes),
  );
  const compositionSourceIds = sourceIdsFromComposition(composition);
  if (
    compositionSourceIds.length !== manifestSources.length ||
    compositionSourceIds.some((sourceId) => !sourceReferences.has(sourceId))
  ) {
    throw new InvalidPortableProjectPackageError();
  }

  return {
    projectName: rawManifest.projectName,
    composition,
    sources: manifestSources.map((source) => {
      const originalBytes = entries.get(source.entry);
      if (originalBytes === undefined) {
        throw new InvalidPortableProjectPackageError();
      }
      return {
        packageReference: source.reference,
        filename: source.filename,
        originalBytes,
      };
    }),
  };
}

async function serializePortableProjectPackage(
  input: Parameters<PortableProjectPackageSerializationContract["serialize"]>[0],
): Promise<AsyncIterable<Uint8Array>> {
  const { manifest, composition } = buildPortablePackageSerialization(input);
  const archive = archiver("zip", { zlib: { level: 9 } });
  const output = new PassThrough();
  archive.on("error", (error: Error) => output.destroy(error));
  archive.pipe(output);
  archive.append(JSON.stringify(manifest), {
    name: portableProjectPackageFormat.manifestEntry,
  });
  archive.append(JSON.stringify(composition), {
    name: portableProjectPackageFormat.compositionEntry,
  });

  for (const [index, sourceId] of input.revision.sourceIds.entries()) {
    const originalBytes = input.sourceBytes.get(sourceId);
    const source = manifest.sources[index];
    if (originalBytes === undefined || source === undefined) {
      throw new InvalidPortableProjectPackageError();
    }
    archive.append(Readable.from(originalBytes), { name: source.entry });
  }

  void archive.finalize().catch((error: unknown) => {
    output.destroy(
      error instanceof Error ? error : new Error("Package archive failed"),
    );
  });
  return streamBytes(output);
}

export const portableProjectPackageSerializationContract: PortableProjectPackageSerializationContract = {
  parse: parsePortableProjectPackageEntries,
  serialize: serializePortableProjectPackage,
};

function readProtectedOperationFailure(
  error: unknown,
): { statusCode: number; body: HttpErrorTransportBody } | undefined {
  if (
    !isRecord(error) ||
    typeof error.statusCode !== "number" ||
    !Number.isInteger(error.statusCode) ||
    !isRecord(error.transportBody) ||
    !isString(error.transportBody.code) ||
    !isString(error.transportBody.message) ||
    !isString(error.transportBody.correlationId)
  ) {
    return undefined;
  }

  return {
    statusCode: error.statusCode,
    body: {
      code: error.transportBody.code,
      message: error.transportBody.message,
      correlationId: error.transportBody.correlationId,
    },
  };
}

export class PortableProjectPackageController {
  constructor(
    private readonly authenticationProducer: AuthenticationProducer,
    private readonly protectedOperationExecutionController: ProtectedOperationExecutionController,
    private readonly requestCorrelationHook: FastifyRequestCorrelationHook,
    private readonly projectOwnershipAndImmutableRevisionHistoryDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    private readonly mediaAssetValidationController: MediaAssetValidationController,
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
    private readonly accountOwnedContentRetrievalController: AccountOwnedContentRetrievalController,
    private readonly portableProjectPackageLifecycleDataAccessManager: PortableProjectPackageLifecycleDataAccessManager,
    private readonly durableMediaStorage: DurableMediaStorage,
  ) {}

  // 
  async readPackageStream(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    this.requestCorrelationHook.attachRequestCorrelation(request, reply);

    try {
      const principal =
        await this.authenticationProducer.resolveRequestPrincipal(request);

      await this.protectedOperationExecutionController.executeProtectedOperation(
        request,
        principal,
        "import_project_package",
        principal.accountId,
        async (authenticatedPrincipal) => {
          let upload: MultipartFile | undefined;

          try {
            upload = await request.file({
              limits: {
                files: 1,
                fileSize: PORTABLE_PROJECT_PACKAGE_MAXIMUM_BYTES,
              },
            });
          } catch (error: unknown) {
            await this.handlePackageReadFailure(
              reply,
              isRecord(error) && error.code === "FST_REQ_FILE_TOO_LARGE"
                ? new PackageSizeLimitError()
                : new PackageInputReadError(),
              request.id,
            );
            return;
          }

          if (upload === undefined) {
            await this.rejectInvalidPackage(
              reply,
              "invalid_package",
              "A portable project package is required",
              request.id,
            );
            return;
          }

          if (upload.fieldname !== "package") {
            try {
              for await (const chunk of upload.file) {
                void chunk;
              }
            } catch {
              await this.handlePackageReadFailure(
                reply,
                new PackageInputReadError(),
                request.id,
              );
              return;
            }
            await this.rejectInvalidPackage(
              reply,
              "invalid_package",
              "A portable project package file part is required",
              request.id,
            );
            return;
          }

          const directory = await mkdtemp(join(tmpdir(), "reelflow-package-"));
          const archivePath = join(directory, "package.zip");

          try {
            try {
              await pipeline(
                upload.file,
                createWriteStream(archivePath, {
                  flags: "wx",
                  mode: 0o600,
                }),
              );
            } catch {
              throw upload.file.truncated
                ? new PackageSizeLimitError()
                : new PackageInputReadError();
            }

            if (upload.file.truncated) {
              throw new PackageSizeLimitError();
            }

            const packageContent = await this.validatePackageContents(
              archivePath,
            );
            const metadata = await this.validateEmbeddedMedia(packageContent);
            await this.immutableSourceMediaStorageDataAccessManager.checkImportQuota(
              authenticatedPrincipal.accountId,
              packageContent.sources.reduce(
                (total, source) => total + source.byteSize,
                0,
              ),
            );
            const remapped = this.remapSourceReferences({
              composition: packageContent.composition,
              sourceReferences: packageContent.sources.map(
                (source) => source.packageReference,
              ),
            });
            const sourcesToStage: EmbeddedSourceInput[] =
              packageContent.sources.map((source) => {
                const sourceId = remapped.mapping.get(
                  source.packageReference,
                );
                if (sourceId === undefined) {
                  throw new InvalidPortableProjectPackageError();
                }
                return {
                  sourceId,
                  filename: source.filename,
                  byteSize: source.byteSize,
                  originalBytes: source.originalBytes,
                };
              });
            const stagedSources = await this.stageImportedSources(
              sourcesToStage,
            );

            try {
              const sourceMetadata: ImportedSourceInput[] =
                stagedSources.map((staged, index) => {
                  const packageSource = packageContent.sources[index];
                  const validatedMetadata = metadata[index];
                  if (
                    packageSource === undefined ||
                    validatedMetadata === undefined
                  ) {
                    throw new InvalidPortableProjectPackageError();
                  }
                  return {
                    ...staged,
                    filename: packageSource.filename,
                    metadata: validatedMetadata,
                  };
                });
              const importedProject = await this.commitImportedProject(
                authenticatedPrincipal,
                {
                  name: packageContent.projectName,
                  composition: remapped.composition,
                  sources: sourceMetadata,
                },
              );
              reply.code(201).send(importedProject);
            } catch (error: unknown) {
              await this.compensateFailedImport(stagedSources);
              throw error;
            }
          } catch (error: unknown) {
            await this.handlePackageReadFailure(reply, error, request.id);
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        },
      );
    } catch (error: unknown) {
      await this.respondOperationFailure(reply, error, request.id);
    }
  }

  // 
  async handlePackageReadFailure(
    reply: FastifyReply,
    error: unknown,
    correlationId: string,
  ): Promise<void> {
    if (error instanceof PackageSizeLimitError) {
      this.sendError(
        reply,
        413,
        "package_too_large",
        "The portable project package exceeds the upload size limit",
        correlationId,
      );
      return;
    }

    if (error instanceof SourceFileSizeLimitError) {
      this.sendError(
        reply,
        413,
        "source_too_large",
        "An embedded source exceeds the 50 MiB source limit",
        correlationId,
      );
      return;
    }

    if (error instanceof SourceQuotaExceededError) {
      this.sendError(
        reply,
        429,
        "source_quota_exceeded",
        "The account's committed source-media quota is full",
        correlationId,
      );
      return;
    }

    if (error instanceof InvalidPortableProjectPackageError) {
      await this.rejectInvalidPackage(
        reply,
        "invalid_package",
        "The portable project package is corrupt or invalid",
        correlationId,
      );
      return;
    }

    if (error instanceof PackageInputReadError) {
      this.sendError(
        reply,
        422,
        "package_read_failed",
        "The submitted portable project package could not be read",
        correlationId,
      );
      return;
    }

    if (error instanceof InvalidMediaInputError) {
      await this.rejectInvalidMedia(
        reply,
        422,
        "invalid_media",
        "An embedded source is corrupt, unsupported, or invalid",
        correlationId,
      );
      return;
    }

    this.sendError(
      reply,
      500,
      "package_read_failed",
      "The portable project package could not be processed",
      correlationId,
    );
  }

  // 
  async rejectInvalidPackage(
    reply: FastifyReply,
    code: string,
    message: string,
    correlationId: string,
  ): Promise<void> {
    this.sendError(reply, 422, code, message, correlationId);
  }

  //
  async validateEmbeddedMedia(
    packageContent: unknown,
  ): Promise<SourceMediaMetadata[]> {
    if (
      !isRecord(packageContent) ||
      !isString(packageContent.projectName) ||
      !isProjectComposition(packageContent.composition) ||
      !Array.isArray(packageContent.sources)
    ) {
      throw new InvalidPortableProjectPackageError();
    }

    const sources: PortablePackageSource[] = [];
    for (const value of packageContent.sources) {
      if (
        !isRecord(value) ||
        !isString(value.packageReference) ||
        !isSafePackageFilename(value.filename) ||
        !isString(value.entry) ||
        !isFiniteNumber(value.byteSize) ||
        !Number.isSafeInteger(value.byteSize) ||
        value.byteSize < 0 ||
        !hasAsyncIterator(value.originalBytes)
      ) {
        throw new InvalidPortableProjectPackageError();
      }
      sources.push(value as unknown as PortablePackageSource);
    }

    const metadata: SourceMediaMetadata[] = [];
    for (const source of sources) {
      try {
        metadata.push(
          await this.mediaAssetValidationController.probeAndValidateMedia({
            filename: source.filename,
            byteSize: source.byteSize,
            bytes: source.originalBytes,
          }),
        );
      } catch (error: unknown) {
        if (error instanceof TypeError) {
          throw new InvalidPortableProjectPackageError();
        }
        throw error;
      }
    }
    return metadata;
  }

  // 
  async rejectInvalidMedia(
    reply: FastifyReply,
    status: 413 | 422 | 429,
    code: string,
    message: string,
    correlationId: string,
  ): Promise<void> {
    this.sendError(reply, status, code, message, correlationId);
  }

  // 
  remapSourceReferences(packageContent: {
    composition: ProjectCompositionConsistencyAggregate;
    sourceReferences: readonly string[];
  }): RemappedPackageSources {
    const composition = parseImportComposition(packageContent.composition);
    const compositionSourceIds = sourceIdsFromComposition(composition);
    const references = [...packageContent.sourceReferences];

    if (
      references.some((reference) => !isString(reference)) ||
      new Set(references).size !== references.length ||
      references.length !== compositionSourceIds.length ||
      compositionSourceIds.some((sourceId) => !references.includes(sourceId))
    ) {
      throw new InvalidPortableProjectPackageError();
    }

    const mapping = new Map<string, string>();

    for (const packageReference of references) {
      mapping.set(packageReference, randomUUID());
    }

    const remappedComposition =
      structuredClone(composition) as ProjectCompositionConsistencyAggregate;

    for (const clip of remappedComposition.clips) {
      if (clip.kind === "caption") {
        continue;
      }

      const remappedSourceId = mapping.get(clip.sourceId);

      if (remappedSourceId === undefined) {
        throw new InvalidPortableProjectPackageError();
      }

      clip.sourceId = remappedSourceId;
    }

    const sourceIds = this.validateRemappedReferences(
      remappedComposition,
      mapping,
    );

    return {
      composition: remappedComposition,
      sourceIds,
      mapping,
    };
  }

  // 
  validateRemappedReferences(
    composition: ProjectCompositionConsistencyAggregate,
    mapping: ReadonlyMap<string, string>,
  ): string[] {
    const validatedComposition = parseImportComposition(composition);
    const mappedSourceIds = [...mapping.values()];
    const uniqueMappedSourceIds = new Set(mappedSourceIds);
    const compositionSourceIds = sourceIdsFromComposition(validatedComposition);
    const compositionSourceSet = new Set(compositionSourceIds);

    if (
      uniqueMappedSourceIds.size !== mappedSourceIds.length ||
      mappedSourceIds.length !== compositionSourceIds.length ||
      mappedSourceIds.some((sourceId) => !compositionSourceSet.has(sourceId)) ||
      compositionSourceIds.some((sourceId) => !uniqueMappedSourceIds.has(sourceId))
    ) {
      throw new InvalidPortableProjectPackageError();
    }

    return mappedSourceIds;
  }

  //
  async stageImportedSources(
    sources: readonly EmbeddedSourceInput[],
  ): Promise<StagedImportedSource[]> {
    if (sources.length === 0) {
      return [];
    }

    const stagedSources: StagedImportedSource[] = [];

    try {
      for (const source of sources) {
        const hash = createHash("sha256");
        const measurement: SourceByteMeasurement = { byteSize: 0 };
        try {
          const storageObjectId =
            await this.immutableSourceMediaStorageDataAccessManager.stageImportedSourceBytes(
              source.sourceId,
              measureAndHashSourceBytes(
                source.originalBytes,
                hash,
                measurement,
              ),
            );
          if (measurement.byteSize !== source.byteSize) {
            await this.immutableSourceMediaStorageDataAccessManager.discardImportedSourceBytes(
              source.sourceId,
            );
            throw new InvalidPortableProjectPackageError();
          }
          stagedSources.push({
            sourceId: source.sourceId,
            storageObjectId,
            byteSize: measurement.byteSize,
            sha256Hex: hash.digest("hex"),
          });
        } catch (error: unknown) {
          await this.immutableSourceMediaStorageDataAccessManager.discardImportedSourceBytes(
            source.sourceId,
          );
          throw error;
        }
      }
    } catch (error: unknown) {
      await this.cleanupStagedSources(stagedSources);
      throw error;
    }

    return stagedSources;
  }

  // 
  async cleanupStagedSources(
    objects: readonly StagedImportedSource[],
  ): Promise<void> {
    for (const object of objects) {
      await this.immutableSourceMediaStorageDataAccessManager.discardImportedSourceBytes(
        object.sourceId,
      );
    }
  }

  //
  async commitImportedProject(
    principal: AuthenticatedRequestPrincipal,
    input: {
      name: string;
      composition: ProjectCompositionConsistencyAggregate;
      sources: readonly ImportedSourceInput[];
    },
  ): Promise<PortableProjectImportTransportResponse> {
    const stagedObjects: StagedImportedSource[] = input.sources.map(
      ({ sourceId, storageObjectId, byteSize, sha256Hex }) => ({
        sourceId,
        storageObjectId,
        byteSize,
        sha256Hex,
      }),
    );
    let composition: ProjectCompositionConsistencyAggregate;

    try {
      composition = parseImportComposition(input.composition);
    } catch (error: unknown) {
      await this.cleanupStagedSources(stagedObjects);
      throw error;
    }

    const sourceIds = sourceIdsFromComposition(composition);
    const suppliedSourceIds = input.sources.map((source) => source.sourceId);

    if (
      new Set(suppliedSourceIds).size !== suppliedSourceIds.length ||
      suppliedSourceIds.length !== sourceIds.length ||
      sourceIds.some((sourceId) => !suppliedSourceIds.includes(sourceId))
    ) {
      await this.cleanupStagedSources(stagedObjects);
      throw new InvalidPortableProjectPackageError();
    }

    const projectId = randomUUID();
    const revisionId = randomUUID();
    const createdAtUtc = new Date().toISOString();

    const project: PersonalProjectEntity = {
      projectId,
      ownerAccountId: principal.accountId,
      name: input.name,
      currentRevisionId: revisionId,
      modifiedAtUtc: createdAtUtc,
    };

    const revision: ImmutableProjectRevisionEntity = {
      revisionId,
      projectId,
      revisionNumber: 1,
      createdAtUtc,
      composition,
      sourceIds,
    };

    if (input.sources.length === 0) {
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.createImportedProject(
        project,
        revision,
      );
    } else {
      const sources: OwnedSourceMediaEntity[] = input.sources.map((source) => ({
        sourceId: source.sourceId,
        ownerAccountId: principal.accountId,
        filename: source.filename,
        byteSize: source.byteSize,
        sha256Hex: source.sha256Hex,
        metadata: source.metadata,
        storageObjectId: source.storageObjectId,
      }));

      try {
        for (const source of sources) {
          await this.immutableSourceMediaStorageDataAccessManager.finalizeImportedSourceBytes(
            source.sourceId,
          );
        }

        await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.commitImportedProjectWithSources(
          { sources, project, revision },
        );
      } catch (error: unknown) {
        await this.cleanupStagedSources(stagedObjects);
        throw error;
      }
    }

    return this.confirmImportedProject(projectId, revisionId, sourceIds);
  }

  // 
  async compensateFailedImport(
    objects: readonly StagedImportedSource[],
  ): Promise<void> {
    await this.cleanupStagedSources(objects);
  }

  // 
  confirmImportedProject(
    projectId: string,
    revisionId: string,
    sourceIds: readonly string[],
  ): PortableProjectImportTransportResponse {
    return {
      project_id: projectId,
      revision_id: revisionId,
      source_ids: [...sourceIds],
    };
  }

  // 
  async downloadPackage(
    request: FastifyRequest<{ Params: { package_id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    this.requestCorrelationHook.attachRequestCorrelation(request, reply);

    try {
      const packageId = request.params.package_id;
      const principal =
        await this.authenticationProducer.resolveRequestPrincipal(request);
      await this.protectedOperationExecutionController.executeProtectedOperation(
        request,
        principal,
        "download_project_package",
        packageId,
        async (authenticatedPrincipal) => {
          const packageRecord: PortableProjectPackageEntity =
            await this.portableProjectPackageLifecycleDataAccessManager.readCommittedPackage(
              authenticatedPrincipal.accountId,
              packageId,
            );
          const packageStream = await this.durableMediaStorage.readObject(
            packageRecord.storageObjectId,
          );
          const encodedFilename = encodeURIComponent(
            sanitizeDownloadFilename(packageRecord.suggestedFilename, "project.zip"),
          ).replace(/['()*]/g, (character) =>
            `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
          );

          reply
            .type("application/zip")
            .header(
              "Content-Disposition",
              `attachment; filename*=UTF-8''${encodedFilename}`,
            )
            .send(packageStream);
        },
      );
    } catch (error: unknown) {
      await this.respondOperationFailure(reply, error, request.id);
    }
  }

  // 
  async exportProject(
    request: FastifyRequest<{
      Params: { project_id: string };
      Body: PortableProjectExportTransportRequest;
    }>,
    reply: FastifyReply,
  ): Promise<void> {
    this.requestCorrelationHook.attachRequestCorrelation(request, reply);

    const projectId = request.params.project_id;
    const rawBody: unknown = request.body;

    if (
      !isString(projectId) ||
      !isRecord(rawBody) ||
      !isString(rawBody.revision_id)
    ) {
      this.sendError(
        reply,
        422,
        "invalid_export_request",
        "A project and saved revision identity are required",
        request.id,
      );
      return;
    }

    const revisionId = rawBody.revision_id;

    try {
      const principal =
        await this.authenticationProducer.resolveRequestPrincipal(request);

      await this.protectedOperationExecutionController.executeProtectedOperation(
        request,
        principal,
        "export_project_package",
        projectId,
        async (authorizedPrincipal) => {
          const savedProject =
            await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readCurrentRevisionAndSourceReferences(
              authorizedPrincipal.accountId,
              projectId,
            );

          if (
            savedProject === null ||
            savedProject.project.projectId !== projectId
          ) {
            throw new PortablePackageControllerError(
              404,
              "resource_unavailable",
              "The requested project is unavailable",
            );
          }

          if (savedProject.revision.revisionId !== revisionId) {
            throw new PortablePackageControllerError(
              409,
              "revision_unavailable",
              "The requested saved revision is no longer current",
            );
          }

          const authorizedSources: AuthorizedExportSource[] =
            await this.accountOwnedContentRetrievalController.readAuthorizedExportSources(
              authorizedPrincipal,
              [...savedProject.revision.sourceIds],
            );
          const sourceBytes = new Map<
            string,
            AsyncIterable<Uint8Array>
          >();
          const sourceFilenames = new Map<string, string>();

          for (const authorizedSource of authorizedSources) {
            if (
              authorizedSource.sourceId !==
                authorizedSource.source.sourceId ||
              sourceBytes.has(authorizedSource.sourceId)
            ) {
              throw new PortablePackageControllerError(
                404,
                "resource_unavailable",
                "The requested project export inputs are unavailable",
              );
            }

            sourceBytes.set(
              authorizedSource.sourceId,
              streamBytes(authorizedSource.bytes),
            );
            sourceFilenames.set(
              authorizedSource.sourceId,
              authorizedSource.source.filename,
            );
          }

          this.validateAssemblyInputs(
            savedProject.revision,
            sourceBytes,
            sourceFilenames,
          );

          const assembled =
            await this.assemblePortableProjectPackage(
              savedProject.project.name,
              savedProject.revision,
              sourceBytes,
              sourceFilenames,
            );
          const suggestedFilename = this.deriveSuggestedFilename(
            savedProject.project.name,
          );
          const committedPackage =
            await this.portableProjectPackageLifecycleDataAccessManager.persistCompletedPackage(
              {
                ownerAccountId: authorizedPrincipal.accountId,
                revisionId: savedProject.revision.revisionId,
                suggestedFilename,
                bytes: assembled.bytes,
              },
            );

          const response: PortableProjectExportTransportResponse = {
            package_id: committedPackage.packageId,
            revision_id: committedPackage.revisionId,
            suggested_filename: committedPackage.suggestedFilename,
            mime_type: "application/zip",
          };

          reply.code(201).send(response);
        },
      );
    } catch (error: unknown) {
      await this.respondOperationFailure(reply, error, request.id);
    }
  }

  //
  async assemblePortableProjectPackage(
    projectName: string,
    revision: ImmutableProjectRevisionEntity,
    sourceBytes: ReadonlyMap<string, AsyncIterable<Uint8Array>>,
    sourceFilenames: ReadonlyMap<string, string>,
  ): Promise<{
    bytes: AsyncIterable<Uint8Array>;
    manifest: Readonly<Record<string, unknown>>;
  }> {
    this.validateAssemblyInputs(revision, sourceBytes, sourceFilenames);
    const serializationInput = {
      projectName,
      revision,
      sourceBytes,
      sourceFilenames,
    };
    const built = buildPortablePackageSerialization(serializationInput);
    const bytes = await portableProjectPackageSerializationContract.serialize(
      serializationInput,
    );
    return {
      bytes,
      manifest: built.manifest,
    };
  }

  // 
  validateAssemblyInputs(
    revision: ImmutableProjectRevisionEntity,
    sourceBytes: ReadonlyMap<string, AsyncIterable<Uint8Array>>,
    sourceFilenames: ReadonlyMap<string, string>,
  ): void {
    const composition = parseImportComposition(revision.composition);
    const compositionSourceIds = sourceIdsFromComposition(composition);
    const requiredSourceIds = new Set(revision.sourceIds);

    if (
      requiredSourceIds.size !== revision.sourceIds.length ||
      requiredSourceIds.size !== sourceBytes.size ||
      requiredSourceIds.size !== sourceFilenames.size ||
      requiredSourceIds.size !== compositionSourceIds.length ||
      compositionSourceIds.some((sourceId) => !requiredSourceIds.has(sourceId))
    ) {
      throw new PortablePackageControllerError(
        404,
        "resource_unavailable",
        "The requested project export inputs are unavailable",
      );
    }

    for (const sourceId of requiredSourceIds) {
      if (
        !sourceBytes.has(sourceId) ||
        !sourceFilenames.has(sourceId) ||
        !isSafePackageFilename(sourceFilenames.get(sourceId))
      ) {
        throw new PortablePackageControllerError(
          404,
          "resource_unavailable",
          "The requested project export inputs are unavailable",
        );
      }
    }
  }

  // 
  deriveSuggestedFilename(savedProjectName: string): string {
    return sanitizeDownloadFilename(`${savedProjectName}.zip`, "project.zip");
  }

  private async validatePackageContents(
    archivePath: string,
  ): Promise<ValidatedPortablePackage> {
    const archiveEntries = await inspectZipArchive(archivePath);

    if (archiveEntries.size === 0) {
      throw new InvalidPortableProjectPackageError();
    }

    let uncompressedBytes = 0;
    const entries = new Map<string, AsyncIterable<Uint8Array>>();
    for (const [entryName, byteSize] of archiveEntries) {
      uncompressedBytes += byteSize;
      if (
        !Number.isSafeInteger(uncompressedBytes) ||
        uncompressedBytes > PORTABLE_PROJECT_PACKAGE_MAXIMUM_BYTES
      ) {
        throw new InvalidPortableProjectPackageError();
      }
      entries.set(entryName, readArchiveEntry(archivePath, entryName));
    }

    const parsed = await portableProjectPackageSerializationContract.parse(
      entries,
    );
    const sources: PortablePackageSource[] = parsed.sources.map((source) => {
      const entry = portableMediaEntry(source.packageReference);
      const byteSize = archiveEntries.get(entry);
      if (byteSize === undefined) {
        throw new InvalidPortableProjectPackageError();
      }
      if (byteSize > maximumPortableSourceBytes) {
        throw new SourceFileSizeLimitError();
      }
      return {
        ...source,
        entry,
        byteSize,
      };
    });

    return {
      projectName: parsed.projectName,
      composition: parsed.composition,
      sources,
    };
  }

  private sendError(
    reply: FastifyReply,
    statusCode: number,
    code: string,
    message: string,
    correlationId: string,
  ): void {
    const body: HttpErrorTransportBody = {
      code,
      message,
      correlationId,
    };

    reply.code(statusCode).send(body);
  }

  private async respondOperationFailure(
    reply: FastifyReply,
    error: unknown,
    correlationId: string,
  ): Promise<void> {
    if (error instanceof PortablePackageControllerError) {
      this.sendError(
        reply,
        error.statusCode,
        error.code,
        error.safeMessage,
        correlationId,
      );
      return;
    }

    if (error instanceof SourceFileSizeLimitError) {
      this.sendError(
        reply,
        413,
        "source_too_large",
        "An embedded source exceeds the 50 MiB source limit",
        correlationId,
      );
      return;
    }

    if (error instanceof SourceQuotaExceededError) {
      this.sendError(
        reply,
        429,
        "source_quota_exceeded",
        "The account's committed source-media quota is full",
        correlationId,
      );
      return;
    }

    const protectedFailure = readProtectedOperationFailure(error);

    if (protectedFailure !== undefined) {
      reply.code(protectedFailure.statusCode).send(protectedFailure.body);
      return;
    }

    if (
      error instanceof Error &&
      error.name === "UnauthenticatedRequestError"
    ) {
      this.sendError(
        reply,
        401,
        "unauthenticated",
        "Authentication required",
        correlationId,
      );
      return;
    }

    this.sendError(
      reply,
      500,
      "package_operation_failed",
      "The portable project package operation could not be completed",
      correlationId,
    );
  }
}

// 
