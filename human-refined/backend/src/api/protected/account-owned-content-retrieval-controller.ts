import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { RuntimeConfig } from "../../config/runtimeConfig";
import type {
  ImmutableProjectRevisionEntity,
  PersonalReusableProjectTemplateEntity,
} from "../../domain/projects";
import type {
  OwnedSourceMediaEntity,
  SourceMediaMetadata,
} from "../../domain/media";
import { SourceMediaKind } from "../../domain/media";
import {
  ProductionJobState,
  type DurableProductionJobLifecycleEntity,
} from "../../domain/production";
import type {
  PersonalProjectCollectionTransportResponse,
  ProjectOpenTransportResponse,
  ProjectRevisionIdentityTransportResponse,
} from "../../contracts/transport/projects";
import type {
  SourceMediaCollectionTransportResponse,
  SourceMediaPropertiesTransportResponse,
  SourceMediaTransportRow,
  SourceRepresentationType,
  SourceWaveformTransportResponse,
} from "../../contracts/transport/media";
import type {
  TemplateChoicePageTransportResponse,
  TemplateChoiceTransportRow,
  TemplateDetailTransportResponse,
} from "../../contracts/transport/templates";
import type {
  ProductionHistoryTransportResponse,
  ProductionJobTransportProjection,
} from "../../contracts/transport/production";
import type { AuthenticatedRequestPrincipal } from "../../security/accessControl";
import type { OwnerAuthorizationProducer } from "../../security/owner-authorization-producer";
import type { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../../data-access/project-ownership-and-immutable-revision-history-data-access-manager";
import type { ReusableTemplateLifecycleDataAccessManager } from "../../data-access/reusable-template-lifecycle-data-access-manager";
import type { ImmutableSourceMediaStorageDataAccessManager } from "../../data-access/immutable-source-media-storage-data-access-manager";
import type { ProductionJobLifecycleDataAccessManager } from "../../data-access/production-job-lifecycle-data-access-manager";
import type { DurableMediaStorage } from "../../storage/durable-media-storage";
import { mediaFileInputArguments, withMediaFileDescriptors } from "../../storage/media-file-input";

interface InspectedSourceBytes {
  byteSize: number;
  sha256Hex: string;
}

interface VerifiedSourceBytes extends InspectedSourceBytes {
  bytes: Buffer;
}

function compareAscending(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

function isPng(bytes: Buffer): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isJpeg(bytes: Buffer): boolean {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

function isWav(bytes: Buffer): boolean {
  return (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE"
  );
}

function isMp3(bytes: Buffer): boolean {
  if (bytes.length >= 3 && bytes.toString("ascii", 0, 3) === "ID3") {
    return true;
  }

  return (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1] & 0xe0) === 0xe0
  );
}

function isIsoBaseMediaFile(bytes: Buffer): boolean {
  return bytes.length >= 8 && bytes.toString("ascii", 4, 8) === "ftyp";
}

const AUDIO_DECODE_SAMPLE_RATE = 8_000;
const WAVEFORM_POINTS_PER_SECOND = 50;
const WAVEFORM_IMAGE_WIDTH = 320;
const WAVEFORM_IMAGE_HEIGHT = 96;

function waveformSamplesFromPcm(pcm: Buffer): number[] {
  if (pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) {
    throw new Error("Stored source format is unavailable");
  }

  const decodedFrameCount = pcm.byteLength / Float32Array.BYTES_PER_ELEMENT;
  if (decodedFrameCount === 0) {
    throw new Error("Stored source format is unavailable");
  }

  const framesPerPoint = Math.ceil(
    AUDIO_DECODE_SAMPLE_RATE / WAVEFORM_POINTS_PER_SECOND,
  );
  const samples: number[] = [];

  for (let start = 0; start < decodedFrameCount; start += framesPerPoint) {
    const end = Math.min(decodedFrameCount, start + framesPerPoint);
    let peak = 0;
    let peakMagnitude = 0;

    for (let frame = start; frame < end; frame += 1) {
      const value = pcm.readFloatLE(frame * Float32Array.BYTES_PER_ELEMENT);
      if (!Number.isFinite(value)) {
        continue;
      }

      const magnitude = Math.abs(value);
      if (magnitude > peakMagnitude) {
        peak = value;
        peakMagnitude = magnitude;
      }
    }

    samples.push(peak);
  }

  return samples;
}

function waveformImage(samples: number[]): Buffer {
  const maximumMagnitude = samples.reduce(
    (maximum, sample) => Math.max(maximum, Math.abs(sample)),
    0,
  );
  const centerY = WAVEFORM_IMAGE_HEIGHT / 2;
  const amplitude = WAVEFORM_IMAGE_HEIGHT / 2 - 4;
  const points = samples
    .map((sample, index) => {
      const x =
        samples.length === 1
          ? WAVEFORM_IMAGE_WIDTH / 2
          : (index / (samples.length - 1)) * WAVEFORM_IMAGE_WIDTH;
      const normalized = maximumMagnitude === 0 ? 0 : sample / maximumMagnitude;
      const y = centerY - normalized * amplitude;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WAVEFORM_IMAGE_WIDTH} ${WAVEFORM_IMAGE_HEIGHT}" role="img"><polyline fill="none" stroke="#5b5bd6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${points}"/></svg>`,
    "utf8",
  );
}

export class AccountOwnedContentRetrievalController {
  constructor(
    private readonly ownerAuthorizationProducer: OwnerAuthorizationProducer,
    private readonly projectOwnershipAndImmutableRevisionHistoryDataAccessManager: ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager,
    private readonly reusableTemplateLifecycleDataAccessManager: ReusableTemplateLifecycleDataAccessManager,
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
    private readonly productionJobLifecycleDataAccessManager: ProductionJobLifecycleDataAccessManager,
    private readonly durableMediaStorage: DurableMediaStorage,
    private readonly runtimeConfig: RuntimeConfig,
  ) {}

  async readSourceCollection(
    ownerAccountId: string,
  ): Promise<SourceMediaCollectionTransportResponse> {
    const sources =
      await this.immutableSourceMediaStorageDataAccessManager.listReadyOwnedSources(
        ownerAccountId,
      );

    const rows = sources.map<SourceMediaTransportRow>((source) => {
      if (source.ownerAccountId !== ownerAccountId) {
        throw new Error("Source collection is unavailable");
      }

      return {
        source_id: source.sourceId,
        filename: source.filename,
        kind:
          source.metadata.kind === "video"
            ? SourceMediaKind.Video
            : source.metadata.kind === "image"
              ? SourceMediaKind.Image
              : SourceMediaKind.Audio,
        state: "ready",
        metadata: source.metadata,
      };
    });

    rows.sort((left, right) => {
      const filenameOrder = compareAscending(left.filename, right.filename);
      return filenameOrder !== 0
        ? filenameOrder
        : compareAscending(left.source_id, right.source_id);
    });

    return { sources: rows };
  }

  // 
  async readSourcePreview(
    ownerAccountId: string,
    sourceId: string,
    playback = false,
  ): Promise<{
    sourceId: string;
    mediaType: SourceMediaKind;
    contentType: string;
    body: NodeJS.ReadableStream;
  }> {
    const source = await this.readReadyOwnedSource(ownerAccountId, sourceId);

    const { bytes } = await this.readAndVerifyOriginalSource(source);
    let preview: { contentType: string; bytes: Buffer };
    if (source.metadata.kind === "video" && playback) {
      const canPlayOriginal = !source.metadata.requiresPlaybackConversion && isIsoBaseMediaFile(bytes);
      preview = {
        contentType: "video/mp4",
        bytes: canPlayOriginal ? bytes : await this.encodeVideoPreview(bytes),
      };
    } else if (source.metadata.kind === "audio") {
      preview = await this.audioPreview(source, bytes);
    } else {
      preview = await this.visualPreview(source.metadata, bytes);
    }

    return {
      sourceId: source.sourceId,
      mediaType: this.toSourceMediaKind(source.metadata),
      contentType: preview.contentType,
      body: Readable.from([preview.bytes]),
    };
  }

  // 
  async readSourceProperties(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<SourceMediaPropertiesTransportResponse> {
    const source = await this.readReadyOwnedSource(ownerAccountId, sourceId);
    const inspected = await this.inspectAndVerifyOriginalSource(source);

    return {
      source_id: source.sourceId,
      media_type: this.toSourceMediaKind(source.metadata),
      metadata: source.metadata,
      sha256Hex: inspected.sha256Hex,
    };
  }

  async readSourceWaveform(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<SourceWaveformTransportResponse> {
    const source = await this.readReadyOwnedSource(ownerAccountId, sourceId);
    const hasAudio =
      source.metadata.kind === "audio" ||
      (source.metadata.kind === "video" && source.metadata.hasAudio);

    if (!hasAudio) {
      throw new Error("Source waveform is unavailable");
    }

    const verified = await this.readAndVerifyOriginalSource(source);
    const decoded = await this.decodeSourceAudio(verified.bytes);
    const samples = waveformSamplesFromPcm(decoded);
    const decodedFrameCount = decoded.byteLength / Float32Array.BYTES_PER_ELEMENT;

    return {
      source_id: source.sourceId,
      representation_type: "waveform",
      source_time_interval: {
        start_seconds: 0,
        end_seconds: decodedFrameCount / AUDIO_DECODE_SAMPLE_RATE,
      },
      samples,
    };
  }

  // 
  async readPrivateAudioSource(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<{
    sourceId: string;
    contentType: string;
    body: NodeJS.ReadableStream;
  }> {
    const source = await this.readReadyOwnedSource(ownerAccountId, sourceId);

    if (source.metadata.kind !== "audio" &&
      !(source.metadata.kind === "video" && source.metadata.hasAudio)) {
      throw new Error("Audio source is unavailable");
    }

    const verified = await this.readAndVerifyOriginalSource(source);
    const preview = await this.audioPreview(source, verified.bytes);

    return {
      sourceId: source.sourceId,
      contentType: preview.contentType,
      body: Readable.from([preview.bytes]),
    };
  }

  async readSourceRepresentation(
    ownerAccountId: string,
    sourceId: string,
    representationType: SourceRepresentationType,
  ): Promise<{
    sourceId: string;
    representationType: SourceRepresentationType;
    contentType: string;
    body: NodeJS.ReadableStream;
  }> {
    if (
      representationType !== "thumbnail" &&
      representationType !== "waveform"
    ) {
      throw new Error("Source representation is unavailable");
    }

    const source = await this.readReadyOwnedSource(ownerAccountId, sourceId);

    if (representationType === "thumbnail" && source.metadata.kind !== "audio") {
      const verified = await this.readAndVerifyOriginalSource(source);
      const preview = await this.visualPreview(source.metadata, verified.bytes);

      return {
        sourceId: source.sourceId,
        representationType,
        contentType: preview.contentType,
        body: Readable.from([preview.bytes]),
      };
    }

    if (representationType === "waveform") {
      const hasAudio =
        source.metadata.kind === "audio" ||
        (source.metadata.kind === "video" && source.metadata.hasAudio);

      if (!hasAudio) {
        throw new Error("Source representation is unavailable");
      }

      const verified = await this.readAndVerifyOriginalSource(source);
      const decoded = await this.decodeSourceAudio(verified.bytes);
      const image = waveformImage(waveformSamplesFromPcm(decoded));

      return {
        sourceId: source.sourceId,
        representationType,
        contentType: "image/svg+xml",
        body: Readable.from([image]),
      };
    }

    throw new Error("Source representation is unavailable");
  }

  // 
  async readProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<ProjectOpenTransportResponse> {
    const result =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readCurrentRevisionAndSourceReferences(
        ownerAccountId,
        projectId,
      );

    if (result === null) {
      throw new Error("Project is unavailable");
    }

    const { project, revision } = result;

    if (
      project.projectId !== projectId ||
      project.ownerAccountId !== ownerAccountId ||
      project.currentRevisionId !== revision.revisionId ||
      revision.projectId !== projectId
    ) {
      throw new Error("Project revision is unavailable");
    }

    return {
      project_id: project.projectId,
      name: project.name,
      revision_id: revision.revisionId,
      composition: revision.composition,
      source_ids: [...revision.sourceIds],
    };
  }

  async readProjectCollection(
    ownerAccountId: string,
  ): Promise<PersonalProjectCollectionTransportResponse> {
    const projects =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.listOwnedProjectsWithCurrentRevision(
        ownerAccountId,
      );

    return {
      projects: projects.map(({ project, revision }) => {
        if (
          project.ownerAccountId !== ownerAccountId ||
          revision.projectId !== project.projectId ||
          revision.revisionId !== project.currentRevisionId
        ) {
          throw new Error("Project collection is unavailable");
        }

        const endFrame = revision.composition.clips.reduce(
          (end, clip) =>
            Math.max(end, clip.interval.startFrame + clip.interval.durationFrames),
          0,
        );

        return {
          project_id: project.projectId,
          name: project.name,
          modified_at_utc: project.modifiedAtUtc,
          duration_seconds: endFrame / revision.composition.frameRate,
          resolution: { width: 1280, height: 720 },
          frame_rate: revision.composition.frameRate,
        };
      }),
    };
  }

  // 
  async readProductionHistory(
    ownerAccountId: string,
    projectId: string,
  ): Promise<ProductionHistoryTransportResponse> {
    const jobs =
      await this.productionJobLifecycleDataAccessManager.listOwnedJobsForProject(
        ownerAccountId,
        projectId,
      );

    return {
      jobs: jobs.map((job) => {
        if (
          job.ownerAccountId !== ownerAccountId ||
          job.projectId !== projectId
        ) {
          throw new Error("Production history is unavailable");
        }

        return this.toProductionJobProjection(job);
      }),
    };
  }

  // 
  async getProductionJobStatus(
    ownerAccountId: string,
    jobId: string,
  ): Promise<ProductionJobTransportProjection> {
    const job =
      await this.productionJobLifecycleDataAccessManager.findOwnedJob(
        ownerAccountId,
        jobId,
      );

    if (job === null || job.ownerAccountId !== ownerAccountId) {
      throw new Error("Production job is unavailable");
    }

    return this.toProductionJobProjection(job);
  }

  async readProductionArtifact(
    ownerAccountId: string,
    jobId: string,
  ): Promise<{
    filename: string;
    contentType: "video/mp4";
    body: NodeJS.ReadableStream;
  } | null> {
    const job =
      await this.productionJobLifecycleDataAccessManager.findOwnedJob(
        ownerAccountId,
        jobId,
      );

    if (
      job === null ||
      job.ownerAccountId !== ownerAccountId ||
      job.state !== ProductionJobState.Succeeded ||
      job.artifactId === undefined ||
      job.artifactId.length === 0
    ) {
      return null;
    }

    try {
      const body = await this.durableMediaStorage.readFinalizedArtifact(
        job.artifactId,
      );

      return {
        filename: job.settings.outputFilename,
        contentType: "video/mp4",
        body,
      };
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return null;
      }

      throw error;
    }
  }

  // 
  async readRevisionIdentity(
    ownerAccountId: string,
    projectId: string,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    const authorizationDecision =
      await this.ownerAuthorizationProducer.authorizeOwnerOperation(
        { accountId: ownerAccountId },
        "read_revision_identity",
        projectId,
      );

    if (authorizationDecision !== "permit") {
      throw new Error("Project is unavailable");
    }

    const identity =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readCurrentRevisionIdentity(
        ownerAccountId,
        projectId,
      );

    if (identity === null) {
      throw new Error("Project is unavailable");
    }

    return identity;
  }

  async readTemplateCollection(
    ownerAccountId: string,
    page: number,
    pageSize: 20,
  ): Promise<TemplateChoicePageTransportResponse> {
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new TypeError("Template page must be a positive integer");
    }

    const result =
      await this.reusableTemplateLifecycleDataAccessManager.readOwnedTemplatePage(
        ownerAccountId,
        page,
        pageSize,
      );

    const choices: TemplateChoiceTransportRow[] = result.choices.map(
      (choice) => ({
        template_id: choice.templateId,
        name: choice.name,
      }),
    );

    return {
      choices,
      page,
      pageSize: 20,
      totalPages: result.totalPages,
    };
  }

  // 
  async readTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<TemplateDetailTransportResponse> {
    const template =
      await this.reusableTemplateLifecycleDataAccessManager.readOwnedTemplate(
        ownerAccountId,
        templateId,
      );

    if (
      template === null ||
      template.ownerAccountId !== ownerAccountId ||
      template.templateId !== templateId
    ) {
      throw new Error("Template is unavailable");
    }

    return this.toTemplateDetail(template);
  }

  // 
  async readProductionRevisionForSubmission(
    principal: AuthenticatedRequestPrincipal,
    projectId: string,
    revisionId: string,
  ): Promise<ImmutableProjectRevisionEntity> {
    const revision =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readOwnedRevision(
        principal.accountId,
        projectId,
        revisionId,
      );

    if (
      revision === null ||
      revision.projectId !== projectId ||
      revision.revisionId !== revisionId
    ) {
      throw new Error("Project revision is unavailable");
    }

    for (const sourceId of revision.sourceIds) {
      const decision =
        await this.ownerAuthorizationProducer.authorizeOwnerOperation(
          principal,
          "read_production_input",
          sourceId,
        );

      if (decision !== "permit") {
        throw new Error("Production source is unavailable");
      }

      const source =
        await this.immutableSourceMediaStorageDataAccessManager.readReadyOwnedSource(
          principal.accountId,
          sourceId,
        );

      if (
        source.ownerAccountId !== principal.accountId ||
        source.sourceId !== sourceId
      ) {
        throw new Error("Production source is unavailable");
      }
    }

    return revision;
  }

  // 
  async readPortableExportInputs(
    ownerAccountId: string,
    projectId: string,
  ): Promise<{ revision: ImmutableProjectRevisionEntity; sourceIds: string[] }> {
    const result =
      await this.projectOwnershipAndImmutableRevisionHistoryDataAccessManager.readCurrentRevisionAndSourceReferences(
        ownerAccountId,
        projectId,
      );

    if (
      result === null ||
      result.project.projectId !== projectId ||
      result.project.ownerAccountId !== ownerAccountId ||
      result.revision.projectId !== projectId ||
      result.project.currentRevisionId !== result.revision.revisionId
    ) {
      throw new Error("Project export inputs are unavailable");
    }

    return {
      revision: result.revision,
      sourceIds: [...result.revision.sourceIds],
    };
  }

  // 
  async readAuthorizedExportSources(
    principal: AuthenticatedRequestPrincipal,
    sourceIds: string[],
  ): Promise<
    Array<{
      sourceId: string;
      source: OwnedSourceMediaEntity;
      bytes: NodeJS.ReadableStream;
    }>
  > {
    const authorizedSources: Array<{
      sourceId: string;
      source: OwnedSourceMediaEntity;
      bytes: NodeJS.ReadableStream;
    }> = [];

    for (const sourceId of sourceIds) {
      const decision =
        await this.ownerAuthorizationProducer.authorizeOwnerOperation(
          principal,
          "read_export_input",
          sourceId,
        );

      if (decision !== "permit") {
        throw new Error("Export source is unavailable");
      }

      const source =
        await this.immutableSourceMediaStorageDataAccessManager.readSourceMetadata(
          principal.accountId,
          sourceId,
        );

      if (
        source.ownerAccountId !== principal.accountId ||
        source.sourceId !== sourceId
      ) {
        throw new Error("Export source is unavailable");
      }

      await this.inspectAndVerifyOriginalSource(source);
      const bytes = await this.durableMediaStorage.readObject(
        source.storageObjectId,
      );

      authorizedSources.push({
        sourceId,
        source,
        bytes,
      });
    }

    return authorizedSources;
  }

  private async readReadyOwnedSource(
    ownerAccountId: string,
    sourceId: string,
  ): Promise<OwnedSourceMediaEntity> {
    const source =
      await this.immutableSourceMediaStorageDataAccessManager.readReadyOwnedSource(
        ownerAccountId,
        sourceId,
      );

    if (
      source.ownerAccountId !== ownerAccountId ||
      source.sourceId !== sourceId
    ) {
      throw new Error("Source is unavailable");
    }

    return source;
  }

  private async inspectAndVerifyOriginalSource(
    source: OwnedSourceMediaEntity,
  ): Promise<InspectedSourceBytes> {
    const stream = await this.durableMediaStorage.readObject(
      source.storageObjectId,
    );
    const hash = createHash("sha256");
    let byteSize = 0;

    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      hash.update(chunk);
      byteSize += chunk.byteLength;
    }

    const sha256Hex = hash.digest("hex");

    if (byteSize !== source.byteSize || sha256Hex !== source.sha256Hex) {
      throw new Error("Stored source bytes are unavailable");
    }

    return { byteSize, sha256Hex };
  }

  private async readAndVerifyOriginalSource(
    source: OwnedSourceMediaEntity,
  ): Promise<VerifiedSourceBytes> {
    const stream = await this.durableMediaStorage.readObject(
      source.storageObjectId,
    );
    const hash = createHash("sha256");
    const chunks: Buffer[] = [];
    let byteSize = 0;

    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      const bytes = Buffer.from(chunk);
      hash.update(bytes);
      chunks.push(bytes);
      byteSize += bytes.byteLength;
    }

    const sha256Hex = hash.digest("hex");

    if (byteSize !== source.byteSize || sha256Hex !== source.sha256Hex) {
      throw new Error("Stored source bytes are unavailable");
    }

    return {
      bytes: Buffer.concat(chunks),
      byteSize,
      sha256Hex,
    };
  }

  private async visualPreview(
    metadata: SourceMediaMetadata,
    bytes: Buffer,
  ): Promise<{ contentType: string; bytes: Buffer }> {
    if (metadata.kind === "image") {
      if (isPng(bytes)) return { contentType: "image/png", bytes };
      if (isJpeg(bytes)) return { contentType: "image/jpeg", bytes };
    }

    const frame = await this.runFfmpegOnSourceBytes(bytes, [
      "-map", "0:V:0",
      "-frames:v", "1",
      "-f", "image2pipe",
      "-c:v", "png",
    ]);
    if (!isPng(frame)) {
      throw new Error("Stored source format is unavailable");
    }
    return { contentType: "image/png", bytes: frame };
  }

  private encodeVideoPreview(bytes: Buffer): Promise<Buffer> {
    return this.runFfmpegOnSourceBytes(bytes, [
      "-map", "0:V:0",
      "-an",
      "-vf", "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-pix_fmt", "yuv420p",
      "-fps_mode", "passthrough",
      "-movflags", "+faststart",
      "-f", "mp4",
    ], "preview.mp4");
  }

  private async audioPreview(
    source: OwnedSourceMediaEntity,
    bytes: Buffer,
  ): Promise<{ contentType: string; bytes: Buffer }> {
    if (source.metadata.kind === "audio" && !source.metadata.requiresPlaybackConversion) {
      if (isWav(bytes)) return { contentType: "audio/wav", bytes };
      if (isMp3(bytes)) return { contentType: "audio/mpeg", bytes };
      if (isIsoBaseMediaFile(bytes)) return { contentType: "audio/mp4", bytes };
    }

    const audio = await this.runFfmpegOnSourceBytes(bytes, [
      "-map", "0:a:0",
      "-vn",
      "-ac", "2",
      "-ar", "48000",
      "-c:a", "aac",
      "-movflags", "+faststart",
      "-f", "mp4",
    ], "preview.m4a");
    return { contentType: "audio/mp4", bytes: audio };
  }

  private decodeSourceAudio(bytes: Buffer): Promise<Buffer> {
    return this.runFfmpegOnSourceBytes(bytes, [
      "-map", "0:a:0",
      "-ac", "1",
      "-ar", String(AUDIO_DECODE_SAMPLE_RATE),
      "-f", "f32le",
    ]);
  }

  private async runFfmpegOnSourceBytes(
    bytes: Buffer,
    outputArguments: string[],
    outputFilename?: string,
  ): Promise<Buffer> {
    const directory = await mkdtemp(join(tmpdir(), "reelflow-source-"));
    const sourcePath = join(directory, "source-media");
    const outputPath = outputFilename === undefined ? "pipe:1" : join(directory, outputFilename);

    try {
      await writeFile(sourcePath, bytes, { flag: "wx", mode: 0o600 });
      const child = withMediaFileDescriptors([sourcePath], (descriptors) =>
        spawn(this.runtimeConfig.render_tools.ffmpeg, [
          "-nostdin", "-v", "error", "-xerror",
          ...mediaFileInputArguments(3), "-i", "fd:",
          ...outputArguments, outputPath,
        ], { stdio: ["ignore", "pipe", "ignore", ...descriptors] }),
      );

      const output: NodeJS.ReadableStream | null = child.stdout;
      if (output === null) {
        throw new TypeError("The media tool's standard output is unavailable.");
      }

      const childCompletion = once(child, "close") as Promise<
        [number | null, NodeJS.Signals | null]
      >;
      const outputCompletion = (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of output) {
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      })();
      const [[exitCode], stdout] = await Promise.all([childCompletion, outputCompletion]);
      if (exitCode !== 0) {
        throw new Error("Stored source format is unavailable");
      }

      const result = outputFilename === undefined ? stdout : await readFile(outputPath);
      if (result.byteLength === 0) {
        throw new Error("Stored source format is unavailable");
      }
      return result;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private toSourceMediaKind(metadata: SourceMediaMetadata): SourceMediaKind {
    switch (metadata.kind) {
      case "video":
        return SourceMediaKind.Video;
      case "image":
        return SourceMediaKind.Image;
      case "audio":
        return SourceMediaKind.Audio;
    }
  }

  private toTemplateDetail(
    template: PersonalReusableProjectTemplateEntity,
  ): TemplateDetailTransportResponse {
    return {
      template_id: template.templateId,
      name: template.name,
      composition: template.composition,
      source_ids: [...template.sourceIds],
    };
  }

  private toProductionJobProjection(
    job: DurableProductionJobLifecycleEntity,
  ): ProductionJobTransportProjection {
    if (
      (job.state === "succeeded" && job.artifactId === undefined) ||
      (job.state !== "succeeded" && job.artifactId !== undefined)
    ) {
      throw new Error("Production job state is unavailable");
    }

    return {
      job_id: job.jobId,
      project_id: job.projectId,
      revision_id: job.capturedRevisionId,
      output_filename: job.settings.outputFilename,
      submitted_at_utc: job.submittedAtUtc,
      settings: job.settings,
      state: job.state,
      attempts: job.attemptCount,
      progress: job.progress,
      ...(job.diagnostic === undefined
        ? {}
        : { diagnostic: job.diagnostic }),
      ...(job.artifactId === undefined
        ? {}
        : { artifact_id: job.artifactId }),
    };
  }
}

// 
