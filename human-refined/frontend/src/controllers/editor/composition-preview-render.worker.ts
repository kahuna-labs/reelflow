import { CompositionPreviewFrameRenderer, type FrameRenderSurfaces } from "./composition-preview-frame-renderer";
import type { PreviewWorkerRequest, PreviewWorkerResponse } from "./composition-preview-worker-protocol";

const width = 640;
const height = 360;
const canvas = new OffscreenCanvas(width, height);
const layerCanvas = new OffscreenCanvas(width, height);
const outputCanvas = new OffscreenCanvas(1280, 720);
const renderer = new CompositionPreviewFrameRenderer(width, height);
const worker = self as unknown as {
  onmessage: ((event: MessageEvent<PreviewWorkerRequest>) => void) | null;
  postMessage(message: PreviewWorkerResponse, transfer?: Transferable[]): void;
};

worker.onmessage = (event): void => {
  const { id, composition, frame, activeTransitions, transitions, images } = event.data;
  try {
    const context = canvas.getContext("2d");
    const layerContext = layerCanvas.getContext("2d");
    if (context === null || layerContext === null) throw new Error("Preview drawing is unavailable.");
    const surfaces: FrameRenderSurfaces = {
      canvas,
      canvasContext: context,
      layerCanvas,
      layerCanvasContext: layerContext,
    };
    renderer.renderVisualLayersWithFrames(
      { composition, playheadFrame: frame, activeTransitions },
      surfaces,
      new Map(images),
      new Map(transitions),
    );
    const outputContext = outputCanvas.getContext("2d");
    if (outputContext === null) throw new Error("Preview output is unavailable.");
    outputContext.drawImage(canvas, 0, 0, outputCanvas.width, outputCanvas.height);
    const pixels = outputContext.getImageData(0, 0, outputCanvas.width, outputCanvas.height);
    worker.postMessage({ id, pixels }, [pixels.data.buffer]);
  } catch (error) {
    worker.postMessage({ id, error: error instanceof Error ? error.message : "Preview worker failed." });
  } finally {
    for (const [, image] of images) image.close();
  }
};
