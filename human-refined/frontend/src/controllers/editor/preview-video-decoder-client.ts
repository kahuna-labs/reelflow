type DecoderResponse = { id: number; bitmap: ImageBitmap } | { id: number; error: string; frameError?: boolean };

class PreviewDecoderRequestCanceled extends Error {}
export class PreviewFrameDecodeError extends Error {
  constructor(message: string, readonly timedOut = false) { super(message); }
}

/** Owns the playback decoder worker; manual seeking continues to use the video element. */
export class PreviewVideoDecoderClient {
  private worker: Worker | null = null;
  private disposed = false;
  private nextId = 1;
  private readonly unavailableSources = new Set<string>();
  private readonly decodedSources = new Set<string>();
  private readonly pending = new Map<number, { resolve(value: ImageBitmap): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();

  constructor() {
    this.startWorker();
  }

  private startWorker(): void {
    try {
      this.worker = new Worker(new URL("./preview-video-decoder.worker.ts", import.meta.url), { type: "module" });
      this.worker.onmessage = (event: MessageEvent<DecoderResponse>) => {
        const pending = this.pending.get(event.data.id);
        if (pending === undefined) {
          if ("bitmap" in event.data) event.data.bitmap.close();
          return;
        }
        this.pending.delete(event.data.id);
        clearTimeout(pending.timer);
        if ("error" in event.data) pending.reject(event.data.frameError
          ? new PreviewFrameDecodeError(event.data.error)
          : new Error(event.data.error));
        else pending.resolve(event.data.bitmap);
      };
      this.worker.onerror = (event) => {
        console.error("[Preview decoder] Worker error:", event.message);
        this.close(new Error("Video decoder worker crashed."));
      };
      this.worker.onmessageerror = () => {
        console.error("[Preview decoder] Could not read a worker response.");
        this.close(new Error("Video decoder worker response was invalid."));
      };
    } catch (error) {
      console.error("[Preview decoder] Could not start the worker:", error);
      this.worker = null;
    }
  }

  get available(): boolean {
    return this.worker !== null;
  }

  beginPlayback(): void {
    this.unavailableSources.clear();
  }

  async decode(clipId: string, sourceId: string, blob: Blob, time: number): Promise<ImageBitmap> {
    if (this.worker === null && !this.disposed) this.startWorker();
    if (this.worker === null || this.unavailableSources.has(sourceId)) throw new Error("Worker decoding unavailable.");
    const worker = this.worker;
    const id = this.nextId++;
    try {
      const decoded = await new Promise<ImageBitmap>((resolve, reject) => {
        const timer = setTimeout(() => {
          console.error("[Preview decoder] Worker timed out while decoding a video frame.");
          this.close(this.decodedSources.has(sourceId)
            ? new PreviewFrameDecodeError("Video frame decoding timed out.", true)
            : new Error("Video decoder worker timed out."));
        }, this.decodedSources.has(sourceId) ? 4000 : 15000);
        this.pending.set(id, { resolve, reject, timer });
        try { worker.postMessage({ id, clipId, sourceId, blob, time }); }
        catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
      this.decodedSources.add(sourceId);
      return decoded;
    } catch (error) {
      if (error instanceof PreviewDecoderRequestCanceled) throw error;
      if (error instanceof PreviewFrameDecodeError) throw error;
      this.unavailableSources.add(sourceId);
      console.error("[Preview decoder] Video decoding failed:", {
        sourceId,
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  cancelPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new PreviewDecoderRequestCanceled("Playback frame request was canceled."));
    }
    this.pending.clear();
  }

  close(reason?: Error): void {
    if (reason === undefined) this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason ?? new PreviewDecoderRequestCanceled("Video decoder worker was closed."));
    }
    this.pending.clear();
  }
}
