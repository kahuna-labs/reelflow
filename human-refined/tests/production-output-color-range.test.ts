import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";
import type { ProjectCompositionConsistencyAggregate } from "../backend/src/domain/composition";
import { ProjectFrameRate } from "../backend/src/domain/enums";
import type { OwnedSourceMediaEntity } from "../backend/src/domain/media";
import type { ProductionSettings } from "../backend/src/domain/production";
import { ProductionRenderWorker } from "../backend/src/worker/production-render-worker";
import { CompositionOutputEffectRenderer } from "../backend/src/worker/rendering/composition-output-effect-renderer";

const execFileAsync = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH ?? "ffprobe";

for (const frameRate of [ProjectFrameRate.F24, ProjectFrameRate.F25, ProjectFrameRate.F30]) {
  test(`production converts full-range JPEG colors to verified yuv420p at ${frameRate} fps`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "reelflow-production-color-range-"));
    try {
      const imagePath = join(directory, "black-and-white.jpg");
      const outputPath = join(directory, "production.mp4");
      await execFileAsync(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
        "color=c=black:s=64x36:r=1,drawbox=x=32:y=0:w=32:h=36:color=white:t=fill",
        "-frames:v", "1", "-pix_fmt", "yuvj420p", "-update", "1", imagePath,
      ], { timeout: 30_000 });
      const sourcePixels = await execFileAsync(ffmpeg, [
        "-v", "error", "-i", imagePath, "-frames:v", "1",
        "-pix_fmt", "yuvj420p", "-f", "rawvideo", "pipe:1",
      ], { encoding: "buffer", timeout: 10_000 });
      assert.ok(Math.abs(sourcePixels.stdout[18 * 64 + 16]) <= 2, `Source black: ${sourcePixels.stdout[18 * 64 + 16]}`);
      assert.ok(Math.abs(sourcePixels.stdout[18 * 64 + 48] - 255) <= 2, `Source white: ${sourcePixels.stdout[18 * 64 + 48]}`);
      const bytes = await readFile(imagePath);
      const source: OwnedSourceMediaEntity = {
        sourceId: "jpeg-source",
        ownerAccountId: "owner",
        filename: "black-and-white.jpg",
        byteSize: bytes.length,
        sha256Hex: createHash("sha256").update(bytes).digest("hex"),
        storageObjectId: "jpeg-object",
        metadata: { kind: "image", width: 64, height: 36 },
      };
      const composition: ProjectCompositionConsistencyAggregate = {
        canvas: { width: 1280, height: 720, backgroundColor: { red: 0, green: 0, blue: 0 } },
        frameRate: ProjectFrameRate.F30,
        tracks: [{ trackId: "picture", kind: "visual", name: "Picture", locked: false, muted: false, visible: true }],
        clips: [{
          clipId: "jpeg-clip",
          trackId: "picture",
          kind: "image",
          sourceId: source.sourceId,
          interval: { startFrame: 0, durationFrames: 30 },
          visual: {
            xPercent: 0,
            yPercent: 0,
            widthPercent: 25,
            heightPercent: 25,
            rotationDegrees: 0,
            flipHorizontal: false,
            flipVertical: false,
            opacityPercent: 100,
            fit: "cover",
            crop: { x: 0, y: 0, width: 1, height: 1 },
            fadeInFrames: 0,
            fadeOutFrames: 0,
          },
          effects: [],
        }],
        transitions: [],
      };
      const settings: ProductionSettings = {
        outputFilename: "production.mp4",
        resolution: { width: 1280, height: 720 },
        frameRate,
        quality: "balanced",
      };
      const config: RuntimeConfig = {
        application: { origin: "http://localhost:5173", api_origin: "http://localhost:4174", listen_host: "127.0.0.1", listen_port: 4174 },
        sqlite: { file: join(directory, "unused.sqlite") },
        private_storage: { source_and_package_root: directory, production_artifact_root: directory },
        render_tools: { ffmpeg, ffprobe },
      };
      const worker = new ProductionRenderWorker({} as never, new CompositionOutputEffectRenderer(), {} as never, config);
      const graph = await worker.buildRenderOperations(composition, settings, [source]);
      const encoder = worker.configureEncoder(settings, false);
      await execFileAsync(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-filter_complex_threads", "1",
        "-i", imagePath, "-filter_complex", graph.join(";"), "-map", "[video_out]",
        ...encoder.videoArguments, ...encoder.audioArguments, "-t", "1", outputPath,
      ], { timeout: 30_000 });
      const probe = await execFileAsync(ffprobe, [
        "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=pix_fmt,color_range,avg_frame_rate", "-of", "json", outputPath,
      ]);
      const video = JSON.parse(probe.stdout).streams[0];
      assert.equal(video.pix_fmt, "yuv420p");
      assert.equal(video.color_range, "tv");
      assert.equal(video.avg_frame_rate, `${frameRate}/1`);
      assert.equal(await worker.verifyOutput(outputPath, settings, false, 1), true);
      assert.equal(await worker.verifyOutput(outputPath, settings, true, 1), false);
      assert.equal(await worker.verifyOutput(outputPath, settings, false, 2), false);
      assert.equal(await worker.verifyOutput(outputPath, {
        ...settings, frameRate: frameRate === 30 ? 25 : 30,
      }, false, 1), false);
      const decoded = await execFileAsync(ffmpeg, [
        "-v", "error", "-ss", "0.5", "-i", outputPath, "-vf", "crop=1280:2:0:120",
        "-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo", "pipe:1",
      ], { encoding: "buffer", timeout: 10_000 });
      assert.ok(Math.abs(decoded.stdout[80] - 16) <= 2, `Black must be converted, not just relabeled: ${decoded.stdout[80]}`);
      assert.ok(Math.abs(decoded.stdout[240] - 235) <= 2, `White must be converted, not just relabeled: ${decoded.stdout[240]}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
