import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import type {
  TimelineClipEntity,
  TimelineTransitionEntity,
} from "../backend/src/domain/composition";
import { ProjectFrameRate, VisualTransitionKind } from "../backend/src/domain/enums";
import { ProductionRenderWorker } from "../backend/src/worker/production-render-worker";
import { CompositionOutputEffectRenderer } from "../backend/src/worker/rendering/composition-output-effect-renderer";

const execFileAsync = promisify(execFile);
const compositionFrameRate = ProjectFrameRate.F25;
const outputFrameRates = [ProjectFrameRate.F24, ProjectFrameRate.F25, ProjectFrameRate.F30];

function imageClip(clipId: string, startFrame: number): TimelineClipEntity {
  return {
    kind: "image",
    clipId,
    trackId: "picture",
    interval: { startFrame, durationFrames: 50 },
    sourceId: `${clipId}-source`,
    visual: {
      xPercent: 0,
      yPercent: 0,
      widthPercent: 100,
      heightPercent: 100,
      rotationDegrees: 0,
      flipHorizontal: false,
      flipVertical: false,
      opacityPercent: 100,
      fit: "contain",
      crop: { x: 0, y: 0, width: 1, height: 1 },
      fadeInFrames: 0,
      fadeOutFrames: 0,
    },
    effects: [],
  };
}

async function transitionGraph(kind: VisualTransitionKind, outputFrameRate: ProjectFrameRate) {
  const outgoing = imageClip("outgoing", 0);
  const incoming = imageClip("incoming", 50);
  const transition: TimelineTransitionEntity = {
    transitionId: "transition",
    outgoingClipId: outgoing.clipId,
    incomingClipId: incoming.clipId,
    kind,
    durationFrames: 25,
    ...(kind === VisualTransitionKind.DipToSolidColor
      ? { dipColor: { red: 12, green: 34, blue: 56 } }
      : {}),
  };
  const worker = new ProductionRenderWorker(
    {} as never,
    new CompositionOutputEffectRenderer(),
    {} as never,
    {} as never,
  );
  return worker.buildTransitionFilterGraph(
    outgoing,
    incoming,
    transition,
    { startFrame: 38, durationFrames: 25 },
    compositionFrameRate,
    outputFrameRate,
  );
}

test("transition inputs restore constant frame rate after timestamp normalization", async () => {
  for (const frameRate of outputFrameRates) {
    for (const kind of Object.values(VisualTransitionKind)) {
      const operations = await transitionGraph(kind, frameRate);
      assert.equal(operations.length, 3);
      for (const operation of operations.slice(0, 2)) {
        assert.match(operation, new RegExp(
          `setpts=PTS-STARTPTS,fps=${frameRate},format=gbrap,settb=AVTB\\[`,
        ));
      }
      assert.match(operations[2], /:duration=1:offset=0,/);
    }
  }
});

for (const frameRate of outputFrameRates) {
  for (const kind of Object.values(VisualTransitionKind)) {
    test(`renders ${kind} at ${frameRate} fps from retimed and unequal-rate inputs`, async () => {
      const operations = await transitionGraph(kind, frameRate);
      const token = Buffer.from("transition", "utf8").toString("hex");
      const graph = [
        `color=c=red:s=64x36:r=24:d=2,` +
          `select='not(eq(mod(n,3),1))',setpts=PTS+2/TB[transition_out_${token}]`,
        `color=c=blue:s=64x36:r=30000/1001:d=2,` +
          `setpts=PTS+5/TB[transition_in_${token}]`,
        ...operations,
      ];
      const rendered = await execFileAsync(process.env.FFMPEG_PATH ?? "ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-filter_complex_threads", "1",
        "-filter_complex", graph.join(";"),
        "-map", `[transition_${token}]`, "-t", "1",
        "-fps_mode", "passthrough", "-f", "framemd5", "pipe:1",
      ], { encoding: "utf8", timeout: 30_000 });
      assert.match(rendered.stdout, new RegExp(`#tb 0: 1/${frameRate}`));
      const frames = rendered.stdout.split("\n")
        .filter((line) => line.length > 0 && !line.startsWith("#"))
        .map((line) => line.split(",").map((value) => value.trim()));
      assert.equal(frames.length, frameRate);
      for (const [index, frame] of frames.entries()) {
        assert.equal(Number(frame[2]), index);
        assert.equal(Number(frame[3]), 1);
      }
    });
  }
}
