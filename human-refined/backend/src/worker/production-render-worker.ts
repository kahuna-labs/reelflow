import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { Buffer } from "node:buffer";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import {
  ProductionJobState,
  TimelineClipKind,
  TimelineTrackKind,
  VisualTransitionKind,
} from "../domain/enums";
import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRgbColor,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  TimelineClipEntity,
  TimelineTransitionEntity,
  VisualEffectStackEntryEntity,
} from "../domain/composition";
import type { OwnedSourceMediaEntity } from "../domain/media";
import type { ImmutableProjectRevisionEntity } from "../domain/projects";
import type {
  DurableProductionJobLifecycleEntity,
  ProductionFailureDiagnostic,
  ProductionSettings,
} from "../domain/production";
import type { RuntimeConfig } from "../config/runtimeConfig";
import type { SqliteProductionJobLifecycleRepository } from "../persistence/repositories";
import type { PrivateDurableProductionArtifactFileBlobStore } from "../storage/productionArtifactFileBlobStore";
import type { PrivateDurableSourceAndPortablePackageFileBlobStore } from "../contracts/storage";
import { mediaFileInputArguments, withMediaFileDescriptors } from "../storage/media-file-input";
import { ProductionJobLifecycleDataAccessManager_A } from "./data-access/production-job-lifecycle-data-access-manager";
import { CompositionOutputEffectRenderer } from "./rendering/composition-output-effect-renderer";

function progressChunkBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) {
    return value;
  }
  if (typeof value === "string") {
    return Buffer.from(value);
  }
  if (
    typeof value === "object" &&
    value !== null &&
    value instanceof Uint8Array
  ) {
    return Buffer.from(value);
  }
  throw new TypeError("FFmpeg returned a non-binary progress chunk.");
}

class RenderProcessError extends Error {}

function renderFailureDescription(stderr: string): string {
  if (/no such filter/i.test(stderr)) return "Rendering failed because a required video filter is unavailable.";
  if (/no space left on device/i.test(stderr)) return "Rendering failed because the storage device is full.";
  if (/cannot allocate memory|out of memory/i.test(stderr)) return "Rendering failed because the system ran out of memory.";
  if (/failed to configure output pad|error reinitializing filters/i.test(stderr)) {
    const failedFilter = stderr.match(/\[(?:Parsed_)?([a-z0-9_]+)_\d+\s*@\s*0x[0-9a-f]+\]\s*Failed to configure output pad/i)?.[1];
    if (failedFilter?.toLowerCase() === "xfade") {
      if (/inputs needs? to be a constant frame rate/i.test(stderr)) {
        return "Rendering failed because a transition input does not have a constant frame rate.";
      }
      if (/first input link[^\n]*frame rate[^\n]*do not match/i.test(stderr)) {
        return "Rendering failed because the two transition inputs have different frame rates.";
      }
      if (/first input link[^\n]*timebase[^\n]*do not match/i.test(stderr)) {
        return "Rendering failed because the two transition inputs have different time bases.";
      }
      if (/first input link[^\n]*size[^\n]*do not match/i.test(stderr)) {
        return "Rendering failed because the two transition inputs have different dimensions.";
      }
    }
    const filter = failedFilter !== undefined && /^(?:auto_scale|scale|pad|crop|format|overlay|xfade|pixelize|fade|aresample|aformat|amix)$/i.test(failedFilter)
      ? ` (${failedFilter.toLowerCase()} filter)`
      : "";
    const reason = /resource temporarily unavailable/i.test(stderr)
      ? " FFmpeg reported temporarily unavailable resources."
      : /invalid argument/i.test(stderr)
        ? " FFmpeg reported invalid filter parameters or incompatible media formats."
        : "";
    return `Rendering failed while configuring the video or audio filters${filter}.${reason}`;
  }
  if (/error while decoding|invalid data found when processing input/i.test(stderr)) {
    return "Rendering failed while decoding a source file.";
  }
  if (/error initializing complex filters|error parsing|invalid argument/i.test(stderr)) {
    return "Rendering failed because the generated media filter settings were rejected.";
  }
  return "The media renderer exited before completing the video.";
}

type ProgressValue = DurableProductionJobLifecycleEntity["progress"];
type TerminalOutcome = {
  state: ProductionJobState;
  finalizedStorageObjectId?: string;
  artifactRevisionId?: string;
  diagnostic?: ProductionFailureDiagnostic;
};
interface PendingAttempt {
  job: DurableProductionJobLifecycleEntity;
  attempt: number;
  revision: ImmutableProjectRevisionEntity;
  settings: ProductionSettings;
  sources: readonly OwnedSourceMediaEntity[];
  expectedDurationSeconds: number;
  audibleContent: boolean;
}

interface ActiveAttempt extends PendingAttempt {
  storageObjectId?: string;
  privateOutputPath?: string;
  child?: ChildProcess;
  finalizedStorageObjectId?: string;
}

type ProductionWorkerStorage =
  PrivateDurableProductionArtifactFileBlobStore &
  Pick<PrivateDurableSourceAndPortablePackageFileBlobStore, "readObject">;

interface MaterializedSourceFiles {
  directory: string;
  pathsBySourceId: ReadonlyMap<string, string>;
}

interface RenderAction {
  startFrame: number;
  durationFrames: number;
  order: number;
  kind: "clip" | "transition";
  clip?: Exclude<TimelineClipEntity, { kind: "audio" }>;
  transition?: TimelineTransitionEntity;
  outgoingClip?: Exclude<TimelineClipEntity, { kind: "audio" }>;
  incomingClip?: Exclude<TimelineClipEntity, { kind: "audio" }>;
}

interface TransitionRenderDetail {
  transition: TimelineTransitionEntity;
  outgoing: Exclude<TimelineClipEntity, { kind: "audio" }>;
  incoming: Exclude<TimelineClipEntity, { kind: "audio" }>;
  startFrame: number;
  endFrame: number;
}

interface AudioRenderInput {
  clip: Extract<TimelineClipEntity, { kind: "audio" | "video" }>;
  mix: AudioClipMixProperties;
  trackGain: number;
  trackEnvelope: readonly AudioEnvelopePoint[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fraction(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function isTerminalState(state: ProductionJobState): boolean {
  return (
    state === ProductionJobState.Succeeded ||
    state === ProductionJobState.Failed ||
    state === ProductionJobState.Canceled
  );
}

function terminalStates(): readonly ProductionJobState[] {
  return [
    ProductionJobState.Succeeded,
    ProductionJobState.Failed,
    ProductionJobState.Canceled,
  ];
}

function attemptKey(jobId: string, attempt: number): string {
  return `${jobId}\u0000${attempt}`;
}

function graphToken(value: string): string {
  return Buffer.from(value, "utf8").toString("hex") || "empty";
}

function ffmpegFilterValue(value: string): string {
  const optionValue = value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/:/g, "\\:")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");

  // End the filtergraph quote before escaping each apostrophe, then reopen it.
  return optionValue.replace(/'/g, "'\\''");
}

function captionTextValue(value: string): string {
  return ffmpegFilterValue(value.replace(/\r?\n/g, "\\n"));
}

const CAPTION_FONT_FAMILY_BY_ID: ReadonlyMap<string, string> = new Map([
  ["system-ui", "system-ui"],
  ["serif", "serif"],
  ["cursive", "cursive"],
]);

function captionFontFamily(fontFamilyId: string): string {
  const family = CAPTION_FONT_FAMILY_BY_ID.get(fontFamilyId);
  if (family === undefined) {
    throw new TypeError(`Caption font ${fontFamilyId} is not in the local font catalog.`);
  }
  return family;
}

function captionAlphaExpression(
  clip: Extract<TimelineClipEntity, { kind: "caption" }>,
  compositionFrameRate: number,
  clipOffsetFrames: number,
  leadInFrames: number,
): string {
  const opacity = clip.visual.opacityPercent / 100;
  const fadeIn = clip.visual.fadeInFrames;
  const fadeOut = clip.visual.fadeOutFrames;
  const clipLocalTime =
    `max(0,(t-${secondsForFrames(leadInFrames, compositionFrameRate)})*` +
    `${compositionFrameRate})`;
  const elapsedFrames =
    `min(${clip.interval.durationFrames - 1},${clipOffsetFrames}+floor(${clipLocalTime}))`;
  const fadeInExpression = fadeIn === 0
    ? "1"
    : `min(1,(${elapsedFrames}+1)/${fadeIn})`;
  const fadeOutExpression = fadeOut === 0
    ? "1"
    : `min(1,(${clip.interval.durationFrames}-${elapsedFrames})/${fadeOut})`;
  const contentEnd = secondsForFrames(
    leadInFrames + clip.interval.durationFrames - clipOffsetFrames,
    compositionFrameRate,
  );
  return `if(lt(t,${contentEnd}),(${opacity})*min(${fadeInExpression},${fadeOutExpression}),0)`;
}

function transitionFilterName(transition: TimelineTransitionEntity): string {
  const names: Partial<Record<VisualTransitionKind, string>> = {
    [VisualTransitionKind.CrossDissolve]: "fade",
    [VisualTransitionKind.Pixelate]: "pixelize",
    [VisualTransitionKind.FadeThroughBlack]: "fadeblack",
    [VisualTransitionKind.FadeThroughWhite]: "fadewhite",
    [VisualTransitionKind.WipeLeft]: "wipeleft",
    [VisualTransitionKind.WipeRight]: "wiperight",
    [VisualTransitionKind.SlideLeft]: "slideleft",
    [VisualTransitionKind.SlideRight]: "slideright",
  };
  if (transition.kind === VisualTransitionKind.DipToSolidColor) {
    if (transition.dipColor === undefined) {
      throw new TypeError("A dip-to-solid-color transition requires its declared dip color.");
    }
    colorHex(transition.dipColor);
    const { red, green, blue } = transition.dipColor;
    const colorPlane = `if(eq(PLANE,0),${green},if(eq(PLANE,1),${blue},${red}))`;
    return (
      `custom:expr='if(eq(PLANE,3),if(lt(P,0.5),A,B),` +
      `if(lt(P,0.5),A*(1-2*P)+(${colorPlane})*(2*P),` +
      `B*(2*P-1)+(${colorPlane})*(2-2*P)))'`
    );
  }
  const name = names[transition.kind];
  if (name === undefined) {
    throw new TypeError(`Unsupported captured transition kind: ${transition.kind}`);
  }
  return name;
}

function secondsForFrames(frames: number, frameRate: number): number {
  return frames / frameRate;
}

function projectDurationSeconds(
  composition: ProjectCompositionConsistencyAggregate,
): number {
  const endFrame = composition.clips.reduce(
    (maximum, clip) =>
      Math.max(maximum, clip.interval.startFrame + clip.interval.durationFrames),
    0,
  );
  return secondsForFrames(endFrame, composition.frameRate);
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function hasAudibleContent(
  composition: ProjectCompositionConsistencyAggregate,
  sources: readonly OwnedSourceMediaEntity[],
): boolean {
  const sourcesById = new Map(sources.map((source) => [source.sourceId, source]));
  const tracksById = new Map(composition.tracks.map((track) => [track.trackId, track]));

  return composition.clips.some((clip) => {
    const track = tracksById.get(clip.trackId);
    if (track === undefined || !trackCanContribute(track)) {
      return false;
    }

    if (clip.kind === TimelineClipKind.Audio) {
      return mixCanContribute(clip.mix);
    }

    if (clip.kind !== TimelineClipKind.Video) {
      return false;
    }

    const source = sourcesById.get(clip.sourceId);
    return (
      clip.embeddedAudio?.enabled === true &&
      mixCanContribute(clip.embeddedAudio.mix) &&
      source?.metadata.kind === "video" &&
      source.metadata.hasAudio
    );
  });
}

function mixCanContribute(mix: AudioClipMixProperties): boolean {
  if (mix.muted || mix.gainPercent <= 0) {
    return false;
  }
  return mix.envelopePoints.length === 0 ||
    mix.envelopePoints.some((point) => point.gainPercent > 0);
}

function trackCanContribute(
  track: ProjectCompositionConsistencyAggregate["tracks"][number],
): boolean {
  if (track.muted) {
    return false;
  }
  if (track.kind === TimelineTrackKind.Visual) {
    return true;
  }
  return track.gainPercent > 0 &&
    (track.envelopePoints.length === 0 ||
      track.envelopePoints.some((point) => point.gainPercent > 0));
}

function diagnosticForAttempt(
  attempt: number,
  description: string,
): ProductionFailureDiagnostic | undefined {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 3) {
    return undefined;
  }

  return {
    correlationId: randomUUID(),
    occurredAtUtc: new Date().toISOString(),
    attempt,
    description,
  };
}

function colorHex(color: CanvasRgbColor): string {
  for (const [name, value] of [
    ["red", color.red],
    ["green", color.green],
    ["blue", color.blue],
  ] as const) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new RangeError(`${name} must be an integer from 0 through 255`);
    }
  }

  return [color.red, color.green, color.blue]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("");
}

function validateSettings(settings: ProductionSettings): void {
  if (
    settings.resolution.width !== 1280 ||
    settings.resolution.height !== 720
  ) {
    throw new RangeError("Production output resolution must be 1280 by 720.");
  }

  if (
    settings.frameRate !== 24 &&
    settings.frameRate !== 25 &&
    settings.frameRate !== 30
  ) {
    throw new RangeError("Production frame rate must be 24, 25, or 30.");
  }

  if (
    settings.quality !== "draft" &&
    settings.quality !== "balanced" &&
    settings.quality !== "high_quality"
  ) {
    throw new TypeError("Unsupported production quality.");
  }
}

function validateFrameInterval(interval: ProjectFrameAlignedInterval): void {
  if (
    !Number.isInteger(interval.startFrame) ||
    interval.startFrame < 0 ||
    !Number.isInteger(interval.durationFrames) ||
    interval.durationFrames <= 0
  ) {
    throw new RangeError("The project frame interval is invalid.");
  }
}

function clipSourceStart(clip: TimelineClipEntity): number {
  return clip.kind === TimelineClipKind.Video ||
    clip.kind === TimelineClipKind.Audio
    ? clip.sourceStartSeconds
    : 0;
}

function clipPlaybackSpeed(clip: TimelineClipEntity): number {
  return clip.kind === TimelineClipKind.Video ||
    clip.kind === TimelineClipKind.Audio
    ? clip.playbackSpeed
    : 1;
}

function envelopeExpression(
  points: readonly AudioEnvelopePoint[],
  initialGain: number,
  timeOffsetSeconds = 0,
): string {
  if (points.length === 0) {
    return String(initialGain);
  }

  const orderedPoints = [...points].sort(
    (left, right) => left.timeSeconds - right.timeSeconds,
  );
  const time = timeOffsetSeconds === 0 ? "t" : `(t+${timeOffsetSeconds})`;
  const lastPoint = orderedPoints[orderedPoints.length - 1];
  if (lastPoint === undefined) {
    return String(initialGain);
  }
  let envelope = String(lastPoint.gainPercent / 100);

  for (let index = orderedPoints.length - 2; index >= 0; index -= 1) {
    const point = orderedPoints[index];
    const nextPoint = orderedPoints[index + 1];
    if (point === undefined || nextPoint === undefined) {
      continue;
    }
    const pointTime = point.timeSeconds;
    const pointGain = point.gainPercent / 100;
    const nextTime = nextPoint.timeSeconds;
    const nextGain = nextPoint.gainPercent / 100;
    const slope = (nextGain - pointGain) / (nextTime - pointTime);
    const interpolated = `${pointGain}+(${slope})*(${time}-${pointTime})`;
    envelope =
      `if(gte(${time},${nextTime}),${envelope},` +
      `if(gte(${time},${pointTime}),${interpolated},${pointGain}))`;
  }

  return `(${initialGain})*(${envelope})`;
}

export class ProductionRenderWorker {
  private readonly pendingAttempts = new Map<string, PendingAttempt>();
  private readonly activeAttempts = new Map<string, ActiveAttempt>();
  private readonly progressBuffers = new Map<string, string>();
  private readonly progressStreamTasks = new Map<string, Promise<void>>();
  private readonly progressStreamErrors = new Map<string, Error>();
  private readonly renderErrorOutput = new WeakMap<ChildProcess, { tail: string; drain: Promise<void> }>();
  private readonly pendingProgress = new Map<string, ProgressValue>();
  private readonly abandonedOutputs = new Set<string>();
  private readonly materializedSourcesByOperation = new WeakMap<
    ReadonlyArray<string>,
    MaterializedSourceFiles
  >();
  private recoveryComplete = false;
  private queueReadyState = false;
  private initializationRetryTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly lifecycle: ProductionJobLifecycleDataAccessManager_A,
    private readonly effectRenderer: CompositionOutputEffectRenderer,
    private readonly artifactStore: ProductionWorkerStorage,
    private readonly runtimeConfig: RuntimeConfig,
  ) {}

  /**
   * Recovery reads the existing durable records and captured inputs. It never
   * replaces a record with a current editor composition.
   */
  async processStarted(): Promise<void> {
    //
    const jobs = await this.lifecycle.listRecoverableJobs();

    for (const job of jobs) {
      await this.recoverOriginalJob(job);
    }

    this.recoveryComplete = true;
  }

  /**
   * The durable SQLite lifecycle remains the work source; this method only
   * opens dispatch after startup recovery has completed.
   */
  async queueReady(): Promise<void> {
    //
    if (!this.recoveryComplete) {
      throw new Error("Worker recovery must complete before queue readiness.");
    }

    this.queueReadyState = true;
    await this.consumeEligibleWork();
  }

  async consumeEligibleWork(): Promise<void> {
    //
    if (!this.queueReadyState) {
      throw new Error("Durable work cannot be consumed before queue readiness.");
    }

    const attempts: Array<Promise<void>> = [];

    while (true) {
      const job = await this.lifecycle.claimNextEligibleJob(3);
      if (job === null) {
        break;
      }

      attempts.push(this.processJobAttempt(job, job.attemptCount + 1));
    }

    await Promise.all(attempts);
  }

  async onDurableDispatchOffer(jobId: string): Promise<void> {
    //
    if (!this.queueReadyState) {
      throw new Error("A dispatch offer arrived before queue readiness.");
    }

    const job = await this.lifecycle.claimJob(jobId);
    if (job === null) {
      return;
    }

    await this.processJobAttempt(job, job.attemptCount + 1);
  }

  async processJobAttempt(
    job: DurableProductionJobLifecycleEntity,
    attempt: number,
  ): Promise<void> {
    if (
      job.state !== ProductionJobState.Processing ||
      !Number.isInteger(attempt) ||
      attempt !== job.attemptCount + 1 ||
      attempt > 3
    ) {
      throw new TypeError("The claimed job and attempt are not eligible to run.");
    }

    const key = attemptKey(job.jobId, attempt);
    let attemptStarted = false;
    let attemptStartAttempted = false;
    let operations: ReadonlyArray<string> | undefined;
    let cancellationTimer: NodeJS.Timeout | undefined;
    let cancellationCheck = Promise.resolve();
    let phase = "reading the saved project";
    try {
      const captured = await this.lifecycle.loadCapturedInputs(job.jobId);
      if (captured === null) {
        throw new TypeError("The claimed job's captured inputs are unavailable.");
      }
      if (
        captured.job.jobId !== job.jobId ||
        captured.job.capturedRevisionId !== job.capturedRevisionId ||
        captured.revision.revisionId !== job.capturedRevisionId ||
        captured.job.projectId !== job.projectId ||
        captured.job.ownerAccountId !== job.ownerAccountId ||
        captured.job.submittedAtUtc !== job.submittedAtUtc
      ) {
        throw new TypeError("Loaded inputs do not match the durable job snapshot.");
      }

      phase = "preparing the composition";
      operations = await this.renderCapturedRevision(
        captured.job,
        captured.revision,
        captured.sources,
      );

      attemptStartAttempted = true;
      attemptStarted = await this.beginAttempt(job.jobId, attempt);
      if (!attemptStarted) {
        return;
      }

      const pending: PendingAttempt = {
        job: captured.job,
        attempt,
        revision: captured.revision,
        settings: captured.job.settings,
        sources: captured.sources,
        expectedDurationSeconds: projectDurationSeconds(
          captured.revision.composition,
        ),
        audibleContent: hasAudibleContent(
          captured.revision.composition,
          captured.sources,
        ),
      };
      this.pendingAttempts.set(attemptKey(job.jobId, attempt), pending);

      phase = "starting the media renderer";
      const staged = await this.startRenderAttempt(job.jobId, attempt, operations);
      cancellationTimer = setInterval(() => {
        cancellationCheck = cancellationCheck.then(() => this.cancellationObserved(job.jobId, attempt)).catch(() => {});
      }, 500);
      cancellationTimer.unref();
      phase = "rendering the composition";
      const exitCode = await this.waitForChild(staged.child);
      await this.renderErrorOutput.get(staged.child)?.drain;
      phase = "saving render progress";
      await this.finishProgressStream(job.jobId, attempt);
      if (exitCode !== 0) {
        const stderr = this.renderErrorOutput.get(staged.child)?.tail ?? "";
        if (process.env.REELFLOW_RENDER_DIAGNOSTICS === "true") {
          console.error(`FFmpeg failed for production ${job.jobId}, attempt ${attempt}:\n${stderr}`);
        }
        throw new RenderProcessError(renderFailureDescription(stderr));
      }

      phase = "verifying or saving the rendered video";
      const finalizedStorageObjectId = await this.finalizeArtifact(
        job.jobId,
        attempt,
        captured.revision.revisionId,
        staged.storageObjectId,
        staged.privateOutputPath,
        captured.job.settings,
        pending.audibleContent,
      );

      const terminalJob = await this.persistTerminalOutcome(job.jobId, attempt, {
        state: ProductionJobState.Succeeded,
        finalizedStorageObjectId,
        artifactRevisionId: captured.revision.revisionId,
      });
      if (terminalJob === null) {
        throw new Error("The successful terminal outcome was not committed.");
      }
      this.resolveTerminalRace(ProductionJobState.Succeeded, terminalJob);
    } catch (error: unknown) {
      if (!attemptStartAttempted) {
        attemptStartAttempted = true;
        attemptStarted = await this.beginAttempt(job.jobId, attempt);
      }
      if (!attemptStarted) {
        throw error;
      }

      const active = this.activeAttempts.get(key);
      if (
        active?.storageObjectId !== undefined &&
        active.finalizedStorageObjectId === undefined
      ) {
        await this.abandonStagedOutput(active.storageObjectId);
      }

      const diagnostic = diagnosticForAttempt(
        attempt,
        error instanceof RenderProcessError
          ? error.message
          : `Production failed while ${phase}.`,
      );
      if (diagnostic === undefined) {
        throw error;
      }
      await this.handleInterruptedAttempt(job.jobId, attempt, {
        retryable:
          attempt < 3 && !(error instanceof TypeError) && !(error instanceof RangeError),
        diagnostic,
      });
    } finally {
      if (cancellationTimer !== undefined) clearInterval(cancellationTimer);
      try {
        await cancellationCheck;
        const active = this.activeAttempts.get(key);
        if (active?.storageObjectId !== undefined) {
          const current = await this.lifecycle.readCurrentJob(job.jobId);
          if (current === null || (active.finalizedStorageObjectId !== undefined && current.artifactId !== active.storageObjectId)) {
            await this.artifactStore.removeArtifact(active.storageObjectId);
          }
        }
      } finally {
        if (operations !== undefined) {
          await this.releaseRenderSourceFiles(operations);
        }
        this.pendingAttempts.delete(key);
        this.activeAttempts.delete(key);
        this.progressBuffers.delete(key);
        this.progressStreamTasks.delete(key);
        this.progressStreamErrors.delete(key);
        this.pendingProgress.delete(key);
      }
    }
  }

  async renderCapturedComposition(
    job: DurableProductionJobLifecycleEntity,
    revision: ImmutableProjectRevisionEntity,
    settings: ProductionSettings,
    sources: readonly OwnedSourceMediaEntity[],
  ): Promise<ReadonlyArray<string>> {
    //
    if (
      job.capturedRevisionId !== revision.revisionId ||
      job.settings.outputFilename !== settings.outputFilename
    ) {
      throw new TypeError("Render inputs do not match the accepted job snapshot.");
    }

    if (sources.some((source) => source.ownerAccountId !== job.ownerAccountId)) {
      throw new TypeError("Captured render sources must belong to the accepted job owner.");
    }

    const renderOperations = await this.buildRenderOperations(
      revision.composition,
      settings,
      sources,
    );

    return this.buildFFmpegOperation(
      revision,
      settings,
      sources,
      renderOperations,
    );
  }

  async renderCapturedRevision(
    job: DurableProductionJobLifecycleEntity,
    revision: ImmutableProjectRevisionEntity,
    sources: readonly OwnedSourceMediaEntity[],
  ): Promise<ReadonlyArray<string>> {
    //
    if (job.capturedRevisionId !== revision.revisionId) {
      throw new TypeError("The revision does not match the accepted job.");
    }

    if (sources.some((source) => source.ownerAccountId !== job.ownerAccountId)) {
      throw new TypeError("Captured render sources must belong to the accepted job owner.");
    }

    const renderOperations = await this.buildRenderOperations(
      revision.composition,
      job.settings,
      sources,
    );

    return this.buildFFmpegOperation(
      revision,
      job.settings,
      sources,
      renderOperations,
    );
  }

  async buildRenderOperations(
    composition: ProjectCompositionConsistencyAggregate,
    settings: ProductionSettings,
    sources: readonly OwnedSourceMediaEntity[],
  ): Promise<ReadonlyArray<string>> {
    validateSettings(settings);
    const durationSeconds = projectDurationSeconds(composition);
    if (!(durationSeconds > 0)) {
      throw new RangeError("A renderable composition must have a positive duration.");
    }

    const sourcesById = new Map<string, OwnedSourceMediaEntity>();
    const sourceInputIndexById = new Map<string, number>();
    sources.forEach((source, index) => {
      if (sourcesById.has(source.sourceId)) {
        throw new TypeError(`Captured source ${source.sourceId} is duplicated.`);
      }
      sourcesById.set(source.sourceId, source);
      sourceInputIndexById.set(source.sourceId, index);
    });

    const tracksById = new Map(composition.tracks.map((track) => [track.trackId, track]));
    const clipsById = new Map(composition.clips.map((clip) => [clip.clipId, clip]));
    const clipOrder = new Map(
      composition.clips.map((clip, index) => [clip.clipId, index] as const),
    );

    for (const clip of composition.clips) {
      validateFrameInterval(clip.interval);
      const track = tracksById.get(clip.trackId);
      if (track === undefined) {
        throw new TypeError(`Clip ${clip.clipId} references an absent track.`);
      }
      if (
        (clip.kind === TimelineClipKind.Caption && track.kind !== TimelineTrackKind.Visual) ||
        ((clip.kind === TimelineClipKind.Video || clip.kind === TimelineClipKind.Image) &&
          track.kind !== TimelineTrackKind.Visual) ||
        (clip.kind === TimelineClipKind.Audio && track.kind !== TimelineTrackKind.Audio)
      ) {
        throw new TypeError(`Clip ${clip.clipId} is assigned to an incompatible track.`);
      }

      if (clip.kind !== TimelineClipKind.Caption) {
        const source = sourcesById.get(clip.sourceId);
        if (source === undefined) {
          throw new TypeError(`Clip ${clip.clipId} references an uncaptured source.`);
        }
        if (
          (clip.kind === TimelineClipKind.Video && source.metadata.kind !== "video") ||
          (clip.kind === TimelineClipKind.Image && source.metadata.kind !== "image") ||
          (clip.kind === TimelineClipKind.Audio &&
            source.metadata.kind !== "audio" &&
            !(source.metadata.kind === "video" && source.metadata.hasAudio))
        ) {
          throw new TypeError(`Clip ${clip.clipId} has an incompatible captured source.`);
        }
      } else {
        captionFontFamily(clip.visual.fontFamilyId);
      }
    }

    const transitionDetails: TransitionRenderDetail[] = composition.transitions.map((transition) => {
      const outgoing = clipsById.get(transition.outgoingClipId);
      const incoming = clipsById.get(transition.incomingClipId);
      if (
        outgoing === undefined ||
        incoming === undefined ||
        outgoing.kind === TimelineClipKind.Audio ||
        incoming.kind === TimelineClipKind.Audio ||
        outgoing.trackId !== incoming.trackId ||
        clipEndFrame(outgoing) !== incoming.interval.startFrame ||
        !Number.isSafeInteger(transition.durationFrames) ||
        transition.durationFrames < 1
      ) {
        throw new TypeError(`Transition ${transition.transitionId} does not join adjoining visual clips.`);
      }
      if (
        transition.kind === VisualTransitionKind.DipToSolidColor &&
        transition.dipColor === undefined
      ) {
        throw new TypeError("A dip-to-solid-color transition requires its declared dip color.");
      }
      if (transition.dipColor !== undefined) {
        colorHex(transition.dipColor);
      }
      const startFrame =
        clipEndFrame(outgoing) - Math.floor(transition.durationFrames / 2);
      const endFrame = startFrame + transition.durationFrames;
      if (
        startFrame < outgoing.interval.startFrame ||
        endFrame > clipEndFrame(incoming)
      ) {
        throw new RangeError(`Transition ${transition.transitionId} does not fit its adjoining clips.`);
      }
      transitionFilterName(transition);
      return { transition, outgoing, incoming, startFrame, endFrame };
    });

    const visualTracks = composition.tracks.filter(
      (track) => track.kind === TimelineTrackKind.Visual && track.visible,
    );
    const actionsByTrack = new Map(
      visualTracks.map((track) => [
        track.trackId,
        this.buildVisualActionsForTrack(
          track.trackId,
          composition,
          transitionDetails,
          clipOrder,
        ),
      ] as const),
    );

    const audioInputs: AudioRenderInput[] = [];
    for (const clip of composition.clips) {
      const track = tracksById.get(clip.trackId);
      if (
        track === undefined ||
        (clip.kind !== TimelineClipKind.Audio && clip.kind !== TimelineClipKind.Video) ||
        !trackCanContribute(track)
      ) {
        continue;
      }
      const source = sourcesById.get(clip.sourceId);
      if (source === undefined || sourceInputIndexById.get(clip.sourceId) === undefined) {
        throw new TypeError(`Audio clip ${clip.clipId} has no captured source input.`);
      }
      let mix: AudioClipMixProperties | undefined;
      if (clip.kind === TimelineClipKind.Audio) {
        mix = clip.mix;
      } else if (
        clip.kind === TimelineClipKind.Video &&
        clip.embeddedAudio?.enabled === true &&
        source.metadata.kind === "video" &&
        source.metadata.hasAudio &&
        mixCanContribute(clip.embeddedAudio.mix)
      ) {
        mix = clip.embeddedAudio.mix;
      }
      if (mix === undefined || !mixCanContribute(mix)) {
        continue;
      }
      const trackGain = track.kind === TimelineTrackKind.Audio
        ? track.gainPercent / 100
        : 1;
      audioInputs.push({
        clip,
        mix,
        trackGain,
        trackEnvelope: track.kind === TimelineTrackKind.Audio
          ? track.envelopePoints
          : [],
      });
    }

    const visualUseCountBySourceId = new Map<string, number>();
    const audioUseCountBySourceId = new Map<string, number>();
    const countVisualUse = (clip: Exclude<TimelineClipEntity, { kind: "audio" }>): void => {
      if (clip.kind === TimelineClipKind.Caption) {
        return;
      }
      visualUseCountBySourceId.set(
        clip.sourceId,
        (visualUseCountBySourceId.get(clip.sourceId) ?? 0) + 1,
      );
    };
    for (const actions of actionsByTrack.values()) {
      for (const action of actions) {
        if (action.kind === "clip" && action.clip !== undefined) {
          countVisualUse(action.clip);
        } else if (
          action.kind === "transition" &&
          action.outgoingClip !== undefined &&
          action.incomingClip !== undefined
        ) {
          countVisualUse(action.outgoingClip);
          countVisualUse(action.incomingClip);
        }
      }
    }
    for (const input of audioInputs) {
      audioUseCountBySourceId.set(
        input.clip.sourceId,
        (audioUseCountBySourceId.get(input.clip.sourceId) ?? 0) + 1,
      );
    }

    const graph: string[] = [
      `color=c=0x${colorHex(composition.canvas.backgroundColor)}:s=1280x720:` +
        `r=${settings.frameRate}:d=${durationSeconds},format=rgba[composition_0]`,
    ];
    const videoPadLabelsBySourceId = new Map<string, string[]>();
    const audioPadLabelsBySourceId = new Map<string, string[]>();
    for (const source of sources) {
      const inputIndex = sourceInputIndexById.get(source.sourceId);
      if (inputIndex === undefined) {
        throw new TypeError(`Captured source ${source.sourceId} has no input index.`);
      }
      const videoUseCount = visualUseCountBySourceId.get(source.sourceId) ?? 0;
      if (videoUseCount > 0) {
        const token = graphToken(source.sourceId);
        const labels = Array.from(
          { length: videoUseCount },
          (_, index) => `source_video_${token}_${index}`,
        );
        const stillImageFilters = source.metadata.kind === "image"
          ? `loop=loop=-1:size=1:start=0,settb=AVTB,setpts=N/(${settings.frameRate}*TB),`
          : "";
        // Decode each visual use on demand instead of buffering shared split branches.
        for (const label of labels) {
          graph.push(
            `movie=filename=/proc/self/fd/${inputIndex + 3}:streams='V\\:0':dec_threads=1,` +
              `${stillImageFilters}null[${label}]`,
          );
        }
        videoPadLabelsBySourceId.set(source.sourceId, labels);
      }
      const audioUseCount = audioUseCountBySourceId.get(source.sourceId) ?? 0;
      if (audioUseCount > 0) {
        const token = graphToken(source.sourceId);
        const labels = Array.from(
          { length: audioUseCount },
          (_, index) => `source_audio_${token}_${index}`,
        );
        graph.push(
          `[${inputIndex}:a:0]${audioUseCount === 1 ? "anull" : `asplit=${audioUseCount}`}` +
            `${labels.map((label) => `[${label}]`).join("")}`,
        );
        audioPadLabelsBySourceId.set(source.sourceId, labels);
      }
    }

    let compositionLabel = "composition_0";
    let compositionStep = 0;

    for (const track of visualTracks) {
      const actions = actionsByTrack.get(track.trackId) ?? [];

      for (let actionIndex = 0; actionIndex < actions.length; actionIndex += 1) {
        const action = actions[actionIndex];
        if (action === undefined) {
          continue;
        }
        const actionToken = `${track.trackId}_${actionIndex}`;
        let layerLabel: string;
        if (action.kind === "clip") {
          const clip = action.clip;
          if (clip === undefined) {
            throw new TypeError("A visual render action is missing its clip.");
          }
          layerLabel = `layer_${graphToken(actionToken)}`;
          const sourceInputLabel = clip.kind === TimelineClipKind.Caption
            ? undefined
            : this.takePadLabel(videoPadLabelsBySourceId, clip.sourceId, "video");
          if (clip.kind !== TimelineClipKind.Caption && sourceInputLabel === undefined) {
            throw new TypeError(`Clip ${clip.clipId} has no FFmpeg video input pad.`);
          }
          graph.push(...await this.buildVisualLayerGraph(
            clip,
            sourceInputLabel,
            composition.frameRate,
            settings.frameRate,
            action.startFrame,
            action.durationFrames,
            layerLabel,
          ));
        } else {
          const transition = action.transition;
          const outgoing = action.outgoingClip;
          const incoming = action.incomingClip;
          if (transition === undefined || outgoing === undefined || incoming === undefined) {
            throw new TypeError("A transition render action is incomplete.");
          }
          const labels = this.transitionGraphLabels(transition.transitionId);
          const window: ProjectFrameAlignedInterval = {
            startFrame: action.startFrame,
            durationFrames: action.durationFrames,
          };
          const outgoingInputLabel = outgoing.kind === TimelineClipKind.Caption
            ? undefined
            : this.takePadLabel(videoPadLabelsBySourceId, outgoing.sourceId, "video");
          const incomingInputLabel = incoming.kind === TimelineClipKind.Caption
            ? undefined
            : this.takePadLabel(videoPadLabelsBySourceId, incoming.sourceId, "video");
          graph.push(...await this.buildVisualLayerGraph(
            outgoing,
            outgoingInputLabel,
            composition.frameRate,
            settings.frameRate,
            action.startFrame,
            action.durationFrames,
            labels.outgoing,
          ));
          graph.push(...await this.buildVisualLayerGraph(
            incoming,
            incomingInputLabel,
            composition.frameRate,
            settings.frameRate,
            action.startFrame,
            action.durationFrames,
            labels.incoming,
          ));
          graph.push(...await this.buildTransitionFilterGraph(
            outgoing,
            incoming,
            transition,
            window,
            composition.frameRate,
            settings.frameRate,
          ));
          layerLabel = labels.output;
        }

        const startSeconds = secondsForFrames(action.startFrame, composition.frameRate);
        const endSeconds = secondsForFrames(
          action.startFrame + action.durationFrames,
          composition.frameRate,
        );
        const shiftedLabel = `shifted_${graphToken(actionToken)}`;
        graph.push(
          `[${layerLabel}]setpts=PTS-STARTPTS+${startSeconds}/TB[${shiftedLabel}]`,
        );
        const nextCompositionLabel = `composition_${++compositionStep}`;
        graph.push(
          `[${compositionLabel}][${shiftedLabel}]overlay=x=0:y=0:` +
            `enable='gte(t,${startSeconds})*lt(t,${endSeconds})':` +
            `eof_action=pass:shortest=0:format=auto[${nextCompositionLabel}]`,
        );
        compositionLabel = nextCompositionLabel;
      }
    }

    const audioLabels: string[] = [];
    for (const input of audioInputs) {
      const { clip, mix, trackGain, trackEnvelope } = input;
      const inputLabel = this.takePadLabel(audioPadLabelsBySourceId, clip.sourceId, "audio");
      const outputLabel = `audio_${audioLabels.length}`;
      graph.push(await this.buildAudioFilter(
        clip,
        mix,
        secondsForFrames(clip.interval.startFrame, composition.frameRate),
        secondsForFrames(clip.interval.durationFrames, composition.frameRate),
        trackGain,
        inputLabel,
        outputLabel,
        trackEnvelope,
      ));
      audioLabels.push(outputLabel);
    }

    graph.push(
      `[${compositionLabel}]scale=in_range=auto:out_range=tv,` +
        `format=yuv420p,setparams=range=tv[video_out]`,
    );
    if (audioLabels.length === 1) {
      graph.push(
        `[${audioLabels[0]}]apad=whole_dur=${durationSeconds},` +
          `atrim=duration=${durationSeconds},asetpts=PTS-STARTPTS[audio_out]`,
      );
    } else if (audioLabels.length > 1) {
      graph.push(
        `${audioLabels.map((label) => `[${label}]`).join("")}` +
          `amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,` +
          `apad=whole_dur=${durationSeconds},atrim=duration=${durationSeconds},` +
          `asetpts=PTS-STARTPTS[audio_out]`,
      );
    }
    return graph;
  }

  private transitionGraphLabels(transitionId: string): {
    outgoing: string;
    incoming: string;
    output: string;
  } {
    const token = graphToken(transitionId);
    return {
      outgoing: `transition_out_${token}`,
      incoming: `transition_in_${token}`,
      output: `transition_${token}`,
    };
  }

  private takePadLabel(
    labelsBySourceId: Map<string, string[]>,
    sourceId: string,
    mediaKind: "audio" | "video",
  ): string {
    const labels = labelsBySourceId.get(sourceId);
    const label = labels?.shift();
    if (label === undefined) {
      throw new TypeError(`Captured ${mediaKind} source ${sourceId} has no unconsumed FFmpeg input pad.`);
    }
    return label;
  }

  private buildVisualActionsForTrack(
    trackId: string,
    composition: ProjectCompositionConsistencyAggregate,
    transitions: readonly TransitionRenderDetail[],
    clipOrder: ReadonlyMap<string, number>,
  ): RenderAction[] {
    const trackClips = composition.clips.filter(
      (clip): clip is Exclude<TimelineClipEntity, { kind: "audio" }> =>
        clip.trackId === trackId && clip.kind !== TimelineClipKind.Audio,
    );
    const trackTransitions = transitions.filter(
      ({ outgoing }) => outgoing.trackId === trackId,
    );
    const actions: RenderAction[] = [];

    for (const clip of trackClips) {
      const endFrame = clipEndFrame(clip);
      const relevantTransitions = trackTransitions.filter(
        ({ outgoing, incoming }) =>
          outgoing.clipId === clip.clipId || incoming.clipId === clip.clipId,
      );
      const boundaries = new Set<number>([clip.interval.startFrame, endFrame]);
      for (const { startFrame, endFrame: transitionEnd } of relevantTransitions) {
        if (startFrame > clip.interval.startFrame && startFrame < endFrame) {
          boundaries.add(startFrame);
        }
        if (transitionEnd > clip.interval.startFrame && transitionEnd < endFrame) {
          boundaries.add(transitionEnd);
        }
      }
      const orderedBoundaries = [...boundaries].sort((left, right) => left - right);
      for (let index = 0; index < orderedBoundaries.length - 1; index += 1) {
        const startFrame = orderedBoundaries[index];
        const endFrame = orderedBoundaries[index + 1];
        if (startFrame === undefined || endFrame === undefined || endFrame <= startFrame) {
          continue;
        }
        const intersectsTransition = relevantTransitions.some(
          ({ startFrame: transitionStart, endFrame: transitionEnd }) =>
            startFrame < transitionEnd && endFrame > transitionStart,
        );
        if (intersectsTransition) {
          continue;
        }
        actions.push({
          kind: "clip",
          clip,
          startFrame,
          durationFrames: endFrame - startFrame,
          order: clipOrder.get(clip.clipId) ?? 0,
        });
      }
    }

    for (const detail of trackTransitions) {
      actions.push({
        kind: "transition",
        transition: detail.transition,
        outgoingClip: detail.outgoing,
        incomingClip: detail.incoming,
        startFrame: detail.startFrame,
        durationFrames: detail.endFrame - detail.startFrame,
        order: Math.min(
          clipOrder.get(detail.outgoing.clipId) ?? 0,
          clipOrder.get(detail.incoming.clipId) ?? 0,
        ),
      });
    }

    actions.sort(
      (left, right) => left.startFrame - right.startFrame || left.order - right.order,
    );
    return actions;
  }

  private async buildVisualLayerGraph(
    clip: Exclude<TimelineClipEntity, { kind: "audio" }>,
    sourceInputLabel: string | undefined,
    compositionFrameRate: number,
    outputFrameRate: number,
    windowStartFrame: number,
    windowDurationFrames: number,
    layerLabel: string,
  ): Promise<ReadonlyArray<string>> {
    const windowEndFrame = windowStartFrame + windowDurationFrames;
    const clipEnd = clipEndFrame(clip);
    const contentStartFrame = Math.max(windowStartFrame, clip.interval.startFrame);
    const contentEndFrame = Math.min(windowEndFrame, clipEnd);
    const contentFrames = contentEndFrame - contentStartFrame;
    if (contentFrames <= 0) {
      throw new RangeError(`Render interval does not intersect clip ${clip.clipId}.`);
    }

    const leadInFrames = contentStartFrame - windowStartFrame;
    const tailOutFrames = windowEndFrame - contentEndFrame;
    const leadInSeconds = secondsForFrames(leadInFrames, compositionFrameRate);
    const tailOutSeconds = secondsForFrames(tailOutFrames, compositionFrameRate);
    const contentDurationSeconds = secondsForFrames(contentFrames, compositionFrameRate);
    const layerDurationSeconds = secondsForFrames(windowDurationFrames, compositionFrameRate);
    const clipOffsetFrames = contentStartFrame - clip.interval.startFrame;
    const clipOffsetSeconds = secondsForFrames(clipOffsetFrames, compositionFrameRate);
    const token = graphToken(layerLabel);
    const blankLabel = `blank_${token}`;
    const canvasLabel = `clip_canvas_${token}`;
    const unfilteredLabel = `unfiltered_${token}`;
    const graph: string[] = [
      `color=c=black@0:s=1280x720:r=${outputFrameRate}:d=${layerDurationSeconds},` +
        `format=rgba[${blankLabel}]`,
    ];

    if (clip.kind === TimelineClipKind.Caption) {
      const visual = clip.visual;
      const family = captionFontFamily(visual.fontFamilyId);
      const style = visual.bold && visual.italic
        ? "Bold Italic"
        : visual.bold
          ? "Bold"
          : visual.italic
            ? "Italic"
            : "Regular";
      const font = ffmpegFilterValue(`${family}:style=${style}`);
      const text = captionTextValue(visual.text);
      const alpha = ffmpegFilterValue(captionAlphaExpression(
        clip,
        compositionFrameRate,
        clipOffsetFrames,
        leadInFrames,
      ));
      const textColor = colorHex(visual.textColor);
      const backgroundColor = colorHex(visual.backgroundColor);
      const box = visual.backgroundOpacityPercent > 0
        ? `:box=1:boxcolor=0x${backgroundColor}@${visual.backgroundOpacityPercent / 100}:boxborderw=0`
        : ":box=0";
      graph.push(
        `[${blankLabel}]drawtext=font='${font}':text='${text}':` +
          `fontsize=${visual.fontSizePixels}:fontcolor=0x${textColor}:` +
          `x=${(1280 * visual.xPercent) / 100}:y=${(720 * visual.yPercent) / 100}:` +
          `line_spacing=${Math.round(visual.fontSizePixels * 0.2)}:` +
          `alpha='${alpha}':expansion=none${box}:` +
          `enable='gte(t,0)*lt(t,${layerDurationSeconds})'[${unfilteredLabel}]`,
      );
    } else {
      if (sourceInputLabel === undefined) {
        throw new TypeError(`Visual clip ${clip.clipId} has no FFmpeg source input pad.`);
      }
      const visual = clip.visual;
      const speed = clipPlaybackSpeed(clip);
      const sourceStart =
        clipSourceStart(clip) + (clipOffsetSeconds * speed);
      const sourceDuration = contentDurationSeconds * speed;
      const targetWidth = Math.max(1, Math.round((1280 * visual.widthPercent) / 100));
      const targetHeight = Math.max(1, Math.round((720 * visual.heightPercent) / 100));
      if (
        ![visual.xPercent, visual.yPercent, visual.widthPercent, visual.heightPercent,
          visual.rotationDegrees, visual.opacityPercent, visual.crop.x, visual.crop.y,
          visual.crop.width, visual.crop.height].every(Number.isFinite) ||
        visual.widthPercent <= 0 ||
        visual.heightPercent <= 0 ||
        visual.crop.x < 0 ||
        visual.crop.y < 0 ||
        visual.crop.width <= 0 ||
        visual.crop.height <= 0 ||
        visual.crop.x + visual.crop.width > 1 ||
        visual.crop.y + visual.crop.height > 1
      ) {
        throw new RangeError(`Visual geometry for clip ${clip.clipId} is invalid.`);
      }

      const aspectMode = visual.fit === "contain" ? "decrease" : "increase";
      const filters = [
        `trim=start=${sourceStart}:duration=${sourceDuration}`,
        `setpts=(PTS-STARTPTS)/${speed}`,
        `fps=${outputFrameRate}`,
      ];
      if (leadInSeconds > 0 || tailOutSeconds > 0) {
        filters.push(
          `tpad=start_mode=clone:start_duration=${leadInSeconds}:` +
            `stop_mode=clone:stop_duration=${tailOutSeconds}`,
        );
      }
      filters.push(
        `crop=iw*${visual.crop.width}:ih*${visual.crop.height}:` +
          `iw*${visual.crop.x}:ih*${visual.crop.y}`,
        `scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=${aspectMode}`,
      );
      if (visual.fit === "contain") {
        filters.push(
          `pad=${targetWidth}:${targetHeight}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
        );
      } else {
        filters.push(
          `crop=${targetWidth}:${targetHeight}:(iw-${targetWidth})/2:(ih-${targetHeight})/2`,
        );
      }
      if (visual.flipHorizontal) filters.push("hflip");
      if (visual.flipVertical) filters.push("vflip");
      filters.push(
        `rotate=${visual.rotationDegrees}*PI/180:ow=rotw(iw):oh=roth(ih):c=none`,
        "format=rgba",
        `colorchannelmixer=aa=${visual.opacityPercent / 100}`,
      );

      const clipDurationSeconds = secondsForFrames(
        clip.interval.durationFrames,
        compositionFrameRate,
      );
      const fadeInSeconds = secondsForFrames(visual.fadeInFrames, compositionFrameRate);
      const fadeOutSeconds = secondsForFrames(visual.fadeOutFrames, compositionFrameRate);
      const fadeClockOffset = clipOffsetSeconds - leadInSeconds;
      const hasFades = visual.fadeInFrames > 0 || visual.fadeOutFrames > 0;
      // Use the clip's original clock so split render segments never require
      // a negative fade start time, which FFmpeg does not accept.
      if (hasFades && fadeClockOffset !== 0) {
        filters.push(`setpts=PTS+(${fadeClockOffset})/TB`);
      }
      if (visual.fadeInFrames > 0) {
        filters.push(
          `fade=t=in:st=0:d=${fadeInSeconds}:alpha=1`,
        );
      }
      if (visual.fadeOutFrames > 0) {
        filters.push(
          `fade=t=out:st=${clipDurationSeconds - fadeOutSeconds}:` +
            `d=${fadeOutSeconds}:alpha=1`,
        );
      }
      if (hasFades && fadeClockOffset !== 0) {
        filters.push(`setpts=PTS-(${fadeClockOffset})/TB`);
      }

      const centerX = (1280 * visual.xPercent) / 100 + targetWidth / 2;
      const centerY = (720 * visual.yPercent) / 100 + targetHeight / 2;
      const radians = (visual.rotationDegrees * Math.PI) / 180;
      const rotatedWidth =
        Math.abs(targetWidth * Math.cos(radians)) +
        Math.abs(targetHeight * Math.sin(radians));
      const rotatedHeight =
        Math.abs(targetWidth * Math.sin(radians)) +
        Math.abs(targetHeight * Math.cos(radians));
      const x = centerX - rotatedWidth / 2;
      const y = centerY - rotatedHeight / 2;
      const rectLabel = `clip_rect_${token}`;
      graph.push(
        `[${sourceInputLabel}]${filters.join(",")}[${rectLabel}]`,
        `[${blankLabel}][${rectLabel}]overlay=x=${x}:y=${y}:` +
          `eof_action=pass:shortest=0:format=auto[${unfilteredLabel}]`,
      );
    }

    const effects = await this.buildClipFilterGraph(clip, clip.effects);
    graph.push(
      effects.length === 0
        ? `[${unfilteredLabel}]null[${canvasLabel}]`
        : `[${unfilteredLabel}]${effects.join(",")}[${canvasLabel}]`,
    );
    graph.push(
      `[${canvasLabel}]setpts=PTS-STARTPTS[${layerLabel}]`,
    );
    return graph;
  }

  async buildClipFilterGraph(
    clip: TimelineClipEntity,
    effectStack: readonly VisualEffectStackEntryEntity[],
  ): Promise<ReadonlyArray<string>> {
    //
    if (clip.kind === TimelineClipKind.Audio) {
      throw new TypeError("Visual effects cannot be applied to an audio clip.");
    }

    return this.effectRenderer.renderEffectStack(clip, effectStack);
  }

  async buildFFmpegOperation(
    revision: ImmutableProjectRevisionEntity,
    settings: ProductionSettings,
    sources: readonly OwnedSourceMediaEntity[],
    filterOperations: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<string>> {
    validateSettings(settings);
    if (filterOperations.length === 0 ||
        filterOperations.some((operation) => typeof operation !== "string")) {
      throw new TypeError("FFmpeg operations must be strings.");
    }

    const sourceIds = new Set(sources.map((source) => source.sourceId));
    for (const clip of revision.composition.clips) {
      if (
        clip.kind !== TimelineClipKind.Caption &&
        !sourceIds.has(clip.sourceId)
      ) {
        throw new TypeError(`Clip ${clip.clipId} references an uncaptured source.`);
      }
    }
    for (const source of sources) {
      if (source.ownerAccountId.length === 0 || source.storageObjectId.length === 0) {
        throw new TypeError("Captured source ownership and storage identity are required.");
      }
    }

    const compositionDurationSeconds = projectDurationSeconds(revision.composition);
    if (!(compositionDurationSeconds > 0)) {
      throw new RangeError("The captured revision has no renderable duration.");
    }

    const materialized = await this.materializeCapturedSources(sources);
    try {
      const inputArguments = sources.flatMap((_, index) => [
        ...mediaFileInputArguments(index + 3), "-i", "fd:",
      ]);

      const encoder = this.configureEncoder(
        settings,
        hasAudibleContent(revision.composition, sources),
      );
      const videoArguments = encoder.videoArguments;
      const audioArguments = encoder.audioArguments;
      const operation: string[] = [
        "-hide_banner",
        "-y",
        ...inputArguments,
        "-filter_complex",
        filterOperations.join(";"),
        "-map",
        "[video_out]",
        ...(hasAudibleContent(revision.composition, sources)
          ? ["-map", "[audio_out]"]
          : ["-an"]),
        ...videoArguments,
        ...audioArguments,
        "-t",
        String(compositionDurationSeconds),
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
      ];
      this.materializedSourcesByOperation.set(operation, materialized);
      return operation;
    } catch (error) {
      if (materialized.directory.length > 0) {
        await rm(materialized.directory, { recursive: true, force: true });
      }
      throw error;
    }
  }

  private async materializeCapturedSources(
    sources: readonly OwnedSourceMediaEntity[],
  ): Promise<MaterializedSourceFiles> {
    const pathsBySourceId = new Map<string, string>();
    if (sources.length === 0) {
      return { directory: "", pathsBySourceId };
    }

    const ownerAccountIds = new Set(sources.map((source) => source.ownerAccountId));
    if (ownerAccountIds.size !== 1 || ownerAccountIds.has("")) {
      throw new TypeError("Captured source bytes must come from one job owner.");
    }

    const directory = await mkdtemp(join(tmpdir(), "reelflow-render-inputs-"));
    try {
      for (let index = 0; index < sources.length; index += 1) {
        const source = sources[index];
        if (source === undefined) {
          continue;
        }
        if (
          source.sourceId.length === 0 ||
          source.storageObjectId.length === 0 ||
          pathsBySourceId.has(source.sourceId)
        ) {
          throw new TypeError("Captured source identity is empty or duplicated.");
        }

        const destination = join(directory, `source-${index}`);
        const bytes = await this.artifactStore.readObject(source.storageObjectId);
        await pipeline(
          bytes as Readable,
          createWriteStream(destination, { flags: "wx", mode: 0o600 }),
        );
        pathsBySourceId.set(source.sourceId, destination);
      }
      return { directory, pathsBySourceId };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  private async releaseRenderSourceFiles(
    operation: ReadonlyArray<string>,
  ): Promise<void> {
    const materialized = this.materializedSourcesByOperation.get(operation);
    if (materialized === undefined) {
      return;
    }
    this.materializedSourcesByOperation.delete(operation);
    if (materialized.directory.length > 0) {
      await rm(materialized.directory, { recursive: true, force: true });
    }
  }

  configureEncoder(
    settings: ProductionSettings,
    audibleContent: boolean,
  ): Readonly<{
    codec: string;
    pixelFormat: string;
    width: number;
    height: number;
    frameRate: number;
    preset: string;
    crf: number;
    videoArguments: readonly string[];
    audioArguments: readonly string[];
  }> {
    //
    validateSettings(settings);

    const presets = {
      draft: { preset: "ultrafast", crf: 28 },
      balanced: { preset: "medium", crf: 23 },
      high_quality: { preset: "slow", crf: 18 },
    } as const;
    const quality = presets[settings.quality];

    const configuration = {
      codec: "libx264",
      pixelFormat: "yuv420p",
      width: 1280,
      height: 720,
      frameRate: settings.frameRate,
      preset: quality.preset,
      crf: quality.crf,
      videoArguments: [
        "-c:v",
        "libx264",
        "-preset",
        quality.preset,
        "-crf",
        String(quality.crf),
        "-pix_fmt",
        "yuv420p",
        "-color_range",
        "tv",
        "-r",
        String(settings.frameRate),
        "-vsync",
        "cfr",
      ],
      audioArguments: audibleContent
        ? ["-c:a", "aac"]
        : ["-an"],
    };

    return configuration;
  }

  async startRenderAttempt(
    jobId: string,
    attempt: number,
    operation: ReadonlyArray<string>,
  ): Promise<{
    storageObjectId: string;
    privateOutputPath: string;
    child: ChildProcess;
  }> {
    //
    const key = attemptKey(jobId, attempt);
    const pending = this.pendingAttempts.get(key);
    if (pending === undefined) {
      throw new TypeError("The render attempt has no captured-input context.");
    }

    const staged = await this.artifactStore.createAttemptOutput(jobId, attempt);
    const active: ActiveAttempt = { ...pending, ...staged };
    this.activeAttempts.set(key, active);

    try {
      const child = this.invokeFFmpeg(
        jobId,
        attempt,
        operation,
        staged.privateOutputPath,
      );
      active.child = child;
      return { ...staged, child };
    } catch (error) {
      await this.artifactStore.discardStagedAttemptOutput(staged.storageObjectId);
      this.activeAttempts.delete(key);
      throw error;
    }
  }

  invokeFFmpeg(
    jobId: string,
    attempt: number,
    operation: ReadonlyArray<string>,
    privateOutputPath: string,
  ): ChildProcess {
    //
    const materialized = this.materializedSourcesByOperation.get(operation);
    const inputPaths = materialized === undefined ? [] : [...materialized.pathsBySourceId.values()];
    const child: ChildProcess = withMediaFileDescriptors(inputPaths, (descriptors) =>
      spawn(
        this.runtimeConfig.render_tools.ffmpeg,
        ["-nostats", "-progress", "pipe:1", ...operation, privateOutputPath],
        { stdio: ["ignore", "pipe", "pipe", ...descriptors] },
      ),
    );

    const errorOutput = { tail: "", drain: Promise.resolve() };
    this.renderErrorOutput.set(child, errorOutput);
    const stderr = child.stderr;
    if (stderr !== null) {
      errorOutput.drain = (async () => {
        try {
          for await (const chunk of stderr) {
            errorOutput.tail = (errorOutput.tail + progressChunkBuffer(chunk).toString()).slice(-16384);
          }
        } catch {
          // A missing renderer diagnostic must not hide the actual job outcome.
        }
      })();
    }

    if (child.stdout === null) {
      throw new TypeError("FFmpeg progress output is not connected.");
    }

    const stdout: Readable = child.stdout;
    const key = attemptKey(jobId, attempt);
    const progressTask = this.consumeProgressStream(jobId, attempt, stdout);
    this.progressStreamTasks.set(key, progressTask);
    void progressTask.catch(() => undefined);

    return child;
  }

  private async consumeProgressStream(
    jobId: string,
    attempt: number,
    stdout: Readable,
  ): Promise<void> {
    const key = attemptKey(jobId, attempt);
    try {
      for await (const rawChunk of stdout) {
        try {
          await this.handleProgressData(
            jobId,
            attempt,
            progressChunkBuffer(rawChunk),
          );
        } catch (error) {
          const failure = error instanceof Error
            ? error
            : new Error("The FFmpeg progress checkpoint failed.");
          if (this.pendingProgress.has(key)) {
            try {
              if (await this.retryFailedCheckpoint(jobId, attempt, failure)) {
                continue;
              }
            } catch (retryError) {
              this.progressStreamErrors.set(
                key,
                retryError instanceof Error ? retryError : failure,
              );
              continue;
            }
          }
          this.progressStreamErrors.set(key, failure);
        }
      }
    } catch (error) {
      this.progressStreamErrors.set(
        key,
        error instanceof Error
          ? error
          : new Error("The FFmpeg progress stream could not be read."),
      );
    }
  }

  private async finishProgressStream(jobId: string, attempt: number): Promise<void> {
    const key = attemptKey(jobId, attempt);
    await this.progressStreamTasks.get(key);
    const failure = this.progressStreamErrors.get(key);
    if (failure !== undefined) {
      throw failure;
    }
  }

  async renderTransition(
    revision: ImmutableProjectRevisionEntity,
    transitionId: string,
  ): Promise<ReadonlyArray<string>> {
    const pendingMatches = [...this.pendingAttempts.values()].filter(
      (pending) =>
        pending.revision.revisionId === revision.revisionId &&
        pending.revision.projectId === revision.projectId &&
        pending.job.capturedRevisionId === revision.revisionId,
    );
    if (pendingMatches.length !== 1) {
      throw new TypeError(
        "Transition rendering requires one matching captured job attempt.",
      );
    }

    const pending = pendingMatches[0];
    if (pending === undefined) {
      throw new TypeError("The captured transition attempt is unavailable.");
    }
    const capturedRevision = pending.revision;
    const transition = capturedRevision.composition.transitions.find(
      (candidate) => candidate.transitionId === transitionId,
    );
    if (transition === undefined) {
      throw new TypeError(`Transition ${transitionId} is absent from the captured revision.`);
    }

    const outgoing = capturedRevision.composition.clips.find(
      (clip) => clip.clipId === transition.outgoingClipId,
    );
    const incoming = capturedRevision.composition.clips.find(
      (clip) => clip.clipId === transition.incomingClipId,
    );
    if (outgoing === undefined || incoming === undefined) {
      throw new TypeError("The captured transition references an absent clip.");
    }

    return this.buildRenderOperations(
      capturedRevision.composition,
      pending.settings,
      pending.sources,
    );
  }

  async buildTransitionFilterGraph(
    outgoingClip: TimelineClipEntity,
    incomingClip: TimelineClipEntity,
    transition: TimelineTransitionEntity,
    window: ProjectFrameAlignedInterval,
    compositionFrameRate: number,
    outputFrameRate: number,
  ): Promise<ReadonlyArray<string>> {
    validateFrameInterval(window);

    if (
      outgoingClip.kind === TimelineClipKind.Audio ||
      incomingClip.kind === TimelineClipKind.Audio ||
      outgoingClip.trackId !== incomingClip.trackId ||
      outgoingClip.clipId !== transition.outgoingClipId ||
      incomingClip.clipId !== transition.incomingClipId
    ) {
      throw new TypeError("The transition clips do not match its captured visual cut.");
    }

    const cutFrame =
      outgoingClip.interval.startFrame + outgoingClip.interval.durationFrames;
    if (
      incomingClip.interval.startFrame !== cutFrame ||
      window.startFrame !== cutFrame - Math.floor(transition.durationFrames / 2) ||
      window.durationFrames !== transition.durationFrames
    ) {
      throw new TypeError("The transition window is inconsistent with its captured cut.");
    }
    const windowEnd = window.startFrame + window.durationFrames;
    if (
      window.startFrame < outgoingClip.interval.startFrame ||
      windowEnd > clipEndFrame(incomingClip) ||
      !Number.isFinite(compositionFrameRate) ||
      !Number.isFinite(outputFrameRate) ||
      compositionFrameRate <= 0 ||
      outputFrameRate <= 0
    ) {
      throw new RangeError("The transition window or frame rate is invalid.");
    }

    const labels = this.transitionGraphLabels(transition.transitionId);
    const duration = secondsForFrames(window.durationFrames, compositionFrameRate);
    const transitionName = transitionFilterName(transition);
    return [
      `[${labels.outgoing}]setpts=PTS-STARTPTS,fps=${outputFrameRate},` +
        `format=gbrap,settb=AVTB[${labels.outgoing}_xfade]`,
      `[${labels.incoming}]setpts=PTS-STARTPTS,fps=${outputFrameRate},` +
        `format=gbrap,settb=AVTB[${labels.incoming}_xfade]`,
      `[${labels.outgoing}_xfade][${labels.incoming}_xfade]` +
        `xfade=transition=${transitionName}:duration=${duration}:offset=0,` +
        `format=rgba[${labels.output}]`,
    ];
  }

  async executeRenderOperations(
    renderOperations: ReadonlyArray<string>,
    jobId: string,
    attempt: number,
    privateOutputPath: string,
  ): Promise<void> {
    //
    const child = this.invokeFFmpeg(
      jobId,
      attempt,
      renderOperations,
      privateOutputPath,
    );
    const exitCode = await this.waitForChild(child);
    await this.finishProgressStream(jobId, attempt);
    if (exitCode !== 0) {
      throw new Error("FFmpeg exited unsuccessfully.");
    }
  }

  async verifyOutput(
    privateOutputPath: string,
    settings: ProductionSettings,
    audibleContent: boolean,
    expectedDurationSeconds: number,
  ): Promise<boolean> {
    //
    validateSettings(settings);

    const probe = await this.runTool(this.runtimeConfig.render_tools.ffprobe, [
      "-v",
      "error",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      privateOutputPath,
    ]);
    const parsed: unknown = JSON.parse(probe);
    if (!isRecord(parsed) || !Array.isArray(parsed.streams) || !isRecord(parsed.format)) {
      throw new TypeError("FFprobe returned an invalid media description.");
    }

    const streams = parsed.streams.filter(isRecord);
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    const formatName = parsed.format.format_name;
    const outputDuration = Number(parsed.format.duration);

    if (
      video === undefined ||
      typeof formatName !== "string" ||
      !formatName.split(",").some((name) => name === "mp4" || name === "mov") ||
      video.codec_name !== "h264" ||
      video.width !== 1280 ||
      video.height !== 720 ||
      video.pix_fmt !== "yuv420p" ||
      typeof video.avg_frame_rate !== "string" ||
      this.parseFrameRate(video.avg_frame_rate) !== settings.frameRate ||
      !Number.isFinite(outputDuration) ||
      Math.abs(outputDuration - expectedDurationSeconds) >
        1 / settings.frameRate
    ) {
      return false;
    }

    if (audibleContent && (audio === undefined || audio.codec_name !== "aac")) {
      return false;
    }

    await this.runTool(this.runtimeConfig.render_tools.ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-i",
      privateOutputPath,
      "-f",
      "null",
      "-",
    ]);

    return true;
  }

  async verifyArtifact(
    privateOutputPath: string,
    settings: ProductionSettings,
    audibleContent: boolean,
    expectedDurationSeconds: number,
  ): Promise<boolean> {
    //
    return this.verifyOutput(
      privateOutputPath,
      settings,
      audibleContent,
      expectedDurationSeconds,
    );
  }

  async finalizeArtifact(
    jobId: string,
    attempt: number,
    revisionId: string,
    storageObjectId: string,
    privateOutputPath: string,
    settings: ProductionSettings,
    audibleContent: boolean,
  ): Promise<string> {
    //
    const key = attemptKey(jobId, attempt);
    const active = this.activeAttempts.get(key);
    if (
      active === undefined ||
      active.revision.revisionId !== revisionId ||
      active.storageObjectId !== storageObjectId ||
      active.privateOutputPath !== privateOutputPath
    ) {
      throw new TypeError("Staged output does not belong to this job, attempt, and revision.");
    }

    return this.verifyAndFinalizeArtifact(
      jobId,
      attempt,
      revisionId,
      storageObjectId,
      privateOutputPath,
      settings,
      audibleContent,
      active.expectedDurationSeconds,
    );
  }

  async durablyFinalizeArtifact(storageObjectId: string): Promise<void> {
    //
    if (this.abandonedOutputs.has(storageObjectId)) {
      throw new TypeError("An abandoned staged output cannot be finalized.");
    }

    await this.artifactStore.finalizeAttemptOutput(storageObjectId);
  }

  async verifyAndFinalizeArtifact(
    jobId: string,
    attempt: number,
    revisionId: string,
    storageObjectId: string,
    privateOutputPath: string,
    settings: ProductionSettings,
    audibleContent: boolean,
    expectedDurationSeconds: number,
  ): Promise<string> {
    //
    const key = attemptKey(jobId, attempt);
    const active = this.activeAttempts.get(key);
    if (
      active === undefined ||
      active.revision.revisionId !== revisionId ||
      active.storageObjectId !== storageObjectId ||
      active.privateOutputPath !== privateOutputPath
    ) {
      throw new TypeError("The staged artifact does not match the active captured attempt.");
    }

    if (
      !(await this.verifyOutput(
        privateOutputPath,
        settings,
        audibleContent,
        expectedDurationSeconds,
      ))
    ) {
      throw new TypeError("The staged render failed output verification.");
    }

    await this.durablyFinalizeArtifact(storageObjectId);
    active.finalizedStorageObjectId = storageObjectId;
    return storageObjectId;
  }

  async persistTerminalOutcome(
    jobId: string,
    attempt: number,
    outcome: TerminalOutcome,
  ): Promise<
    Awaited<
      ReturnType<SqliteProductionJobLifecycleRepository["commitTerminalOutcome"]>
    >
  > {
    //
    if (!terminalStates().includes(outcome.state)) {
      throw new TypeError("A terminal outcome must be succeeded, failed, or canceled.");
    }

    const current = await this.lifecycle.readCurrentJob(jobId);
    if (current === null) {
      return null;
    }

    if (isTerminalState(current.state)) {
      return current;
    }

    if (
      current.attemptCount !== attempt ||
      (outcome.diagnostic !== undefined &&
        outcome.diagnostic.attempt !== attempt)
    ) {
      throw new TypeError("Terminal outcome does not match the durable attempt.");
    }

    if (outcome.state === ProductionJobState.Succeeded) {
      const active = this.activeAttempts.get(attemptKey(jobId, attempt));
      if (
        active === undefined ||
        active.finalizedStorageObjectId === undefined ||
        outcome.finalizedStorageObjectId !== active.finalizedStorageObjectId ||
        outcome.artifactRevisionId !== active.revision.revisionId
      ) {
        throw new TypeError(
          "Success requires verified and durably finalized output for this attempt.",
        );
      }

      if (active.revision.revisionId !== current.capturedRevisionId) {
        throw new TypeError(
          "The finalized artifact does not match the job's captured revision.",
        );
      }
    }

    if (
      outcome.state !== ProductionJobState.Succeeded &&
      (outcome.finalizedStorageObjectId !== undefined ||
        outcome.artifactRevisionId !== undefined)
    ) {
      throw new TypeError(
        "Failed and canceled outcomes cannot include an artifact reference.",
      );
    }

    return this.lifecycle.persistTerminalOutcome({
      jobId,
      attempt,
      state: outcome.state,
      ...(outcome.state === ProductionJobState.Succeeded
        ? {
            finalizedStorageObjectId:
              outcome.finalizedStorageObjectId as string,
            artifactRevisionId: outcome.artifactRevisionId as string,
          }
        : {}),
      diagnostic: outcome.diagnostic,
    });
  }

  resolveTerminalRace(
    proposedOutcome: ProductionJobState,
    committedJob: DurableProductionJobLifecycleEntity,
  ): ProductionJobState {
    //
    if (!isTerminalState(proposedOutcome) || !isTerminalState(committedJob.state)) {
      throw new TypeError("Terminal race resolution requires terminal states.");
    }

    if (
      committedJob.state === ProductionJobState.Succeeded &&
      committedJob.artifactId === undefined
    ) {
      throw new TypeError("A committed successful job must have an artifact reference.");
    }
    if (
      committedJob.state !== ProductionJobState.Succeeded &&
      committedJob.artifactId !== undefined
    ) {
      throw new TypeError("A failed or canceled job cannot retain an artifact reference.");
    }

    return committedJob.state;
  }

  async cancellationObserved(jobId: string, attempt: number): Promise<void> {
    //
    if (await this.checkPersistedCancellation(jobId, attempt)) {
      await this.stopCanceledAttempt(jobId, attempt);
    }
  }

  async checkPersistedCancellation(
    jobId: string,
    attempt: number,
  ): Promise<boolean> {
    //
    const job = await this.lifecycle.readCurrentJob(jobId);
    return (
      job === null ||
      (job.attemptCount === attempt && job.state === ProductionJobState.Canceled)
    );
  }

  async stopCanceledAttempt(jobId: string, attempt: number): Promise<void> {
    //
    if (!(await this.checkPersistedCancellation(jobId, attempt))) {
      throw new TypeError("Persisted cancellation is not confirmed for this attempt.");
    }

    const active = this.activeAttempts.get(attemptKey(jobId, attempt));
    if (active === undefined) {
      throw new TypeError("The canceled attempt has no registered process context.");
    }

    if (active.child !== undefined) {
      this.stopActiveAttempt(jobId, attempt, active.child);
    }
    if (active.storageObjectId !== undefined) {
      await this.abandonStagedOutput(active.storageObjectId);
    }
  }

  stopActiveAttempt(
    jobId: string,
    attempt: number,
    child: ChildProcess,
    signal?: NodeJS.Signals,
  ): boolean {
    //
    const active = this.activeAttempts.get(attemptKey(jobId, attempt));
    if (active === undefined || active.child !== child) {
      return false;
    }

    return child.kill(signal);
  }

  async abandonStagedOutput(storageObjectId: string): Promise<void> {
    //
    this.abandonedOutputs.add(storageObjectId);
    await this.artifactStore.discardStagedAttemptOutput(storageObjectId);
  }

  async commitCancellationOutcome(
    ownerAccountId: string,
    jobId: string,
    attempt: number,
  ): Promise<boolean> {
    //
    const job = await this.lifecycle.readCurrentJob(jobId);
    if (job === null || job.ownerAccountId !== ownerAccountId) {
      return false;
    }

    if (isTerminalState(job.state)) {
      return job.state === ProductionJobState.Canceled && job.attemptCount === attempt;
    }
    if (job.attemptCount !== attempt) {
      return false;
    }

    const committed = await this.lifecycle.persistTerminalOutcome({
      jobId,
      attempt,
      state: ProductionJobState.Canceled,
    });
    return committed?.state === ProductionJobState.Canceled;
  }

  async renderProgress(
    jobId: string,
    attempt: number,
    chunk: Uint8Array,
  ): Promise<void> {
    //
    const parsed = this.parseAttemptProgress(jobId, attempt, chunk);
    if (!(await this.onProgressCheckpoint(jobId, attempt, parsed.progress))) {
      throw new Error("The render progress checkpoint was not committed.");
    }
  }

  async handleProgressData(
    jobId: string,
    attempt: number,
    chunk: Buffer,
  ): Promise<void> {
    //
    await this.renderProgress(jobId, attempt, chunk);
  }

  async handleFFmpegProgress(
    jobId: string,
    attempt: number,
    chunk: Uint8Array,
  ): Promise<void> {
    //
    await this.renderProgress(jobId, attempt, chunk);
  }

  async onProgressCheckpoint(
    jobId: string,
    attempt: number,
    progress: ProgressValue,
  ): Promise<boolean> {
    //
    return this.persistProgress(jobId, attempt, progress);
  }

  parseAttemptProgress(
    jobId: string,
    attempt: number,
    chunk: Uint8Array,
  ): { jobId: string; attempt: number; progress: ProgressValue } {
    //
    const key = attemptKey(jobId, attempt);
    const active = this.activeAttempts.get(key);
    if (active === undefined) {
      throw new TypeError("Progress does not match a registered active attempt.");
    }

    const decoder = new TextDecoder();
    const combined = (this.progressBuffers.get(key) ?? "") + decoder.decode(chunk);
    const lines = combined.split(/\r?\n/);
    this.progressBuffers.set(key, lines.pop() ?? "");

    const fields = new Map<string, string>();
    for (const line of lines) {
      const separator = line.indexOf("=");
      if (separator > 0) {
        fields.set(line.slice(0, separator), line.slice(separator + 1));
      }
    }

    let progress: ProgressValue = null;
    if (fields.get("progress") === "end") {
      progress = 1;
    } else {
      const rawOutputTime = fields.get("out_time_us");
      if (rawOutputTime !== undefined) {
        const outputTimeMicroseconds = Number(rawOutputTime);
        if (Number.isFinite(outputTimeMicroseconds) && outputTimeMicroseconds >= 0) {
          const duration = active.expectedDurationSeconds;
          if (duration > 0) {
            progress = Math.min(
              1,
              outputTimeMicroseconds / 1_000_000 / duration,
            );
          }
        }
      }
    }

    return { jobId, attempt, progress };
  }

  async persistProgress(
    jobId: string,
    attempt: number,
    progress: ProgressValue,
  ): Promise<boolean> {
    //
    if (progress !== null && !fraction(progress)) {
      throw new RangeError("Progress must be null or a fraction from zero through one.");
    }

    const key = attemptKey(jobId, attempt);
    if (!this.activeAttempts.has(key)) {
      throw new TypeError("Progress does not match a registered active attempt.");
    }

    this.pendingProgress.set(key, progress);
    const committed = await this.lifecycle.persistProgressCheckpoint(
      jobId,
      attempt,
      progress,
    );
    if (committed) {
      this.pendingProgress.delete(key);
      this.progressStreamErrors.delete(key);
    }
    return committed;
  }

  async reportProgress(
    jobId: string,
    attempt: number,
    progress: ProgressValue,
  ): Promise<boolean> {
    //
    return this.persistProgress(jobId, attempt, progress);
  }

  async retryFailedCheckpoint(
    jobId: string,
    attempt: number,
    error: Error,
  ): Promise<boolean> {
    //
    // The retry retries the persisted checkpoint; the previous write error does not alter progress data.
    void error;
    const key = attemptKey(jobId, attempt);
    const progress = this.pendingProgress.get(key);
    if (progress === undefined) {
      return false;
    }

    return this.persistProgress(jobId, attempt, progress);
  }

  async beginAttempt(jobId: string, attempt: number): Promise<boolean> {
    //
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 3) {
      throw new RangeError("Attempt must be an integer from one through three.");
    }

    return this.lifecycle.recordAttemptStart(jobId, attempt);
  }

  async startAttempt(
    job: DurableProductionJobLifecycleEntity,
    attempt: number,
    operation: ReadonlyArray<string>,
    privateOutputPath: string,
  ): Promise<ChildProcess> {
    //
    if (job.state !== ProductionJobState.Processing) {
      throw new TypeError("Only a durably claimed job can start an attempt.");
    }

    if (!(await this.beginAttempt(job.jobId, attempt))) {
      throw new TypeError("The attempt-state update did not commit.");
    }

    return this.invokeFFmpeg(job.jobId, attempt, operation, privateOutputPath);
  }

  async retryInterruptedAttempt(
    jobId: string,
    attempt: number,
    failure: { retryable: boolean; diagnostic: ProductionFailureDiagnostic },
  ): Promise<ProductionJobState> {
    //
    if (failure.diagnostic.attempt !== attempt) {
      throw new TypeError("The failure diagnostic belongs to another attempt.");
    }

    const current = await this.lifecycle.readCurrentJob(jobId);
    if (current === null) {
      throw new TypeError("The interrupted durable job no longer exists.");
    }
    if (isTerminalState(current.state)) {
      return current.state;
    }
    if (current.attemptCount !== attempt) {
      throw new TypeError("The interruption does not match the durable attempt.");
    }

    if (
      failure.retryable &&
      attempt < 3 &&
      (await this.lifecycle.markRetryEligible(jobId, attempt, true))
    ) {
      return ProductionJobState.Queued;
    }

    const failed = await this.lifecycle.persistTerminalOutcome({
      jobId,
      attempt,
      state: ProductionJobState.Failed,
      diagnostic: failure.diagnostic,
    });
    if (failed === null) {
      throw new Error("The terminal failure was not committed.");
    }
    return failed.state;
  }

  async handleInterruptedAttempt(
    jobId: string,
    attempt: number,
    failure: { retryable: boolean; diagnostic: ProductionFailureDiagnostic },
  ): Promise<ProductionJobState> {
    //
    return this.retryInterruptedAttempt(jobId, attempt, failure);
  }

  async processRetryEligibleJob(jobId: string): Promise<void> {
    //
    const claimed = await this.lifecycle.claimJob(jobId);
    if (claimed === null) {
      return;
    }

    await this.processJobAttempt(claimed, claimed.attemptCount + 1);
  }

  async makeJobRetryable(
    jobId: string,
    attempt: number,
    failure: {
      retryable: boolean;
      interrupted: boolean;
      diagnostic?: ProductionFailureDiagnostic;
    },
  ): Promise<boolean> {
    //
    const current = await this.lifecycle.readCurrentJob(jobId);
    if (current === null) {
      return false;
    }
    if (isTerminalState(current.state)) {
      return false;
    }
    if (current.attemptCount !== attempt) {
      throw new TypeError("Retry request does not match the durable attempt.");
    }

    if ((failure.retryable || failure.interrupted) && attempt < 3) {
      return this.lifecycle.markRetryEligible(jobId, attempt, true);
    }

    const diagnostic =
      failure.diagnostic ??
      diagnosticForAttempt(attempt, "The production attempt reached a terminal failure.");
    const failed = await this.lifecycle.persistTerminalOutcome({
      jobId,
      attempt,
      state: ProductionJobState.Failed,
      diagnostic,
    });
    return failed?.state === ProductionJobState.Failed;
  }

  retryRecoveryInitialization(error: unknown): void {
    //
    // Recovery always retries from the durable job records regardless of the startup failure value.
    void error;
    this.scheduleInitializationRetry(() => this.processStarted());
  }

  retryQueueBinding(error: unknown): void {
    //
    // Queue binding retries the registration operation and does not branch on the prior error.
    void error;
    this.scheduleInitializationRetry(() => this.queueReady());
  }

  scheduleQueueInitializationRetry(error: unknown): void {
    //
    this.retryQueueBinding(error);
  }

  async recoverOriginalJob(
    job: DurableProductionJobLifecycleEntity,
  ): Promise<void> {
    if (job.attemptCount >= 3 && !isTerminalState(job.state)) {
      const diagnostic = diagnosticForAttempt(
        3,
        "The production job exhausted its allowed attempts during recovery.",
      );
      if (diagnostic === undefined) {
        throw new TypeError("An exhausted production job requires a diagnostic.");
      }
      const failed = await this.lifecycle.persistTerminalOutcome({
        jobId: job.jobId,
        attempt: 3,
        state: ProductionJobState.Failed,
        diagnostic,
      });
      if (failed === null || !isTerminalState(failed.state)) {
        throw new Error("Exhausted recovery work could not be committed as failed.");
      }
      return;
    }

    const captured = await this.lifecycle
      .loadCapturedInputs(job.jobId)
      .catch((error: unknown) => {
        if (error instanceof TypeError) {
          // Keep malformed captured data durable for the claimed attempt path,
          // which records a terminal failure against the original job.
          return null;
        }
        throw error;
      });

    if (
      captured === null ||
      captured.job.jobId !== job.jobId ||
      captured.job.capturedRevisionId !== job.capturedRevisionId ||
      captured.revision.revisionId !== job.capturedRevisionId ||
      captured.job.projectId !== job.projectId ||
      captured.job.ownerAccountId !== job.ownerAccountId ||
      captured.job.submittedAtUtc !== job.submittedAtUtc
    ) {
      // Do not stall startup or substitute current project data. The durable
      // claim path will fail this original job with an attempt-scoped diagnostic.
      return;
    }
  }

  private scheduleInitializationRetry(operation: () => Promise<void>): void {
    if (this.initializationRetryTimer !== undefined) {
      clearTimeout(this.initializationRetryTimer);
    }

    this.initializationRetryTimer = setTimeout(() => {
      this.initializationRetryTimer = undefined;
      void operation();
    }, 1000);
  }

  private waitForChild(child: ChildProcess): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        if (code === null) {
          reject(new Error("FFmpeg closed without an exit code."));
          return;
        }
        resolve(code);
      });
    });
  }

  private runTool(executable: string, arguments_: readonly string[]): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(executable, [...arguments_], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      const stdout = child.stdout;
      if (stdout === null) {
        reject(new TypeError("The media tool's standard output is unavailable."));
        return;
      }

      const chunks: string[] = [];
      const readOutput = async (): Promise<string> => {
        for await (const rawChunk of stdout) {
          chunks.push(progressChunkBuffer(rawChunk).toString("utf8"));
        }
        return chunks.join("");
      };
      const outputPromise = readOutput();
      child.once("error", reject);
      child.once("close", (code) => {
        if (code !== 0) {
          reject(new Error("The media verification command failed."));
          return;
        }
        void outputPromise.then(resolve, reject);
      });
    });
  }

  private parseFrameRate(value: string): number | null {
    const [numeratorText, denominatorText] = value.split("/");
    const numerator = Number(numeratorText);
    const denominator = Number(denominatorText);

    if (
      !Number.isFinite(numerator) ||
      !Number.isFinite(denominator) ||
      denominator === 0
    ) {
      return null;
    }

    const rate = numerator / denominator;
    return Number.isInteger(rate) ? rate : null;
  }

  private async buildAudioFilter(
    clip: TimelineClipEntity,
    mix: AudioClipMixProperties,
    startSeconds: number,
    durationSeconds: number,
    trackGain: number,
    inputLabel: string,
    outputLabel: string,
    trackEnvelopePoints: readonly AudioEnvelopePoint[],
  ): Promise<string> {
    if (
      clip.kind !== TimelineClipKind.Audio &&
      clip.kind !== TimelineClipKind.Video
    ) {
      throw new TypeError("Only audio and video clips can contribute clip audio.");
    }

    const speed = clipPlaybackSpeed(clip);
    const sourceStart = clipSourceStart(clip);
    const clipGain = envelopeExpression(
      mix.envelopePoints,
      mix.muted ? 0 : mix.gainPercent / 100,
    );
    const trackGainExpression = envelopeExpression(
      trackEnvelopePoints,
      1,
      startSeconds,
    );
    const fadeInStartGain = (mix.fadeInStartGainPercent ?? 0) / 100;
    const fadeInEndGain = (mix.fadeInEndGainPercent ?? 100) / 100;
    const fadeInExpression = mix.fadeInSeconds > 0
      ? `if(lt(t,${mix.fadeInSeconds}),${fadeInStartGain}+` +
        `(${fadeInEndGain}-${fadeInStartGain})*min(1,max(0,t/${mix.fadeInSeconds})),` +
        `${fadeInEndGain})`
      : "1";
    const fadeOutStartGain = (mix.fadeOutStartGainPercent ?? 100) / 100;
    const fadeOutEndGain = (mix.fadeOutEndGainPercent ?? 0) / 100;
    const fadeOutStartSeconds = durationSeconds - mix.fadeOutSeconds;
    const fadeOutExpression = mix.fadeOutSeconds > 0
      ? `if(lt(t,${fadeOutStartSeconds}),${fadeOutStartGain},` +
        `if(lt(t,${durationSeconds}),${fadeOutStartGain}+` +
        `(${fadeOutEndGain}-${fadeOutStartGain})*min(1,max(0,(t-${fadeOutStartSeconds})/${mix.fadeOutSeconds})),` +
        `${fadeOutEndGain}))`
      : "1";
    const combinedGain =
      `min(1,max(0,(${clipGain})*(${fadeInExpression})*(${fadeOutExpression})*` +
      `(${trackGain})*(${trackGainExpression})))`;
    const filters = [
      `atrim=start=${sourceStart}:duration=${durationSeconds * speed}`,
      `asetpts=(PTS-STARTPTS)/${speed}`,
      "aresample=48000",
      `volume='${combinedGain}':eval=frame`,
    ];
    filters.push(
      `adelay=delays=${Math.round(startSeconds * 1000)}:all=1`,
    );

    return `[${inputLabel}]${filters.join(",")}[${outputLabel}]`;
  }

}

// The editor-only accepted-clip transition cleanup flow belongs to the browser authoring controllers.
//
