import type { PreviewWorkerRequest, PreviewWorkerResponse } from "./composition-preview-worker-protocol";

export class CompositionPreviewWorkerClient {
  private readonly worker: Worker;
  private pending: { id: number; resolve(pixels: ImageData): void; reject(error: Error): void } | null = null;
  private nextId = 1;
  private closed = false;

  constructor() {
    this.worker = new Worker(new URL("./composition-preview-render.worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (event: MessageEvent<PreviewWorkerResponse>) => {
      const pending = this.pending;
      if (pending === null || event.data.id !== pending.id) return;
      this.pending = null;
      if ("error" in event.data) pending.reject(new Error(event.data.error));
      else pending.resolve(event.data.pixels);
    };
    this.worker.onerror = () => this.close();
    this.worker.onmessageerror = () => this.close();
  }

  get available(): boolean { return !this.closed && this.pending === null; }

  render(request: Omit<PreviewWorkerRequest, "id">): Promise<ImageData> {
    if (!this.available) return Promise.reject(new Error("Preview worker is unavailable."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending = { id, resolve, reject };
      try {
        this.worker.postMessage({ ...request, id }, request.images.map(([, image]) => image));
      } catch (error) {
        this.pending = null;
        reject(error);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    this.pending?.reject(new Error("Preview worker stopped."));
    this.pending = null;
  }
}
