import { IconButton } from "../../shared/icon-button";
import { ChevronsLeft, ChevronsRight, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import type { KonvaEventObject, Node as KonvaNode } from "konva/lib/Node";
import type { Transformer as KonvaTransformer } from "konva/lib/shapes/Transformer";

import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  CanvasTransformMapping,
  IEditorCanvasPreview,
  SpatialGestureCandidateProjection,
} from "../../../contracts/editor";
import type { ProjectOpenTransportResponse } from "../../../contracts/transport/projects";
import type { EditorWorkingProjectCompositionProjection } from "../../../state/browserState";
import type {
  TimelineClipEntity,
} from "../../../types/domain";
import { resolveCaptionFontFamily } from "../../../contracts/caption-font-catalog";
import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { CompositionPreviewController } from "../../../controllers/editor/composition-preview-controller";
import { cleanupPreviewLifecycle } from "../../../plan-components/editor-canvas-preview-cleanup";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";

declare module "konva/lib/Node" {
  interface KonvaNodeAttributes {
    canvasTransformMapping?: CanvasTransformMapping;
  }
}

type EditorCanvasPreviewProps = {
  projectId: string;
  openResponse: ProjectOpenTransportResponse;
  compositionState: EditorCompositionState;
  uiState: EditorUiState;
  compositionAuthoringController: CompositionAuthoringController;
  compositionPreviewController: CompositionPreviewController;
  presentationRef: React.MutableRefObject<IEditorCanvasPreview | null>;
};

type StageDimensions = {
  width: number;
  height: number;
};

type RequestedSample = {
  projection: EditorWorkingProjectCompositionProjection;
  playheadFrame: number;
  compositionVersion: number;
};

type ActiveVisualClip = Exclude<TimelineClipEntity, { kind: "audio" }>;
type AlignmentGuide = {
  orientation: "horizontal" | "vertical";
  coordinate: number;
};

const CANVAS_TRANSFORM_MAPPING: CanvasTransformMapping = {
  canvasWidth: 1280,
  canvasHeight: 720,
  xPercentOrigin: "unrotated_top_left",
  yPercentOrigin: "unrotated_top_left",
  rotationOrigin: "visual_center",
};
const ALIGNMENT_GUIDE_TOLERANCE_PIXELS = 6;
const PREVIEW_MARGIN_X = 128;
const PREVIEW_MARGIN_Y = 72;
const PREVIEW_STAGE_WIDTH = 1280 + PREVIEW_MARGIN_X * 2;
const PREVIEW_STAGE_HEIGHT = 720 + PREVIEW_MARGIN_Y * 2;

function alignmentGuidesForNode(
  node: KonvaNode,
  caption: boolean,
): AlignmentGuide[] {
  const width = node.width() * Math.abs(node.scaleX());
  const height = node.height() * Math.abs(node.scaleY());
  const left = (caption ? node.x() : node.x() - width / 2) - PREVIEW_MARGIN_X;
  const top = (caption ? node.y() : node.y() - height / 2) - PREVIEW_MARGIN_Y;
  const horizontalTargets = [0, 360, CANVAS_TRANSFORM_MAPPING.canvasHeight];
  const verticalTargets = [0, 640, CANVAS_TRANSFORM_MAPPING.canvasWidth];
  const horizontalFeatures = [top, top + height / 2, top + height];
  const verticalFeatures = [left, left + width / 2, left + width];
  const guides: AlignmentGuide[] = [];

  for (const target of verticalTargets) {
    if (
      verticalFeatures.some(
        (feature) =>
          Math.abs(feature - target) <= ALIGNMENT_GUIDE_TOLERANCE_PIXELS,
      )
    ) {
      guides.push({ orientation: "vertical", coordinate: target });
    }
  }
  for (const target of horizontalTargets) {
    if (
      horizontalFeatures.some(
        (feature) =>
          Math.abs(feature - target) <= ALIGNMENT_GUIDE_TOLERANCE_PIXELS,
      )
    ) {
      guides.push({ orientation: "horizontal", coordinate: target });
    }
  }

  return guides;
}

function sameAlignmentGuides(
  left: AlignmentGuide[],
  right: AlignmentGuide[],
): boolean {
  return left.length === right.length &&
    left.every(
      (guide, index) =>
        guide.orientation === right[index]?.orientation &&
        guide.coordinate === right[index]?.coordinate,
    );
}

function spatialCandidateClipId(candidate: unknown | null): string | null {
  if (typeof candidate !== "object" || candidate === null) {
    return null;
  }

  const value = candidate as { kind?: unknown; clipId?: unknown };
  return value.kind === "spatial" && typeof value.clipId === "string"
    ? value.clipId
    : null;
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function syncCanvasNodeGeometry(
  node: KonvaNode,
  clip: ActiveVisualClip,
): void {
  node.setAttr("canvasTransformMapping", CANVAS_TRANSFORM_MAPPING);

  if (clip.kind === "caption") {
    node.setAttrs({
      x: PREVIEW_MARGIN_X + (clip.visual.xPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasWidth,
      y: PREVIEW_MARGIN_Y + (clip.visual.yPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasHeight,
      fontSize: clip.visual.fontSizePixels,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
  } else {
    const width =
      (clip.visual.widthPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasWidth;
    const height =
      (clip.visual.heightPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasHeight;
    node.setAttrs({
      x:
        PREVIEW_MARGIN_X + (clip.visual.xPercent / 100) *
          CANVAS_TRANSFORM_MAPPING.canvasWidth +
        width / 2,
      y:
        PREVIEW_MARGIN_Y + (clip.visual.yPercent / 100) *
          CANVAS_TRANSFORM_MAPPING.canvasHeight +
        height / 2,
      width,
      height,
      offsetX: width / 2,
      offsetY: height / 2,
      rotation: clip.visual.rotationDegrees,
      scaleX: clip.visual.flipHorizontal ? -1 : 1,
      scaleY: clip.visual.flipVertical ? -1 : 1,
    });
  }

  node.getLayer()?.batchDraw();
}

function timecodeForFrame(frame: number, framesPerSecond: number): string {
  const totalSeconds = Math.floor(frame / framesPerSecond);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const frameNumber = frame % framesPerSecond;

  return [hours, minutes, seconds, frameNumber]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function EditorCanvasPreview(
  props: EditorCanvasPreviewProps,
): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasFrameRef = useRef<HTMLDivElement | null>(null);
  const canvasInteractionRef = useRef<HTMLDivElement | null>(null);
  const startedPreviewLifecycleRef = useRef<string | null>(null);
  const canvasNodeRefs = useRef(new Map<string, KonvaNode>());
  const spatialPreviewRef = useRef<{
    sequence: number;
    running: boolean;
    pending: { clipId: string; candidate: SpatialGestureCandidateProjection; sequence: number } | null;
  }>({ sequence: 0, running: false, pending: null });
  const transformerRef = useRef<KonvaTransformer | null>(null);
  const lastRequestedSampleRef = useRef<RequestedSample | null>(null);
  const sampleObservationRef = useRef<{
    projection: EditorWorkingProjectCompositionProjection | null;
    playheadFrame: number | null;
  }>({ projection: null, playheadFrame: null });

  const stageDimensions: StageDimensions = {
    width: 1280,
    height: 720,
  };
  const [previewScale, setPreviewScale] = useState(0);
  const [previewInitialized, setPreviewInitialized] = useState(false);
  const [previewIssue, setPreviewIssue] =
    useState<BrowserRuntimeIssue | null>(null);
  const [spatialIssue, setSpatialIssue] = useState<string | null>(null);
  const [draggingClip, setDraggingClip] = useState(false);
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);

  useEffect(() => {
    const frame = canvasFrameRef.current;
    if (frame === null) {
      return;
    }
    const updateScale = (): void => {
      setPreviewScale(
        Math.min(frame.clientWidth / PREVIEW_STAGE_WIDTH, frame.clientHeight / PREVIEW_STAGE_HEIGHT, 1),
      );
    };
    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const projection = props.compositionState.useProjectProjection(
    props.projectId,
  );
  const cursor = props.uiState.useCursor(props.projectId);
  const view = props.uiState.useView(props.projectId);
  const buffering = useSyncExternalStore(
    props.compositionPreviewController.subscribeBuffering,
    () => props.compositionPreviewController.isBuffering(props.projectId),
    () => false,
  );

  const activeProjection =
    projection?.projectId === props.projectId &&
    props.compositionState.getActiveProjectId() === props.projectId
      ? projection
      : null;

  const currentComposition = activeProjection?.workingComposition ?? null;
  const activeVisualClips: ActiveVisualClip[] = [];

  if (currentComposition !== null && cursor !== null) {
    const compositionClipOrder = new Map(
      currentComposition.clips.map((clip, index) => [clip.clipId, index]),
    );
    for (const track of currentComposition.tracks) {
      if (track.kind !== "visual" || !track.visible) {
        continue;
      }

      activeVisualClips.push(
        ...currentComposition.clips
          .filter(
            (clip): clip is ActiveVisualClip =>
              clip.kind !== "audio" &&
              clip.trackId === track.trackId &&
              cursor.playheadFrame >= clip.interval.startFrame &&
              cursor.playheadFrame < clipEndFrame(clip),
          )
          .sort(
            (left, right) =>
              left.interval.startFrame - right.interval.startFrame ||
              compositionClipOrder.get(left.clipId)! -
                compositionClipOrder.get(right.clipId)!,
          ),
      );
    }
  }

  const selectedClipId =
    cursor?.selection?.kind === "clip" ? cursor.selection.targetId : null;
  const selectedCanvasClip = activeVisualClips.find(
    (clip) => clip.clipId === selectedClipId,
  );
  const selectedCanvasTrack = currentComposition?.tracks.find(
    (track) => track.trackId === selectedCanvasClip?.trackId,
  );
  const selectedCanvasClipEditable =
    selectedCanvasClip !== undefined &&
    selectedCanvasTrack?.kind === "visual" &&
    !selectedCanvasTrack.locked;
  const compositionExtent =
    currentComposition === null
      ? null
      : props.compositionAuthoringController.getCompositionExtent(
          props.projectId,
        );
  const minimumPreviewFrame = compositionExtent?.startFrame ?? 0;
  const maximumPreviewFrame =
    compositionExtent === null
      ? 0
      : Math.max(minimumPreviewFrame, compositionExtent.endFrame - 1);
  const displayedPreviewFrame = Math.min(
    maximumPreviewFrame,
    Math.max(minimumPreviewFrame, cursor?.playheadFrame ?? minimumPreviewFrame),
  );

  useEffect(() => {
    const transformer = transformerRef.current;
    if (transformer === null) {
      return;
    }

    const selectedNode =
      selectedClipId !== null && selectedCanvasClipEditable
        ? canvasNodeRefs.current.get(selectedClipId) ?? null
        : null;
    transformer.nodes(selectedNode === null ? [] : [selectedNode]);
    transformer.forceUpdate();
    transformer.getLayer()?.batchDraw();
  }, [selectedCanvasClipEditable, selectedClipId]);

  const compositionVersionFor = useCallback(
    (): number => {
      return props.compositionPreviewController.getCompositionVersion(
        props.projectId,
      );
    },
    [props.compositionPreviewController, props.projectId],
  );

  const reportPresentationFailure = useCallback(
    (error: unknown): void => {
      setPreviewIssue(
        props.compositionPreviewController.handlePresentationFailure(error),
      );
    },
    [props.compositionPreviewController],
  );

  const requestSample = useCallback(
    (
      currentProjection: EditorWorkingProjectCompositionProjection,
      playheadFrame: number,
    ): void => {
      if (
        currentProjection.projectId !== props.projectId ||
        props.compositionState.getActiveProjectId() !== props.projectId ||
        props.compositionState.getProjectProjection(props.projectId) !==
          currentProjection
      ) {
        return;
      }

      const compositionVersion = compositionVersionFor();
      lastRequestedSampleRef.current = {
        projection: currentProjection,
        playheadFrame,
        compositionVersion,
      };

      void props.compositionPreviewController
        .sampleAt(props.projectId, playheadFrame, compositionVersion, false, true)
        .then(() => setPreviewIssue(null))
        .catch(reportPresentationFailure);
    },
    [
      compositionVersionFor,
      props.compositionPreviewController,
      props.compositionState,
      props.projectId,
      reportPresentationFailure,
    ],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }

    let active = true;
    const presenter: IEditorCanvasPreview = {
      presentCompositionPixels(pixels: ImageData): void {
        const context = canvas.getContext("2d");
        if (context === null) {
          throw new Error(
            "The browser could not present the composition preview.",
          );
        }

        context.putImageData(pixels, 0, 0);
        if (active) setPreviewIssue(null);
      },
      reportPresentationIssue(issue: BrowserRuntimeIssue): void {
        if (active) {
          setPreviewIssue(issue);
        }
      },
    };

    props.presentationRef.current = presenter;

    return () => {
      active = false;
      if (props.presentationRef.current === presenter) {
        props.presentationRef.current = null;
      }
    };
  }, [props.presentationRef]);

  useEffect(() => {
    setPreviewInitialized(false);
    setPreviewIssue(null);

    return () => {
      cleanupPreviewLifecycle(
        props.projectId,
        props.compositionPreviewController,
      );
    };
  }, [
    props.compositionPreviewController,
    props.openResponse.revision_id,
    props.projectId,
  ]);

  useEffect(() => {
    const lifecycleKey =
      `${props.projectId}\u0000${props.openResponse.revision_id}`;

    if (
      props.openResponse.project_id !== props.projectId ||
      props.compositionState.getProjectProjection(props.projectId)?.savedRevisionId !==
        props.openResponse.revision_id
    ) {
      return;
    }

    if (startedPreviewLifecycleRef.current === lifecycleKey) {
      return;
    }

    startedPreviewLifecycleRef.current = lifecycleKey;
    let active = true;

    void props.compositionPreviewController
      .initialize(props.projectId, props.openResponse)
      .then((result) => {
        if (!active) {
          return;
        }

        if (!result.initialized) {
          if (result.issue === undefined) {
            throw new TypeError(
              "Preview initialization failed without a browser issue.",
            );
          }

          setPreviewIssue(result.issue);
          setPreviewInitialized(false);
          return;
        }

        setPreviewIssue(null);
        setPreviewInitialized(true);
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }

        setPreviewIssue(
          props.compositionPreviewController.handlePresentationFailure(error),
        );
        setPreviewInitialized(false);
      });

    return () => {
      active = false;
      if (startedPreviewLifecycleRef.current === lifecycleKey) {
        startedPreviewLifecycleRef.current = null;
      }
    };
  }, [
    props.compositionPreviewController,
    props.compositionState,
    props.openResponse,
    props.projectId,
  ]);

  useEffect(() => {
    const previous = sampleObservationRef.current;
    const currentProjection = activeProjection;
    const currentPlayhead = cursor?.playheadFrame ?? null;

    sampleObservationRef.current = {
      projection: currentProjection,
      playheadFrame: currentPlayhead,
    };

    if (
      !previewInitialized ||
      currentProjection === null ||
      cursor === null ||
      view === null ||
      view.projectId !== props.projectId ||
      currentPlayhead === null
    ) {
      return;
    }

    const projectionChanged = previous.projection !== currentProjection;
    const playheadChanged = previous.playheadFrame !== currentPlayhead;

    if (
      view.transport === "playing" &&
      !projectionChanged &&
      !playheadChanged
    ) {
      return;
    }

    const compositionVersion = compositionVersionFor();
    const lastRequested = lastRequestedSampleRef.current;

    if (
      lastRequested?.projection === currentProjection &&
      lastRequested.playheadFrame === currentPlayhead &&
      lastRequested.compositionVersion === compositionVersion
    ) {
      return;
    }

    if (
      view.transport === "playing" &&
      !projectionChanged &&
      playheadChanged
    ) {
      return;
    }

    requestSample(currentProjection, currentPlayhead);
  }, [
    activeProjection,
    compositionVersionFor,
    cursor,
    previewInitialized,
    props.projectId,
    requestSample,
    view,
  ]);

  const onPlayClick = useCallback(
    (projectId: string): void => {
      if (
        projectId !== props.projectId ||
        !previewInitialized ||
        props.compositionState.getActiveProjectId() !== projectId ||
        props.compositionState.getProjectProjection(projectId) === null ||
        props.uiState.getCursor(projectId) === null ||
        props.uiState.getView(projectId)?.transport === "playing"
      ) {
        return;
      }

      try {
        // 
        props.compositionPreviewController.startPlayback(projectId);
      } catch (error: unknown) {
        reportPresentationFailure(error);
      }
    },
    [
      previewInitialized,
      props.compositionPreviewController,
      props.compositionState,
      props.projectId,
      props.uiState,
      reportPresentationFailure,
    ],
  );

  const onPauseClick = useCallback(
    (projectId: string): void => {
      if (
        projectId !== props.projectId ||
        !previewInitialized ||
        props.compositionState.getActiveProjectId() !== projectId ||
        props.uiState.getView(projectId)?.transport !== "playing"
      ) {
        return;
      }

      try {
        // 
        props.compositionPreviewController.pause(projectId);
      } catch (error: unknown) {
        reportPresentationFailure(error);
      }
    },
    [
      previewInitialized,
      props.compositionPreviewController,
      props.compositionState,
      props.projectId,
      props.uiState,
      reportPresentationFailure,
    ],
  );

  const onSeekToFrame = useCallback(
    (playheadFrame: number): void => {
      if (
        !previewInitialized ||
        props.compositionState.getActiveProjectId() !== props.projectId
      ) {
        return;
      }

      try {
        props.compositionPreviewController.seekToFrame(
          props.projectId,
          playheadFrame,
        );
      } catch (error: unknown) {
        reportPresentationFailure(error);
      }
    },
    [
      previewInitialized,
      props.compositionPreviewController,
      props.compositionState,
      props.projectId,
      reportPresentationFailure,
    ],
  );

  const onFrameStepClick = useCallback(
    (projectId: string, direction: number): void => {
      if (direction !== -1 && direction !== 1) {
        return;
      }

      if (
        projectId !== props.projectId ||
        !previewInitialized ||
        props.compositionState.getActiveProjectId() !== projectId
      ) {
        return;
      }

      const currentProjection =
        props.compositionState.getProjectProjection(projectId);
      const currentCursor = props.uiState.getCursor(projectId);

      if (
        currentProjection === null ||
        currentProjection.projectId !== projectId ||
        currentCursor === null ||
        currentCursor.projectId !== projectId
      ) {
        return;
      }

      const extent =
        props.compositionAuthoringController.getCompositionExtent(projectId);
      const minimumFrame = extent.startFrame;
      const maximumFrame = Math.max(minimumFrame, extent.endFrame - 1);
      const nextFrame = Math.min(
        maximumFrame,
        Math.max(
          minimumFrame,
          currentCursor.playheadFrame + direction,
        ),
      );

      onSeekToFrame(nextFrame);
    },
    [
      previewInitialized,
      props.compositionAuthoringController,
      props.compositionState,
      props.projectId,
      props.uiState,
      onSeekToFrame,
    ],
  );

  const onStagePointerDown = useCallback(
    (event: KonvaEventObject<PointerEvent>): void => {
      const currentProjection = activeProjection;
      const currentCursor = props.uiState.getCursor(props.projectId);

      if (
        currentProjection === null ||
        props.openResponse.project_id !== props.projectId ||
        props.compositionState.getProjectProjection(props.projectId) !==
          currentProjection ||
        currentCursor === null ||
        currentCursor.projectId !== props.projectId ||
        props.compositionState.getActiveProjectId() !== props.projectId
      ) {
        return;
      }

      const targetId = event.target.id();
      if (
        targetId.length === 0 ||
        !currentProjection.workingComposition.clips.some(
          (clip) =>
            clip.clipId === targetId &&
            clip.kind !== "audio" &&
            currentCursor.playheadFrame >= clip.interval.startFrame &&
            currentCursor.playheadFrame < clipEndFrame(clip),
        )
      ) {
        return;
      }

      canvasInteractionRef.current?.focus({ preventScroll: true });

      if (
        currentCursor.selection?.kind === "clip" &&
        currentCursor.selection.targetId === targetId
      ) {
        return;
      }

      props.compositionAuthoringController.selectCanvasObject({
        projectId: props.projectId,
        event,
      });
    },
    [
      activeProjection,
      props.compositionAuthoringController,
      props.compositionState,
      props.openResponse.project_id,
      props.projectId,
      props.uiState,
    ],
  );

  const queueSpatialPreview = useCallback(
    (clipId: string, candidate: SpatialGestureCandidateProjection): void => {
      if (!previewInitialized) return;
      const queue = spatialPreviewRef.current;
      const sequence = ++queue.sequence;
      queue.pending = { clipId, candidate, sequence };
      if (queue.running) return;
      queue.running = true;
      void (async () => {
        try {
          while (queue.pending !== null) {
            const next = queue.pending;
            queue.pending = null;
            try {
              await props.compositionPreviewController.requestSpatialDraftSample(
                props.projectId,
                next.clipId,
                next.candidate,
                () => queue.sequence === next.sequence,
              );
            } catch (error: unknown) {
              if (queue.sequence === next.sequence) reportPresentationFailure(error);
            }
          }
        } finally {
          queue.running = false;
        }
      })();
    },
    [previewInitialized, props.compositionPreviewController, props.projectId, reportPresentationFailure],
  );

  const restoreCompositionPreview = useCallback((): void => {
    spatialPreviewRef.current.sequence += 1;
    spatialPreviewRef.current.pending = null;
    const cursor = props.uiState.getCursor(props.projectId);
    if (previewInitialized && cursor !== null) {
      void props.compositionPreviewController.sampleCurrentComposition(
        props.projectId,
        cursor.playheadFrame,
      );
    }
  }, [previewInitialized, props.compositionPreviewController, props.projectId, props.uiState]);

  const updateSpatialCandidate = useCallback(
    (clipId: string, event: KonvaEventObject<Event>): void => {
      if (
        activeProjection === null ||
        props.openResponse.project_id !== props.projectId ||
        props.compositionState.getProjectProjection(props.projectId) !==
          activeProjection
      ) {
        props.compositionAuthoringController.cancelSpatialGesture(
          props.projectId,
          clipId,
        );
        setSpatialIssue(
          "The project changed during the canvas gesture. The edit was canceled.",
        );
        setAlignmentGuides([]);
        restoreCompositionPreview();
        return;
      }

      const outcome =
        props.compositionAuthoringController.updateSpatialGestureCandidate({
          projectId: props.projectId,
          clipId,
          event,
        });
      if (outcome.valid && outcome.candidate !== undefined) {
        queueSpatialPreview(clipId, outcome.candidate);
      } else {
        restoreCompositionPreview();
      }
      setSpatialIssue(outcome.issue?.message ?? null);
      const clip = activeProjection?.workingComposition.clips.find(
        (candidate) => candidate.clipId === clipId,
      );
      const node = canvasNodeRefs.current.get(clipId);
      const nextGuides =
        outcome.valid && clip !== undefined && clip.kind !== "audio" && node
          ? alignmentGuidesForNode(node, clip.kind === "caption")
          : [];
      setAlignmentGuides((current) =>
        sameAlignmentGuides(current, nextGuides) ? current : nextGuides,
      );
    },
    [
      activeProjection,
      props.compositionAuthoringController,
      props.compositionState,
      props.openResponse.project_id,
      props.projectId,
      queueSpatialPreview,
      restoreCompositionPreview,
    ],
  );

  const restoreCanvasNode = useCallback(
    (clipId: string): void => {
      const node = canvasNodeRefs.current.get(clipId);
      const currentProjection = props.compositionState.getProjectProjection(
        props.projectId,
      );
      const clip = currentProjection?.workingComposition.clips.find(
        (candidate) => candidate.clipId === clipId,
      );

      if (node !== undefined && clip !== undefined && clip.kind !== "audio") {
        syncCanvasNodeGeometry(node, clip);
      }
    },
    [props.compositionState, props.projectId],
  );

  useEffect(() => {
    let activeClipId: string | null = null;
    const reconcileSpatialCandidate = (candidate: unknown | null): void => {
      const nextClipId = spatialCandidateClipId(candidate);
      if (nextClipId !== null) {
        if (activeClipId !== null && activeClipId !== nextClipId) {
          restoreCanvasNode(activeClipId);
        }
        activeClipId = nextClipId;
        return;
      }

      if (activeClipId !== null) {
        spatialPreviewRef.current.sequence += 1;
        spatialPreviewRef.current.pending = null;
        restoreCanvasNode(activeClipId);
        setAlignmentGuides([]);
        activeClipId = null;
      }
    };

    const unsubscribe = props.compositionState.subscribeGestureCandidate(
      props.projectId,
      reconcileSpatialCandidate,
    );
    reconcileSpatialCandidate(
      props.compositionState.getGestureCandidate(props.projectId),
    );
    return () => {
      unsubscribe();
      spatialPreviewRef.current.sequence += 1;
      spatialPreviewRef.current.pending = null;
      if (activeClipId !== null) {
        props.compositionAuthoringController.cancelSpatialGesture(
          props.projectId,
          activeClipId,
        );
        restoreCanvasNode(activeClipId);
      }
    };
  }, [
    props.compositionAuthoringController,
    props.compositionState,
    props.projectId,
    restoreCanvasNode,
  ]);

  const commitSpatialGesture = useCallback(
    (clipId: string, event: KonvaEventObject<Event>): void => {
      if (
        activeProjection === null ||
        props.openResponse.project_id !== props.projectId ||
        props.compositionState.getProjectProjection(props.projectId) !==
          activeProjection
      ) {
        props.compositionAuthoringController.cancelSpatialGesture(
          props.projectId,
          clipId,
        );
        setSpatialIssue(
          "The project changed during the canvas gesture. The edit was canceled.",
        );
        setAlignmentGuides([]);
        restoreCanvasNode(clipId);
        restoreCompositionPreview();
        return;
      }

      const outcome = props.compositionAuthoringController.commitSpatialGesture({
        projectId: props.projectId,
        clipId,
        event,
      });
      setSpatialIssue(
        outcome.issue?.code === "spatial_gesture_unavailable"
          ? null
          : outcome.issue?.message ?? null,
      );
      setAlignmentGuides([]);
      restoreCanvasNode(clipId);
      restoreCompositionPreview();
    },
    [
      activeProjection,
      props.compositionAuthoringController,
      props.compositionState,
      props.openResponse.project_id,
      props.projectId,
      restoreCanvasNode,
      restoreCompositionPreview,
    ],
  );

  const cancelSpatialGesture = useCallback(
    (event: KonvaEventObject<PointerEvent>): void => {
      setDraggingClip(false);
      const clipId = event.target.id() || selectedClipId;
      if (clipId === null || clipId.length === 0) {
        return;
      }

      props.compositionAuthoringController.cancelSpatialGesture(
        props.projectId,
        clipId,
      );
      setSpatialIssue(null);
      setAlignmentGuides([]);
      restoreCanvasNode(clipId);
      restoreCompositionPreview();
    },
    [
      props.compositionAuthoringController,
      props.projectId,
      restoreCanvasNode,
      restoreCompositionPreview,
      selectedClipId,
    ],
  );

  const timecode =
    currentComposition !== null && cursor !== null
      ? timecodeForFrame(
          cursor.playheadFrame,
          Number(currentComposition.frameRate),
        )
      : null;

  return (
    <section
      className="editor-preview-region"
      aria-label="Composition preview"
      data-project-id={props.projectId}
    >
      <div className="preview-canvas-frame" ref={canvasFrameRef}>
        {buffering ? <div className="preview-buffering" role="status">Buffering playback…</div> : null}
        <div
          ref={canvasInteractionRef}
          tabIndex={0}
          aria-label="Canvas clip selection"
          onKeyDown={(event) => {
            if (
              (event.key !== "Delete" && event.key !== "Backspace") ||
              event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
            ) return;
            const currentCursor = props.uiState.getCursor(props.projectId);
            if (currentCursor?.selection?.kind !== "clip") return;
            event.preventDefault();
            const result = props.compositionAuthoringController.handleTimelineKeyCommand({
              projectId: props.projectId,
              command: { kind: "delete_selected" },
              selection: currentCursor.selection,
              playheadFrame: currentCursor.playheadFrame,
            });
            setSpatialIssue(result.accepted ? null : result.issue?.message ?? "The selected clip could not be deleted.");
          }}
          style={{
            position: "relative",
            width: PREVIEW_STAGE_WIDTH * previewScale,
            height: PREVIEW_STAGE_HEIGHT * previewScale,
            overflow: "hidden",
          }}
        >
          <canvas
            ref={canvasRef}
            width={1280}
            height={720}
            aria-label="Composition pixels"
            style={{
              display: "block",
              position: "absolute",
              left: PREVIEW_MARGIN_X * previewScale,
              top: PREVIEW_MARGIN_Y * previewScale,
              width: 1280 * previewScale,
              height: 720 * previewScale,
            }}
          />

          <Stage
            width={PREVIEW_STAGE_WIDTH}
            height={PREVIEW_STAGE_HEIGHT}
            onPointerDown={onStagePointerDown}
            onPointerCancel={cancelSpatialGesture}
            style={{
              position: "absolute",
              inset: 0,
              width: PREVIEW_STAGE_WIDTH,
              height: PREVIEW_STAGE_HEIGHT,
              transform: `scale(${previewScale})`,
              transformOrigin: "top left",
              cursor: draggingClip ? "grabbing" : undefined,
            }}
          >
            <Layer>
              {activeVisualClips.map((clip) => {
                const track = currentComposition?.tracks.find(
                  (candidate) => candidate.trackId === clip.trackId,
                );
                const canManipulate =
                  track?.kind === "visual" && !track.locked;
                const ref = (node: KonvaNode | null): void => {
                  if (node === null) {
                    canvasNodeRefs.current.delete(clip.clipId);
                    return;
                  }
                  canvasNodeRefs.current.set(clip.clipId, node);
                  node.setAttr(
                    "canvasTransformMapping",
                    CANVAS_TRANSFORM_MAPPING,
                  );
                };

                if (clip.kind === "caption") {
                  const fontStyle =
                    clip.visual.bold && clip.visual.italic
                      ? "bold italic"
                      : clip.visual.bold
                        ? "bold"
                        : clip.visual.italic
                          ? "italic"
                          : "normal";

                  return (
                    <Text
                      key={clip.clipId}
                      id={clip.clipId}
                      ref={ref}
                      canvasTransformMapping={CANVAS_TRANSFORM_MAPPING}
                      x={PREVIEW_MARGIN_X + (clip.visual.xPercent / 100) * stageDimensions.width}
                      y={PREVIEW_MARGIN_Y + (clip.visual.yPercent / 100) * stageDimensions.height}
                      text={clip.visual.text}
                      fontFamily={
                        resolveCaptionFontFamily(clip.visual.fontFamilyId) ??
                        clip.visual.fontFamilyId
                      }
                      fontSize={clip.visual.fontSizePixels}
                      fontStyle={fontStyle}
                      lineHeight={1.2}
                      fill="rgba(0, 0, 0, 0.001)"
                      draggable={canManipulate}
                      onDragStart={(event) => {
                        setDraggingClip(true);
                        updateSpatialCandidate(clip.clipId, event);
                      }}
                      onDragMove={(event) =>
                        updateSpatialCandidate(clip.clipId, event)
                      }
                      onDragEnd={(event) => {
                        setDraggingClip(false);
                        commitSpatialGesture(clip.clipId, event);
                      }}
                      onTransformStart={(event) =>
                        updateSpatialCandidate(clip.clipId, event)
                      }
                      onTransform={(event) =>
                        updateSpatialCandidate(clip.clipId, event)
                      }
                      onTransformEnd={(event) =>
                        commitSpatialGesture(clip.clipId, event)
                      }
                    />
                  );
                }

                const width =
                  (clip.visual.widthPercent / 100) * stageDimensions.width;
                const height =
                  (clip.visual.heightPercent / 100) * stageDimensions.height;

                return (
                  <Rect
                    key={clip.clipId}
                    id={clip.clipId}
                    ref={ref}
                    canvasTransformMapping={CANVAS_TRANSFORM_MAPPING}
                    x={
                      PREVIEW_MARGIN_X + (clip.visual.xPercent / 100) * stageDimensions.width +
                      width / 2
                    }
                    y={
                      PREVIEW_MARGIN_Y + (clip.visual.yPercent / 100) * stageDimensions.height +
                      height / 2
                    }
                    width={width}
                    height={height}
                    offsetX={width / 2}
                    offsetY={height / 2}
                    rotation={clip.visual.rotationDegrees}
                    scaleX={clip.visual.flipHorizontal ? -1 : 1}
                    scaleY={clip.visual.flipVertical ? -1 : 1}
                    fill="rgba(0, 0, 0, 0.001)"
                    draggable={canManipulate}
                    onDragStart={(event) => {
                      setDraggingClip(true);
                      updateSpatialCandidate(clip.clipId, event);
                    }}
                    onDragMove={(event) =>
                      updateSpatialCandidate(clip.clipId, event)
                    }
                    onDragEnd={(event) => {
                      setDraggingClip(false);
                      commitSpatialGesture(clip.clipId, event);
                    }}
                    onTransformStart={(event) =>
                      updateSpatialCandidate(clip.clipId, event)
                    }
                    onTransform={(event) =>
                      updateSpatialCandidate(clip.clipId, event)
                    }
                    onTransformEnd={(event) =>
                      commitSpatialGesture(clip.clipId, event)
                    }
                  />
                );
              })}
            </Layer>

            <Layer listening={false}>
              {alignmentGuides.map((guide) => (
                <Line
                  key={`${guide.orientation}-${guide.coordinate}`}
                  points={
                    guide.orientation === "vertical"
                      ? [
                          PREVIEW_MARGIN_X + guide.coordinate,
                          PREVIEW_MARGIN_Y,
                          PREVIEW_MARGIN_X + guide.coordinate,
                          PREVIEW_MARGIN_Y + CANVAS_TRANSFORM_MAPPING.canvasHeight,
                        ]
                      : [
                          PREVIEW_MARGIN_X,
                          PREVIEW_MARGIN_Y + guide.coordinate,
                          PREVIEW_MARGIN_X + CANVAS_TRANSFORM_MAPPING.canvasWidth,
                          PREVIEW_MARGIN_Y + guide.coordinate,
                        ]
                  }
                  stroke="#41c7d9"
                  strokeWidth={1}
                  dash={[6, 4]}
                  listening={false}
                />
              ))}
            </Layer>

            <Layer>
              <Transformer
                ref={transformerRef}
                rotateEnabled={selectedCanvasClip?.kind !== "caption"}
                keepRatio={selectedCanvasClip?.kind === "caption"}
              />
            </Layer>
          </Stage>
        </div>
      </div>

      <div className="preview-transport" role="group" aria-label="Preview transport">
        <IconButton icon={ChevronsLeft}
          type="button"
          onClick={() => onSeekToFrame(minimumPreviewFrame)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Go to beginning"
        >
          Start
        </IconButton>
        <IconButton icon={SkipBack}
          type="button"
          onClick={() => onFrameStepClick(props.projectId, -1)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Previous frame"
        >
          Previous frame
        </IconButton>
        <IconButton icon={Play}
          type="button"
          onClick={() => onPlayClick(props.projectId)}
          disabled={!previewInitialized || currentComposition === null}
          aria-pressed={view?.transport === "playing"}
        >
          Play
        </IconButton>
        <IconButton icon={Pause}
          type="button"
          onClick={() => onPauseClick(props.projectId)}
          disabled={
            !previewInitialized ||
            currentComposition === null ||
            view?.transport !== "playing"
          }
        >
          Pause
        </IconButton>
        <IconButton icon={SkipForward}
          type="button"
          onClick={() => onFrameStepClick(props.projectId, 1)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Next frame"
        >
          Next frame
        </IconButton>
        <IconButton icon={ChevronsRight}
          type="button"
          onClick={() => onSeekToFrame(maximumPreviewFrame)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Go to end"
        >
          End
        </IconButton>
        <output aria-live="polite" aria-label="Playhead timecode">
          {timecode ?? "Preview unavailable"}
        </output>
      </div>
      <label className="preview-seek-control">
        <span>Seek preview</span>
        <input
          type="range"
          min={minimumPreviewFrame}
          max={maximumPreviewFrame}
          step={1}
          value={displayedPreviewFrame}
          onChange={(event) =>
            onSeekToFrame(Number(event.currentTarget.value))
          }
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Seek preview"
        />
      </label>

      {previewIssue !== null ? (
        <p className="action-error" role="alert">
          {previewIssue.message}
        </p>
      ) : null}

      {spatialIssue !== null ? (
        <p className="action-error" role="alert">
          {spatialIssue}
        </p>
      ) : null}
    </section>
  );
}
