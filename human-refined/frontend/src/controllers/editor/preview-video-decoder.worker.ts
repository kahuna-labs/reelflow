import { createFile, DataStream, MP4BoxBuffer, type Sample, type Track, type VisualSampleEntry } from "mp4box";

type Request = { id: number; clipId: string; sourceId: string; blob: Blob; time: number };
type VideoSource = { samples: Sample[]; config: VideoDecoderConfig; timeOffset: number };
class SourceDecodingError extends Error {}
type DecoderState = {
  sourceId: string;
  decoder: VideoDecoder;
  frames: VideoFrame[];
  next: number;
  lastTime: number;
  error: Error | null;
  wake: (() => void) | null;
  flushing: boolean;
  flushed: boolean;
};

const worker = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void };
const sources = new Map<string, Promise<VideoSource>>();
const states = new Map<string, DecoderState>();
const queues = new Map<string, Promise<void>>();

async function readSource(blob: Blob): Promise<VideoSource> {
  if (typeof VideoDecoder === "undefined" || typeof EncodedVideoChunk === "undefined") throw new Error("WebCodecs is unavailable.");
  // MP4Box currently extracts complete sample data, so avoid unbounded memory use.
  if (blob.size > 256 * 1024 * 1024) throw new Error("Video is too large for worker decoding.");
  const file = createFile(true);
  const samples: Sample[] = [];
  let track: Track | undefined;
  let parsingError = "";
  file.onError = (_module, message) => { parsingError = message; };
  file.onReady = (info) => {
    track = info.videoTracks[0];
    if (track !== undefined) {
      file.setExtractionOptions(track.id, undefined, { nbSamples: 1000 });
      file.start();
    }
  };
  file.onSamples = (_id, _user, extracted) => { samples.push(...extracted); };
  file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(await blob.arrayBuffer(), 0));
  file.flush();
  if (parsingError || track === undefined || samples.length === 0 || samples.some((sample) => sample.data === undefined)) {
    throw new Error(parsingError || "Unsupported or incomplete MP4 video.");
  }
  const videoTrack = track as Track;
  const identityMatrix = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];
  if (Array.from(videoTrack.matrix).some((value, index) => value !== identityMatrix[index])) {
    throw new Error("Video track transformation requires the browser video element.");
  }
  const edits = videoTrack.edits ?? [];
  if (edits.some((edit) => edit.media_rate_integer !== 1 || edit.media_rate_fraction !== 0) || edits.filter((edit) => edit.media_time >= 0).length > 1) {
    throw new Error("Unsupported MP4 edit list.");
  }
  const leadingSeconds = edits.filter((edit) => edit.media_time < 0).reduce((sum, edit) => sum + edit.segment_duration / videoTrack.movie_timescale, 0);
  const mediaStart = edits.find((edit) => edit.media_time >= 0)?.media_time ?? 0;
  const entry = samples[0].description as VisualSampleEntry;
  const box = entry.avcC ?? entry.hvcC ?? entry.vpcC ?? entry.av1C;
  if (box === undefined) throw new Error("Unsupported video codec configuration.");
  const stream = new DataStream();
  (box as unknown as { write(stream: DataStream): void }).write(stream);
  const config: VideoDecoderConfig = {
    codec: videoTrack.codec,
    codedWidth: videoTrack.video?.width,
    codedHeight: videoTrack.video?.height,
    description: stream.buffer.slice(8, stream.byteLength),
    optimizeForLatency: false,
  };
  if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error("Video codec is not supported by WebCodecs.");
  return { samples, config, timeOffset: mediaStart / videoTrack.timescale - leadingSeconds };
}

function resetState(clipId: string, sourceId: string, source: VideoSource, target: number): DecoderState {
  const previous = states.get(clipId);
  if (previous !== undefined) {
    if (previous.decoder.state !== "closed") previous.decoder.close();
    for (const frame of previous.frames) frame.close();
  }
  let start = 0;
  for (let index = 0; index < source.samples.length; index++) {
    const sample = source.samples[index];
    if (sample.is_sync && sample.cts / sample.timescale <= target) start = index;
  }
  const state = {} as DecoderState;
  Object.assign(state, { sourceId, frames: [], next: start, lastTime: -Infinity, error: null, wake: null, flushing: false, flushed: false });
  state.decoder = new VideoDecoder({
    output: (frame) => { state.frames.push(frame); state.wake?.(); },
    error: (error) => { state.error = error; state.wake?.(); },
  });
  state.decoder.configure(source.config);
  states.set(clipId, state);
  return state;
}

async function decode(request: Request): Promise<ImageBitmap> {
  let sourcePromise = sources.get(request.sourceId);
  if (sourcePromise === undefined) {
    sourcePromise = readSource(request.blob);
    sources.set(request.sourceId, sourcePromise);
  }
  let source: VideoSource;
  try {
    source = await sourcePromise;
  } catch (error) {
    if (sources.get(request.sourceId) === sourcePromise) sources.delete(request.sourceId);
    throw new SourceDecodingError(error instanceof Error ? error.message : "Video source could not be prepared.");
  }
  const target = Math.max(0, request.time + source.timeOffset) * 1_000_000;
  let state = states.get(request.clipId);
  if (state === undefined || state.sourceId !== request.sourceId || state.error !== null || state.decoder.state === "closed" ||
    target < state.lastTime || target - state.lastTime > 2_000_000) {
    state = resetState(request.clipId, request.sourceId, source, target / 1_000_000);
  }
  state.lastTime = target;
  const deadline = performance.now() + 10000;
  while (true) {
    if (state.error !== null) throw state.error;
    state.frames.sort((a, b) => a.timestamp - b.timestamp);
    while (state.frames.length > 1 && state.frames[1].timestamp <= target) state.frames.shift()!.close();
    const first = state.frames[0];
    if (first !== undefined && (state.frames.length > 1 || state.flushed || (first.duration !== null && first.timestamp + first.duration > target))) {
      return createImageBitmap(first);
    }
    while (state.next < source.samples.length && state.decoder.decodeQueueSize < 16) {
      const sample = source.samples[state.next++];
      state.decoder.decode(new EncodedVideoChunk({
        type: sample.is_sync ? "key" : "delta",
        timestamp: Math.round(sample.cts * 1_000_000 / sample.timescale),
        duration: Math.round(sample.duration * 1_000_000 / sample.timescale),
        data: sample.data!,
      }));
    }
    if (state.next === source.samples.length && !state.flushed && !state.flushing) {
      state.flushing = true;
      const flushingState = state;
      void flushingState.decoder.flush().then(() => {
        flushingState.flushing = false;
        flushingState.flushed = true;
        flushingState.wake?.();
      }, (error: unknown) => {
        flushingState.flushing = false;
        flushingState.error = error instanceof Error ? error : new Error("Video decoder flush failed.");
        flushingState.wake?.();
      });
    }
    if (state.flushed || performance.now() > deadline) throw new Error("Video frame could not be decoded.");
    const waiting = state;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { waiting.wake = null; resolve(); }, 50);
      waiting.wake = () => { clearTimeout(timer); waiting.wake = null; resolve(); };
    });
  }
}

worker.onmessage = (event): void => {
  const request = event.data;
  const previous = queues.get(request.clipId) ?? Promise.resolve();
  const work = previous.then(async () => {
    try {
      const bitmap = await decode(request);
      worker.postMessage({ id: request.id, bitmap }, [bitmap]);
    } catch (error) {
      worker.postMessage({ id: request.id, error: error instanceof Error ? error.message : "Worker video decoding failed.", frameError: !(error instanceof SourceDecodingError) });
    }
  });
  queues.set(request.clipId, work);
  void work.finally(() => { if (queues.get(request.clipId) === work) queues.delete(request.clipId); });
};
