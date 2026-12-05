import { spawn } from "node:child_process";
import { sanitizeDownloadFilename } from "../../../../shared/download-filename";
import { Buffer } from "node:buffer";
import { createHash, randomUUID, type Hash } from "node:crypto";
import { open, mkdtemp, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

import type { MultipartFile } from "@fastify/multipart";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { RuntimeConfig } from "../../config/runtimeConfig";
import { SOURCE_MEDIA_UPLOAD_FILE_PART_NAME } from "../../contracts/transport/routes/media";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type {
  SourceMediaUploadTransportResponse,
} from "../../contracts/transport/media";
import type {
  OwnedSourceMediaEntity,
  SourceMediaMetadata,
} from "../../domain/media";
import { SourceMediaKind } from "../../domain/media";
import type { ProtectedOperation } from "../../security/accessControl";
import { AuthenticationProducer } from "../../authentication/authentication-producer";
import {
  ImmutableSourceMediaStorageDataAccessManager,
  SourceFileSizeLimitError,
  SourceQuotaExceededError,
} from "../../data-access/immutable-source-media-storage-data-access-manager";
import { ProtectedOperationExecutionController } from "../protected-operation-execution-controller";
import { DurableMediaStorage } from "../../storage/durable-media-storage";
import { mediaFileInputArguments, withMediaFileDescriptors } from "../../storage/media-file-input";

const maximumSourceBytes = 50 * 1024 * 1024;

export class InvalidMediaInputError extends Error {
  constructor() {
    super("The media file is corrupt, unsupported, or invalid");
    this.name = "InvalidMediaInputError";
  }
}

class MediaToolExitError extends Error {
  constructor() {
    super("Media inspection or decoding failed");
    this.name = "MediaToolExitError";
  }
}

async function readUtf8Output(stream: Readable): Promise<string> {
  const chunks: string[] = [];

  for await (const rawChunk of stream) {
    const chunk: unknown = rawChunk;
    if (typeof chunk === "string") {
      chunks.push(chunk);
    } else if (Buffer.isBuffer(chunk)) {
      chunks.push(chunk.toString("utf8"));
    } else if (
      typeof chunk === "object" &&
      chunk !== null &&
      chunk instanceof Uint8Array
    ) {
      chunks.push(Buffer.from(chunk).toString("utf8"));
    } else {
      throw new TypeError("The media tool returned non-text output.");
    }
  }

  return chunks.join("");
}

interface ProbeDocument {
  streams: Array<Record<string, unknown>>;
  format: Record<string, unknown>;
}

interface UploadMeasurement {
  byteSize: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseProbeDocument(output: string): ProbeDocument {
  let parsed: unknown;

  try {
    parsed = JSON.parse(output);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new InvalidMediaInputError();
    }
    throw error;
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.streams) || !isRecord(parsed.format)) {
    throw new InvalidMediaInputError();
  }

  const streams: Array<Record<string, unknown>> = [];
  for (const stream of parsed.streams) {
    if (!isRecord(stream)) {
      throw new InvalidMediaInputError();
    }
    streams.push(stream);
  }

  return { streams, format: parsed.format };
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return undefined;
}

function parseFrameRate(value: unknown): number | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const separator = value.indexOf("/");
  if (separator === -1) {
    return parseFiniteNumber(value);
  }

  const numerator = parseFiniteNumber(value.slice(0, separator));
  const denominator = parseFiniteNumber(value.slice(separator + 1));

  if (numerator === undefined || denominator === undefined || denominator === 0) {
    return undefined;
  }

  return numerator / denominator;
}

function mediaFormatNames(format: Record<string, unknown>): string[] {
  if (typeof format.format_name !== "string") {
    throw new InvalidMediaInputError();
  }

  return format.format_name.split(",");
}

function isMp4Container(
  format: Record<string, unknown>,
  formatNames: string[],
): boolean {
  const tags = isRecord(format.tags) ? format.tags : undefined;
  const brand = tags?.major_brand;

  if (typeof brand !== "string" || !formatNames.includes("mov")) {
    return false;
  }

  const normalizedBrand = brand.trim();
  return (
    normalizedBrand.startsWith("isom") ||
    normalizedBrand.startsWith("iso") ||
    normalizedBrand.startsWith("mp4") ||
    normalizedBrand.startsWith("M4A") ||
    normalizedBrand.startsWith("M4V") ||
    normalizedBrand.startsWith("avc1")
  );
}

function isImageStream(
  stream: Record<string, unknown>,
  format: Record<string, unknown>,
  formatNames: readonly string[],
): boolean {
  const disposition = isRecord(stream.disposition) ? stream.disposition : {};
  const tags = isRecord(format.tags) ? format.tags : {};
  return disposition.still_image === 1 ||
    (formatNames.includes("gif") && parseFiniteNumber(stream.nb_frames) === 1) ||
    ((tags.major_brand === "avif" || tags.major_brand === "heic" ||
      tags.major_brand === "heix" || tags.major_brand === "mif1") &&
      parseFiniteNumber(stream.nb_frames) === 1) ||
    formatNames.some((name) =>
      name === "image2" || name === "image2pipe" || name.endsWith("_pipe"),
    );
}

function isPrimaryVideo(stream: Record<string, unknown>): boolean {
  const disposition = isRecord(stream.disposition) ? stream.disposition : {};
  return stream.codec_type === "video" &&
    disposition.attached_pic !== 1 && disposition.timed_thumbnails !== 1;
}

function positiveValue(value: unknown): number | undefined {
  const parsed = parseFiniteNumber(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function decodedDuration(progress: string): number | undefined {
  const timestamps = [...progress.matchAll(/^out_time_us=(\d+)$/gm)];
  const last = timestamps.at(-1);
  return last === undefined ? undefined : positiveValue(Number(last[1]) / 1_000_000);
}

function mediaDuration(
  stream: Record<string, unknown>,
  format: Record<string, unknown>,
  progress: string,
): number {
  const duration = positiveValue(stream.duration) ?? positiveValue(format.duration) ??
    decodedDuration(progress);
  if (duration === undefined) {
    throw new InvalidMediaInputError();
  }
  return duration;
}

function positiveInteger(value: unknown): number {
  const parsed = positiveValue(value);
  if (parsed === undefined || !Number.isSafeInteger(parsed)) {
    throw new InvalidMediaInputError();
  }
  return parsed;
}

function toSourceMediaKind(metadata: SourceMediaMetadata): SourceMediaKind {
  switch (metadata.kind) {
    case "video":
      return SourceMediaKind.Video;
    case "image":
      return SourceMediaKind.Image;
    case "audio":
      return SourceMediaKind.Audio;
  }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;

  while (offset < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      null,
    );
    offset += result.bytesWritten;
  }
}

export class MediaAssetValidationController {
  constructor(
    private readonly protectedOperationExecutionController: ProtectedOperationExecutionController,
    private readonly authenticationProducer: AuthenticationProducer,
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
    private readonly durableMediaStorage: DurableMediaStorage,
    private readonly runtimeConfig: RuntimeConfig,
  ) {}

  // 
  async uploadSource(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const principal = await this.authenticationProducer.resolveSession(request);
    const operation: ProtectedOperation = "upload_source_media";

    await this.protectedOperationExecutionController.executeProtectedOperation(
      request,
      principal,
      operation,
      principal.accountId,
      async () => this.acceptUpload(request, reply, principal.accountId),
    );
  }

  // 
  async probeAndValidateMedia(input: {
    filename: string;
    byteSize: number;
    bytes: AsyncIterable<Uint8Array>;
  }): Promise<SourceMediaMetadata> {
    if (typeof input.filename !== "string") {
      throw new TypeError("Media filename must be a string");
    }

    this.validateSourceSize(input.byteSize);

    if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 0) {
      throw new TypeError("Media byte size is invalid");
    }

    const directory = await mkdtemp(join(tmpdir(), "reelflow-media-"));
    const mediaPath = join(directory, "source");

    try {
      const handle = await open(mediaPath, "wx", 0o600);
      let measuredByteSize = 0;

      try {
        for await (const chunk of input.bytes) {
          measuredByteSize += chunk.byteLength;
          this.validateSourceSize(measuredByteSize);
          await writeAll(handle, chunk);
        }
      } finally {
        await handle.close();
      }

      if (measuredByteSize !== input.byteSize) {
        throw new TypeError("Media byte size does not match the supplied stream");
      }

      return await this.inspectAndDecodeMedia(mediaPath);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  validateSourceSize(byteSize: number): void {
    if (byteSize > maximumSourceBytes) {
      throw new SourceFileSizeLimitError();
    }
  }

  private async acceptUpload(
    request: FastifyRequest,
    reply: FastifyReply,
    ownerAccountId: string,
  ): Promise<void> {
    const upload: MultipartFile | undefined = await request.file({
      limits: {
        files: 1,
        fileSize: maximumSourceBytes,
      },
    });

    if (upload === undefined) {
      this.sendUploadError(
        request,
        reply,
        422,
        "invalid_media",
        "A media file is required",
      );
      return;
    }

    if (upload.fieldname !== SOURCE_MEDIA_UPLOAD_FILE_PART_NAME) {
      for await (const chunk of upload.file) {
        void chunk;
      }

      this.sendUploadError(
        request,
        reply,
        422,
        "invalid_media",
        `A media file part named "${SOURCE_MEDIA_UPLOAD_FILE_PART_NAME}" is required`,
      );
      return;
    }

    const sourceId = randomUUID();
    const storageObjectId = randomUUID();
    const directory = await mkdtemp(join(tmpdir(), "reelflow-upload-"));
    const mediaPath = join(directory, "source");
    let stagingAttempted = false;
    let accepted = false;

    try {
      const handle = await open(mediaPath, "wx", 0o600);
      const hash: Hash = createHash("sha256");
      const measurement: UploadMeasurement = { byteSize: 0 };

      try {
        stagingAttempted = true;
        await this.durableMediaStorage.stageObject(
          storageObjectId,
          this.captureUploadBytes(upload.file, handle, hash, measurement),
        );
      } finally {
        await handle.close();
      }

      if (upload.file.truncated) {
        throw new SourceFileSizeLimitError();
      }

      const metadata = await this.inspectAndDecodeMedia(mediaPath);
      const source: OwnedSourceMediaEntity = {
        sourceId,
        ownerAccountId,
        filename: sanitizeDownloadFilename(upload.filename, "media"),
        byteSize: measurement.byteSize,
        sha256Hex: hash.digest("hex"),
        metadata,
        storageObjectId,
      };

      await this.immutableSourceMediaStorageDataAccessManager.reserveAndCommitSource(
        source,
      );
      accepted = true;

      const response: SourceMediaUploadTransportResponse = {
        source_id: source.sourceId,
        filename: source.filename,
        kind: toSourceMediaKind(source.metadata),
        state: "ready",
        metadata: source.metadata,
      };

      reply.code(201).send(response);
    } catch (error: unknown) {
      if (stagingAttempted && !accepted) {
        await this.durableMediaStorage.removeObject(storageObjectId);
      }

      if (error instanceof SourceFileSizeLimitError) {
        this.sendUploadError(
          request,
          reply,
          413,
          "source_too_large",
          "The media file exceeds the 50 MiB source limit",
        );
        return;
      }

      if (error instanceof SourceQuotaExceededError) {
        this.sendUploadError(
          request,
          reply,
          429,
          "source_quota_exceeded",
          "The account's committed source-media quota is full",
        );
        return;
      }

      if (error instanceof InvalidMediaInputError) {
        this.sendUploadError(
          request,
          reply,
          422,
          "invalid_media",
          "The media file is corrupt, unsupported, or invalid",
        );
        return;
      }

      throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async *captureUploadBytes(
    bytes: AsyncIterable<Uint8Array>,
    temporaryFile: FileHandle,
    hash: Hash,
    measurement: UploadMeasurement,
  ): AsyncIterable<Uint8Array> {
    for await (const chunk of bytes) {
      measurement.byteSize += chunk.byteLength;
      this.validateSourceSize(measurement.byteSize);
      hash.update(chunk);
      await writeAll(temporaryFile, chunk);
      yield chunk;
    }
  }

  private async inspectAndDecodeMedia(
    mediaPath: string,
  ): Promise<SourceMediaMetadata> {
    const probeOutput = await this.runMediaTool(
      this.runtimeConfig.render_tools.ffprobe,
      mediaPath,
      [
        "-v", "error",
        ...mediaFileInputArguments(3),
        "-show_format", "-show_streams", "-of", "json", "fd:",
      ],
    );
    const { format, streams } = parseProbeDocument(probeOutput);
    const formatNames = mediaFormatNames(format);
    // The editor and render worker use the first picture and sound streams.
    const video = streams.find(isPrimaryVideo);
    const audio = streams.find((stream) => stream.codec_type === "audio");
    if (video === undefined && audio === undefined) {
      throw new InvalidMediaInputError();
    }

    const isImage = video !== undefined && audio === undefined &&
      isImageStream(video, format, formatNames);
    const progress = await this.runMediaTool(
      this.runtimeConfig.render_tools.ffmpeg,
      mediaPath,
      [
        "-nostdin",
        "-v", "error",
        "-xerror",
        "-abort_on", "empty_output_stream",
        "-err_detect", "explode",
        ...mediaFileInputArguments(3),
        "-i", "fd:",
        "-map", "0:V:0?",
        "-map", "0:a:0?",
        ...(isImage ? ["-frames:v", "1"] : []),
        "-progress", "pipe:1",
        "-f", "null", "-",
      ],
    );

    if (video !== undefined) {
      const width = positiveInteger(video.width);
      const height = positiveInteger(video.height);
      if (isImage) {
        return { kind: "image", width, height };
      }
      const canPlayOriginal = isMp4Container(format, formatNames) &&
        video.codec_name === "h264" && video.pix_fmt === "yuv420p" &&
        (audio === undefined || audio.codec_name === "aac") &&
        streams.length === (audio === undefined ? 1 : 2);
      return {
        kind: "video",
        width,
        height,
        durationSeconds: mediaDuration(video, format, progress),
        frameRate: positiveValue(parseFrameRate(video.avg_frame_rate)) ??
          positiveValue(parseFrameRate(video.r_frame_rate)) ?? null,
        hasAudio: audio !== undefined,
        ...(canPlayOriginal ? {} : { requiresPlaybackConversion: true }),
      };
    }

    if (audio === undefined) {
      throw new InvalidMediaInputError();
    }
    const codec = audio.codec_name;
    const channels = positiveInteger(audio.channels);
    const sampleRate = positiveInteger(audio.sample_rate);
    const canPlayOriginal = (channels === 1 || channels === 2) &&
      (sampleRate === 44100 || sampleRate === 48000) && (
        (formatNames.includes("wav") && (codec === "pcm_s16le" || codec === "pcm_s24le")) ||
        (formatNames.includes("mp3") && codec === "mp3") ||
        (isMp4Container(format, formatNames) && codec === "aac")
      );
    return {
      kind: "audio",
      durationSeconds: mediaDuration(audio, format, progress),
      channels,
      sampleRate,
      ...(canPlayOriginal ? {} : { requiresPlaybackConversion: true }),
    };
  }

  private async runMediaTool(
    executable: string,
    mediaPath: string,
    arguments_: string[],
  ): Promise<string> {
    try {
      const child = withMediaFileDescriptors([mediaPath], (descriptors) =>
        spawn(executable, arguments_, {
          stdio: ["ignore", "pipe", "pipe", ...descriptors],
        }),
      );
      const stdout = child.stdout;
      if (stdout === null) {
        throw new TypeError("The media tool's standard output is unavailable.");
      }
      child.stderr?.resume();

      const outputPromise = readUtf8Output(stdout);
      const exitCodePromise = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      const [output, exitCode] = await Promise.all([
        outputPromise,
        exitCodePromise,
      ]);
      if (exitCode !== 0) {
        throw new MediaToolExitError();
      }
      return output;
    } catch (error: unknown) {
      if (error instanceof MediaToolExitError) {
        throw new InvalidMediaInputError();
      }
      throw error;
    }
  }

  private sendUploadError(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: number,
    code: string,
    message: string,
  ): void {
    const body: HttpErrorTransportBody = {
      code,
      message,
      correlationId: request.id,
    };

    reply.code(statusCode).send(body);
  }
}

// 
