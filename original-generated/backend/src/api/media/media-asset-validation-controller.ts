import { spawn } from "node:child_process";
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

function supportedFrameRate(
  averageFrameRate: number | undefined,
  nominalFrameRate: number | undefined,
): 24 | 25 | 30 | undefined {
  if (averageFrameRate === undefined || nominalFrameRate === undefined) {
    return undefined;
  }

  for (const rate of [24, 25, 30] as const) {
    if (
      Math.abs(averageFrameRate - rate) < 0.000001 &&
      Math.abs(nominalFrameRate - rate) < 0.000001
    ) {
      return rate;
    }
  }

  return undefined;
}

function supportedDimensions(
  widthValue: unknown,
  heightValue: unknown,
): { width: 640 | 1280; height: 360 | 720 } | undefined {
  const width = parseFiniteNumber(widthValue);
  const height = parseFiniteNumber(heightValue);

  if (width === 640 && height === 360) {
    return { width: 640, height: 360 };
  }

  if (width === 1280 && height === 720) {
    return { width: 1280, height: 720 };
  }

  return undefined;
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

function mediaDuration(
  stream: Record<string, unknown>,
  format: Record<string, unknown>,
): number {
  const duration =
    parseFiniteNumber(stream.duration) ?? parseFiniteNumber(format.duration);

  if (duration === undefined) {
    throw new InvalidMediaInputError();
  }

  return duration;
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
        filename: upload.filename,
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
      [
        "-v",
        "error",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        mediaPath,
      ],
    );
    const probe = parseProbeDocument(probeOutput);
    const metadata = this.validateProbeMetadata(probe);

    if (metadata.kind === "video") {
      await this.validateConstantFrameRate(mediaPath, metadata.frameRate);
    }

    const decodeArguments = [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-err_detect",
      "explode",
      "-i",
      mediaPath,
      "-map",
      "0:v?",
      "-map",
      "0:a?",
    ];

    if (metadata.kind === "image") {
      decodeArguments.push("-frames:v", "1");
    }

    decodeArguments.push("-f", "null", "-");

    await this.runMediaTool(
      this.runtimeConfig.render_tools.ffmpeg,
      decodeArguments,
    );

    return metadata;
  }

  private validateProbeMetadata(probe: ProbeDocument): SourceMediaMetadata {
    const formatNames = mediaFormatNames(probe.format);
    const videoStreams = probe.streams.filter(
      (stream) => stream.codec_type === "video",
    );
    const audioStreams = probe.streams.filter(
      (stream) => stream.codec_type === "audio",
    );

    if (probe.streams.some(
      (stream) => stream.codec_type !== "video" && stream.codec_type !== "audio",
    )) {
      throw new InvalidMediaInputError();
    }

    if (videoStreams.length === 1 && audioStreams.length === 0) {
      const video = videoStreams[0];

      if (video.codec_name === "png" && formatNames.includes("png_pipe")) {
        return this.validateImageMetadata(video);
      }

      if (video.codec_name === "mjpeg" && formatNames.includes("jpeg_pipe")) {
        return this.validateImageMetadata(video);
      }
    }

    if (
      videoStreams.length === 1 &&
      audioStreams.length <= 1 &&
      probe.streams.length === videoStreams.length + audioStreams.length
    ) {
      return this.validateVideoMetadata(
        videoStreams[0],
        audioStreams[0],
        probe.format,
        formatNames,
      );
    }

    if (
      videoStreams.length === 0 &&
      audioStreams.length === 1 &&
      probe.streams.length === 1
    ) {
      return this.validateAudioMetadata(
        audioStreams[0],
        probe.format,
        formatNames,
      );
    }

    throw new InvalidMediaInputError();
  }

  private validateVideoMetadata(
    video: Record<string, unknown>,
    audio: Record<string, unknown> | undefined,
    format: Record<string, unknown>,
    formatNames: string[],
  ): SourceMediaMetadata {
    if (
      !isMp4Container(format, formatNames) ||
      video.codec_name !== "h264" ||
      (audio !== undefined && audio.codec_name !== "aac")
    ) {
      throw new InvalidMediaInputError();
    }

    const dimensions = supportedDimensions(video.width, video.height);
    const frameRate = supportedFrameRate(
      parseFrameRate(video.avg_frame_rate),
      parseFrameRate(video.r_frame_rate),
    );
    const durationSeconds = mediaDuration(video, format);

    if (
      dimensions === undefined ||
      frameRate === undefined ||
      durationSeconds < 2 ||
      durationSeconds > 30
    ) {
      throw new InvalidMediaInputError();
    }

    return {
      kind: "video",
      durationSeconds,
      width: dimensions.width,
      height: dimensions.height,
      frameRate,
      hasAudio: audio !== undefined,
    };
  }

  private validateImageMetadata(
    image: Record<string, unknown>,
  ): SourceMediaMetadata {
    const dimensions = supportedDimensions(image.width, image.height);

    if (dimensions === undefined) {
      throw new InvalidMediaInputError();
    }

    return {
      kind: "image",
      width: dimensions.width,
      height: dimensions.height,
    };
  }

  private validateAudioMetadata(
    audio: Record<string, unknown>,
    format: Record<string, unknown>,
    formatNames: string[],
  ): SourceMediaMetadata {
    const codec = audio.codec_name;
    const isWav =
      formatNames.includes("wav") &&
      (codec === "pcm_s16le" || codec === "pcm_s24le");
    const isMp3 = formatNames.includes("mp3") && codec === "mp3";
    const isMp4Aac =
      isMp4Container(format, formatNames) && codec === "aac";

    if (!isWav && !isMp3 && !isMp4Aac) {
      throw new InvalidMediaInputError();
    }

    if (isWav) {
      const bitsPerSample =
        parseFiniteNumber(audio.bits_per_sample) ??
        parseFiniteNumber(audio.bits_per_raw_sample);

      if (
        (codec === "pcm_s16le" && bitsPerSample !== 16) ||
        (codec === "pcm_s24le" && bitsPerSample !== 24)
      ) {
        throw new InvalidMediaInputError();
      }
    }

    const channels = parseFiniteNumber(audio.channels);
    const sampleRate = parseFiniteNumber(audio.sample_rate);
    const durationSeconds = mediaDuration(audio, format);

    if (
      (channels !== 1 && channels !== 2) ||
      (sampleRate !== 44100 && sampleRate !== 48000) ||
      durationSeconds < 2 ||
      durationSeconds > 60
    ) {
      throw new InvalidMediaInputError();
    }

    return {
      kind: "audio",
      durationSeconds,
      channels,
      sampleRate,
    };
  }

  private async validateConstantFrameRate(
    mediaPath: string,
    frameRate: 24 | 25 | 30,
  ): Promise<void> {
    const output = await this.runMediaTool(
      this.runtimeConfig.render_tools.ffprobe,
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_frames",
        "-show_entries",
        "frame=best_effort_timestamp_time",
        "-of",
        "json",
        mediaPath,
      ],
    );

    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) {
        throw new InvalidMediaInputError();
      }
      throw error;
    }

    if (!isRecord(parsed) || !Array.isArray(parsed.frames)) {
      throw new InvalidMediaInputError();
    }

    const timestamps: number[] = [];
    for (const frame of parsed.frames) {
      if (!isRecord(frame)) {
        throw new InvalidMediaInputError();
      }

      const timestamp = parseFiniteNumber(frame.best_effort_timestamp_time);
      if (timestamp === undefined) {
        throw new InvalidMediaInputError();
      }
      timestamps.push(timestamp);
    }

    if (timestamps.length < 2) {
      throw new InvalidMediaInputError();
    }

    const expectedInterval = 1 / frameRate;
    for (let index = 1; index < timestamps.length; index += 1) {
      const interval = timestamps[index] - timestamps[index - 1];
      if (Math.abs(interval - expectedInterval) > 0.001) {
        throw new InvalidMediaInputError();
      }
    }
  }

  private async runMediaTool(
    executable: string,
    arguments_: string[],
  ): Promise<string> {
    try {
      const child = spawn(executable, arguments_, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stdout = child.stdout;
      if (stdout === null) {
        throw new TypeError("The media tool's standard output is unavailable.");
      }
      child.stderr.resume();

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
