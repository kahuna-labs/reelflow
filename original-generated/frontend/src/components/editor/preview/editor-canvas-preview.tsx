import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Layer, Line, Rect, Stage, Text, Transformer } from "react-konva";
import type { KonvaEventObject, Node as KonvaNode } from "konva/lib/Node";
import type { Transformer as KonvaTransformer } from "konva/lib/shapes/Transformer";

import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  CanvasTransformMapping,
  IEditorCanvasPreview,
} from "../../../contracts/editor";
import type { ProjectOpenTransportResponse } from "../../../contracts/transport/projects";
import type {
  EditorInteractionCursor,
  EditorViewRuntimeProjection,
  EditorWorkingProjectCompositionProjection,
} from "../../../state/browserState";
import type {
  ProjectCompositionConsistencyAggregate,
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

function alignmentGuidesForNode(
  node: KonvaNode,
  caption: boolean,
): AlignmentGuide[] {
  const width = node.width() * Math.abs(node.scaleX());
  const height = node.height() * Math.abs(node.scaleY());
  const left = caption ? node.x() : node.x() - width / 2;
  const top = caption ? node.y() : node.y() - height / 2;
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
      x: (clip.visual.xPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasWidth,
      y: (clip.visual.yPercent / 100) * CANVAS_TRANSFORM_MAPPING.canvasHeight,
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
        (clip.visual.xPercent / 100) *
          CANVAS_TRANSFORM_MAPPING.canvasWidth +
        width / 2,
      y:
        (clip.visual.yPercent / 100) *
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

function renderEditorDecorations(
  cursor: EditorInteractionCursor,
  view: EditorViewRuntimeProjection,
  composition: ProjectCompositionConsistencyAggregate,
  dimensions: StageDimensions,
): React.ReactNode {
  if (
    cursor.projectId !== view.projectId ||
    cursor.projectId.length === 0 ||
    cursor.selection?.kind !== "clip"
  ) {
    return null;
  }

  const selectedClip = composition.clips.find(
    (clip) => clip.clipId === cursor.selection?.targetId,
  );

  if (selectedClip === undefined || selectedClip.kind === "audio") {
    return null;
  }

  const selectedTrack = composition.tracks.find(
    (track) => track.trackId === selectedClip.trackId,
  );
  if (
    selectedTrack?.kind !== "visual" ||
    !selectedTrack.visible ||
    cursor.playheadFrame < selectedClip.interval.startFrame ||
    cursor.playheadFrame >= clipEndFrame(selectedClip)
  ) {
    return null;
  }

  if (selectedClip.kind === "caption") {
    const fontSize =
      selectedClip.visual.fontSizePixels * (dimensions.width / 1280);
    const fontStyle =
      selectedClip.visual.bold && selectedClip.visual.italic
        ? "bold italic"
        : selectedClip.visual.bold
          ? "bold"
          : selectedClip.visual.italic
            ? "italic"
            : "normal";

    return (
      <Text
        key={`selection-${selectedClip.clipId}`}
        x={(selectedClip.visual.xPercent / 100) * dimensions.width}
        y={(selectedClip.visual.yPercent / 100) * dimensions.height}
        text={selectedClip.visual.text}
        fontFamily={
          resolveCaptionFontFamily(selectedClip.visual.fontFamilyId) ??
          selectedClip.visual.fontFamilyId
        }
        fontSize={fontSize}
        fontStyle={fontStyle}
        lineHeight={1.2}
        fill="rgba(0, 0, 0, 0)"
        stroke="#f5c542"
        strokeWidth={1}
        listening={false}
      />
    );
  }

  const visual = selectedClip.visual;
  const width = (visual.widthPercent / 100) * dimensions.width;
  const height = (visual.heightPercent / 100) * dimensions.height;

  return (
    <Rect
      key={`selection-${selectedClip.clipId}`}
      x={(visual.xPercent / 100) * dimensions.width + width / 2}
      y={(visual.yPercent / 100) * dimensions.height + height / 2}
      width={width}
      height={height}
      offsetX={width / 2}
      offsetY={height / 2}
      rotation={visual.rotationDegrees}
      scaleX={visual.flipHorizontal ? -1 : 1}
      scaleY={visual.flipVertical ? -1 : 1}
      fill="rgba(0, 0, 0, 0)"
      stroke="#f5c542"
      strokeWidth={2}
      listening={false}
    />
  );
}

export function EditorCanvasPreview(
  props: EditorCanvasPreviewProps,
): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const startedPreviewLifecycleRef = useRef<string | null>(null);
  const canvasNodeRefs = useRef(new Map<string, KonvaNode>());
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
  const [previewInitialized, setPreviewInitialized] = useState(false);
  const [previewIssue, setPreviewIssue] =
    useState<BrowserRuntimeIssue | null>(null);
  const [spatialIssue, setSpatialIssue] = useState<string | null>(null);
  const [spatialGestureClipId, setSpatialGestureClipId] =
    useState<string | null>(null);
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);

  const projection = props.compositionState.useProjectProjection(
    props.projectId,
  );
  const cursor = props.uiState.useCursor(props.projectId);
  const view = props.uiState.useView(props.projectId);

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

  const confirmedOpenRevisionId =
    activeProjection?.savedRevisionId ?? null;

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
        .sampleAt(props.projectId, playheadFrame, compositionVersion)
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
      confirmedOpenRevisionId !== props.openResponse.revision_id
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
    confirmedOpenRevisionId,
    props.compositionPreviewController,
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
        setSpatialGestureClipId(null);
        setAlignmentGuides([]);
        return;
      }

      const outcome =
        props.compositionAuthoringController.updateSpatialGestureCandidate({
          projectId: props.projectId,
          clipId,
          event,
        });
      setSpatialIssue(outcome.issue?.message ?? null);
      setSpatialGestureClipId(
        outcome.candidate === undefined ? null : clipId,
      );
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
        setSpatialGestureClipId(nextClipId);
        return;
      }

      if (activeClipId !== null) {
        restoreCanvasNode(activeClipId);
        setSpatialGestureClipId(null);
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
        setSpatialGestureClipId(null);
        setAlignmentGuides([]);
        restoreCanvasNode(clipId);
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
      setSpatialGestureClipId(null);
      setAlignmentGuides([]);
      restoreCanvasNode(clipId);
    },
    [
      activeProjection,
      props.compositionAuthoringController,
      props.compositionState,
      props.openResponse.project_id,
      props.projectId,
      restoreCanvasNode,
    ],
  );

  const cancelSpatialGesture = useCallback(
    (event: KonvaEventObject<PointerEvent>): void => {
      const clipId = event.target.id() || selectedClipId;
      if (clipId === null || clipId.length === 0) {
        return;
      }

      props.compositionAuthoringController.cancelSpatialGesture(
        props.projectId,
        clipId,
      );
      setSpatialIssue(null);
      setSpatialGestureClipId(null);
      setAlignmentGuides([]);
      restoreCanvasNode(clipId);
    },
    [
      props.compositionAuthoringController,
      props.projectId,
      restoreCanvasNode,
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
      <div className="preview-canvas-frame">
        <div
          style={{
            position: "relative",
            width: "min(100%, 1280px)",
            maxHeight: "100%",
            aspectRatio: "16 / 9",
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
              width: "100%",
              height: "100%",
            }}
          />

          <Stage
            width={stageDimensions.width}
            height={stageDimensions.height}
            onPointerDown={onStagePointerDown}
            onPointerCancel={cancelSpatialGesture}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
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
                      x={(clip.visual.xPercent / 100) * stageDimensions.width}
                      y={(clip.visual.yPercent / 100) * stageDimensions.height}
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
                      onDragStart={(event) =>
                        updateSpatialCandidate(clip.clipId, event)
                      }
                      onDragMove={(event) =>
                        updateSpatialCandidate(clip.clipId, event)
                      }
                      onDragEnd={(event) =>
                        commitSpatialGesture(clip.clipId, event)
                      }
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
                      (clip.visual.xPercent / 100) * stageDimensions.width +
                      width / 2
                    }
                    y={
                      (clip.visual.yPercent / 100) * stageDimensions.height +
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
                    onDragStart={(event) =>
                      updateSpatialCandidate(clip.clipId, event)
                    }
                    onDragMove={(event) =>
                      updateSpatialCandidate(clip.clipId, event)
                    }
                    onDragEnd={(event) =>
                      commitSpatialGesture(clip.clipId, event)
                    }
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
              {currentComposition !== null &&
              cursor !== null &&
              view !== null &&
              !(
                cursor.selection?.kind === "clip" &&
                cursor.selection.targetId === spatialGestureClipId
              )
                ? renderEditorDecorations(
                    cursor,
                    view,
                    currentComposition,
                    stageDimensions,
                  )
                : null}
              {alignmentGuides.map((guide) => (
                <Line
                  key={`${guide.orientation}-${guide.coordinate}`}
                  points={
                    guide.orientation === "vertical"
                      ? [
                          guide.coordinate,
                          0,
                          guide.coordinate,
                          CANVAS_TRANSFORM_MAPPING.canvasHeight,
                        ]
                      : [
                          0,
                          guide.coordinate,
                          CANVAS_TRANSFORM_MAPPING.canvasWidth,
                          guide.coordinate,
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
        <button
          type="button"
          onClick={() => onSeekToFrame(minimumPreviewFrame)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Go to beginning"
        >
          Start
        </button>
        <button
          type="button"
          onClick={() => onFrameStepClick(props.projectId, -1)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Previous frame"
        >
          Previous frame
        </button>
        <button
          type="button"
          onClick={() => onPlayClick(props.projectId)}
          disabled={!previewInitialized || currentComposition === null}
          aria-pressed={view?.transport === "playing"}
        >
          Play
        </button>
        <button
          type="button"
          onClick={() => onPauseClick(props.projectId)}
          disabled={
            !previewInitialized ||
            currentComposition === null ||
            view?.transport !== "playing"
          }
        >
          Pause
        </button>
        <button
          type="button"
          onClick={() => onFrameStepClick(props.projectId, 1)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Next frame"
        >
          Next frame
        </button>
        <button
          type="button"
          onClick={() => onSeekToFrame(maximumPreviewFrame)}
          disabled={!previewInitialized || currentComposition === null}
          aria-label="Go to end"
        >
          End
        </button>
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
