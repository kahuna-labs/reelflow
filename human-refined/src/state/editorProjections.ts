import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import type { ProjectCompositionConsistencyAggregate } from "../domain/projectComposition";

export type EditorSelection =
  | { kind: "clip"; targetId: string }
  | { kind: "transition"; targetId: string }
  | { kind: "volume_point"; targetId: string; pointId: string }
  | { kind: "marker"; targetId: string };

export interface EditorInteractionCursor {
  projectId: string;
  playheadFrame: number;
  selection: EditorSelection | null;
}

export interface EditorViewRuntimeProjection {
  projectId: string;
  transport: "playing" | "paused";
  timelineZoom: number;
  trackHeights: Record<string, number>;
  markers: Array<{
    markerId: string;
    frame: number;
  }>;
  mediaPanelOpen: boolean;
  productionPanelOpen: boolean;
}

export interface EditorWorkingProjectCompositionProjection {
  projectId: string;
  savedRevisionId: string;
  savedComposition: ProjectCompositionConsistencyAggregate;
  workingComposition: ProjectCompositionConsistencyAggregate;
  undoStack: ProjectCompositionConsistencyAggregate[];
  redoStack: ProjectCompositionConsistencyAggregate[];
}

export interface IEditorCanvasPreview {
  presentCompositionPixels(pixels: ImageData): void;
}

type EditorCanvasPreviewProps = Record<string, never>;

const CANVAS_WIDTH = 1280;
const CANVAS_HEIGHT = 720;

function getCanvasContext(
  canvas: HTMLCanvasElement,
): CanvasRenderingContext2D {
  const context = canvas.getContext("2d");

  if (context === null) {
    throw new Error("The composition preview requires a 2D canvas context.");
  }

  return context;
}

function cleanupPreview(canvas: HTMLCanvasElement): void {
  getCanvasContext(canvas).clearRect(0, 0, canvas.width, canvas.height);
}

export const EditorCanvasPreview = forwardRef<
  IEditorCanvasPreview,
  EditorCanvasPreviewProps
>(function EditorCanvasPreview(_props, forwardedRef): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useImperativeHandle(
    forwardedRef,
    () => ({
      presentCompositionPixels(pixels: ImageData): void {
        const canvas = canvasRef.current;

        if (canvas === null) {
          throw new Error("The composition preview canvas is not mounted.");
        }

        getCanvasContext(canvas).putImageData(pixels, 0, 0);
      },
    }),
    [],
  );

  useEffect(() => {
    const canvas = canvasRef.current;

    if (canvas === null) {
      throw new Error("The composition preview canvas is not mounted.");
    }

    return () => cleanupPreview(canvas);
  }, []);

  return (
    <div
      className="preview-canvas-frame"
      style={{
        display: "grid",
        minWidth: 0,
        minHeight: 0,
        placeItems: "center",
        overflow: "hidden",
        aspectRatio: "16 / 9",
      }}
    >
      <canvas
        ref={canvasRef}
        width={CANVAS_WIDTH}
        height={CANVAS_HEIGHT}
        role="img"
        aria-label="Composition preview"
        style={{
          display: "block",
          width: "100%",
          height: "auto",
          maxWidth: "100%",
          maxHeight: "100%",
          aspectRatio: "16 / 9",
          objectFit: "contain",
        }}
      />
    </div>
  );
});
