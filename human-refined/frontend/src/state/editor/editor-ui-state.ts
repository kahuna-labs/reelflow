import { useSyncExternalStore } from "react";
import { create } from "zustand";

import type {
  EditorTimelineViewportProjection,
  EditorTransitionContextMenuProjection,
  EditorTransitionDropCandidateProjection,
  EditorInteractionCursor,
  EditorSelection,
  EditorUiState as EditorUiStateContract,
  EditorViewRuntimeProjection,
} from "../browserState";
import type {
  ProjectCompositionConsistencyAggregate,
  VisualTransitionKind,
} from "../../types/domain";

interface EditorUiRuntimeState {
  activeProjectId: string | null;
  cursor: EditorInteractionCursor | null;
  view: EditorViewRuntimeProjection | null;
  timelineViewport: Record<string, EditorTimelineViewportProjection>;
  transitionDropCandidate: EditorTransitionDropCandidateProjection | null;
  trackRemovalConfirmation: string | null;
  unsavedReturnDialogOpen: boolean;
  transitionContextMenu: EditorTransitionContextMenuProjection | null;
}

function compositionContainsSelection(
  composition: ProjectCompositionConsistencyAggregate,
  selection: EditorSelection,
): boolean {
  switch (selection.kind) {
    case "clip":
      return composition.clips.some(
        (clip) => clip.clipId === selection.targetId,
      );
    case "transition":
      return composition.transitions.some(
        (transition) => transition.transitionId === selection.targetId,
      );
    case "volume_point": {
      const clipPointExists = composition.clips.some((clip) => {
        if (clip.clipId !== selection.targetId) {
          return false;
        }

        if (clip.kind === "audio") {
          return clip.mix.envelopePoints.some(
            (point) => point.pointId === selection.pointId,
          );
        }

        return clip.kind === "video" &&
          (clip.embeddedAudio?.mix.envelopePoints.some(
            (point) => point.pointId === selection.pointId,
          ) ?? false);
      });
      const trackPointExists = composition.tracks.some(
        (track) =>
          track.trackId === selection.targetId &&
          track.kind === "audio" &&
          track.envelopePoints.some(
            (point) => point.pointId === selection.pointId,
          ),
      );

      return clipPointExists || trackPointExists;
    }
    case "marker":
      return false;
  }
}

function sameSelection(
  left: EditorSelection | null,
  right: EditorSelection | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }

  if (left.kind !== right.kind || left.targetId !== right.targetId) {
    return false;
  }

  return left.kind !== "volume_point" ||
    (right.kind === "volume_point" && left.pointId === right.pointId);
}

export class EditorUiState implements EditorUiStateContract {
  private readonly store = create<EditorUiRuntimeState>()(() => ({
    activeProjectId: null,
    cursor: null,
    view: null,
    timelineViewport: {},
    transitionDropCandidate: null,
    trackRemovalConfirmation: null,
    unsavedReturnDialogOpen: false,
    transitionContextMenu: null,
  }));

  private selectionCompositionReader: (
    projectId: string,
  ) => ProjectCompositionConsistencyAggregate | null = () => null;

  private readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  setSelectionCompositionReader(
    reader: (
      projectId: string,
    ) => ProjectCompositionConsistencyAggregate | null,
  ): void {
    this.selectionCompositionReader = reader;
  }

  getCursor(projectId: string): EditorInteractionCursor | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId ? state.cursor : null;
  }

  useCursor(projectId: string): EditorInteractionCursor | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getCursor(projectId),
      () => null,
    );
  }

  getView(projectId: string): EditorViewRuntimeProjection | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId ? state.view : null;
  }

  useView(projectId: string): EditorViewRuntimeProjection | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getView(projectId),
      () => null,
    );
  }

  getTimelineViewport(
    projectId: string,
  ): EditorTimelineViewportProjection | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId
      ? state.timelineViewport[projectId] ?? null
      : null;
  }

  useTimelineViewport(
    projectId: string,
  ): EditorTimelineViewportProjection | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getTimelineViewport(projectId),
      () => null,
    );
  }

  getTransitionDropCandidate(
    projectId: string,
  ): EditorTransitionDropCandidateProjection | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId &&
      state.transitionDropCandidate?.projectId === projectId
      ? state.transitionDropCandidate
      : null;
  }

  useTransitionDropCandidate(
    projectId: string,
  ): EditorTransitionDropCandidateProjection | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getTransitionDropCandidate(projectId),
      () => null,
    );
  }

  getTrackRemovalConfirmation(projectId: string): string | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId
      ? state.trackRemovalConfirmation
      : null;
  }

  useTrackRemovalConfirmation(projectId: string): string | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getTrackRemovalConfirmation(projectId),
      () => null,
    );
  }

  getUnsavedReturnDialogOpen(projectId: string): boolean {
    const state = this.store.getState();
    return state.activeProjectId === projectId && state.unsavedReturnDialogOpen;
  }

  useUnsavedReturnDialogOpen(projectId: string): boolean {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getUnsavedReturnDialogOpen(projectId),
      () => false,
    );
  }

  getTransitionContextMenu(
    projectId: string,
  ): EditorTransitionContextMenuProjection | null {
    const state = this.store.getState();
    return state.activeProjectId === projectId &&
      state.transitionContextMenu?.projectId === projectId
      ? state.transitionContextMenu
      : null;
  }

  useTransitionContextMenu(
    projectId: string,
  ): EditorTransitionContextMenuProjection | null {
    return useSyncExternalStore(
      this.subscribe,
      () => this.getTransitionContextMenu(projectId),
      () => null,
    );
  }

  setPlayhead(projectId: string, playheadFrame: number): boolean {
    // 
    if (!Number.isSafeInteger(playheadFrame) || playheadFrame < 0) {
      throw new RangeError("playheadFrame must be a non-negative integer.");
    }

    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.cursor === null ||
      state.cursor.playheadFrame === playheadFrame
    ) {
      return state.activeProjectId === projectId && state.cursor !== null;
    }

    this.store.setState({
      cursor: { ...state.cursor, playheadFrame },
    });
    return true;
  }

  setSelectionContext(
    projectId: string,
    selection: EditorSelection | null,
  ): boolean {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.cursor === null ||
      state.view === null
    ) {
      return false;
    }

    if (selection !== null) {
      if (
        selection.kind === "marker" &&
        !state.view.markers.some((marker) => marker.markerId === selection.targetId)
      ) {
        return false;
      }

      if (selection.kind !== "marker") {
        const composition = this.selectionCompositionReader(projectId);
        if (
          composition === null ||
          !compositionContainsSelection(composition, selection)
        ) {
          return false;
        }
      }
    }

    const selectedClipIds =
      selection?.kind === "clip" ? [selection.targetId] : [];
    if (
      sameSelection(state.cursor.selection, selection) &&
      state.cursor.selectedClipIds.length === selectedClipIds.length &&
      state.cursor.selectedClipIds.every(
        (clipId, index) => clipId === selectedClipIds[index],
      )
    ) {
      return true;
    }

    this.store.setState({
      cursor: { ...state.cursor, selection, selectedClipIds },
    });
    return true;
  }

  setClipSelection(
    projectId: string,
    clipIds: string[],
    primaryClipId: string,
  ): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.cursor === null ||
      state.view === null ||
      clipIds.length === 0 ||
      new Set(clipIds).size !== clipIds.length ||
      !clipIds.includes(primaryClipId)
    ) {
      return false;
    }

    const composition = this.selectionCompositionReader(projectId);
    if (
      composition === null ||
      clipIds.some(
        (clipId) =>
          !composition.clips.some((clip) => clip.clipId === clipId),
      )
    ) {
      return false;
    }

    const selection: EditorSelection = {
      kind: "clip",
      targetId: primaryClipId,
    };
    if (
      sameSelection(state.cursor.selection, selection) &&
      state.cursor.selectedClipIds.length === clipIds.length &&
      state.cursor.selectedClipIds.every(
        (clipId, index) => clipId === clipIds[index],
      )
    ) {
      return true;
    }

    this.store.setState({
      cursor: {
        ...state.cursor,
        selection,
        selectedClipIds: [...clipIds],
      },
    });
    return true;
  }

  setSelectedTrack(projectId: string, trackId: string | null): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null ||
      state.cursor === null
    ) {
      return false;
    }

    if (trackId !== null) {
      const composition = this.selectionCompositionReader(projectId);
      if (
        composition === null ||
        !composition.tracks.some((track) => track.trackId === trackId)
      ) {
        return false;
      }
    }

    if (state.view.selectedTrackId === trackId) {
      return true;
    }
    this.store.setState({
      view: { ...state.view, selectedTrackId: trackId },
    });
    return true;
  }

  setTransport(
    projectId: string,
    transport: "playing" | "paused",
  ): boolean {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return false;
    }
    if (state.view.transport === transport) {
      return true;
    }

    this.store.setState({
      view: { ...state.view, transport },
    });
    return true;
  }

  addTimelineMarker(
    projectId: string,
    playheadFrame: number,
  ): { markerId: string; frame: number } | null {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null ||
      !Number.isSafeInteger(playheadFrame) ||
      playheadFrame < 0
    ) {
      return null;
    }

    const marker = {
      markerId: globalThis.crypto.randomUUID(),
      frame: playheadFrame,
    };
    this.store.setState({
      view: { ...state.view, markers: [...state.view.markers, marker] },
    });
    return marker;
  }

  addMarker(
    projectId: string,
    marker: { markerId: string; frame: number },
  ): boolean {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null ||
      marker.markerId.length === 0 ||
      !Number.isSafeInteger(marker.frame) ||
      marker.frame < 0 ||
      state.view.markers.some(
        (existingMarker) => existingMarker.markerId === marker.markerId,
      )
    ) {
      return false;
    }

    this.store.setState({
      view: {
        ...state.view,
        markers: [...state.view.markers, { ...marker }],
      },
    });
    return true;
  }

  setMarkerPosition(
    projectId: string,
    markerId: string,
    frame: number,
  ): void {
    // 
    if (!Number.isSafeInteger(frame) || frame < 0) {
      throw new RangeError("Marker frame must be a non-negative integer.");
    }

    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return;
    }

    const markerIndex = state.view.markers.findIndex(
      (marker) => marker.markerId === markerId,
    );
    if (markerIndex === -1 || state.view.markers[markerIndex].frame === frame) {
      return;
    }

    const markers = state.view.markers.map((marker) =>
      marker.markerId === markerId ? { ...marker, frame } : marker,
    );
    this.store.setState({
      view: { ...state.view, markers },
    });
  }

  removeTimelineMarker(projectId: string, markerId: string): void {
    // 
    this.removeMarkerFromView(projectId, markerId);
  }

  removeMarker(projectId: string, markerId: string): void {
    // 
    this.removeMarkerFromView(projectId, markerId);
  }

  setTimelineZoom(projectId: string, zoomValue: number): void {
    // 
    this.updateView(projectId, (view) =>
      view.timelineZoom === zoomValue
        ? view
        : { ...view, timelineZoom: zoomValue },
    );
  }

  setTimelineViewport(
    projectId: string,
    scale: number,
    offset: number,
  ): void {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null ||
      !Number.isFinite(scale) ||
      scale <= 0 ||
      !Number.isFinite(offset) ||
      offset < 0
    ) {
      return;
    }

    const previous = state.timelineViewport[projectId];
    if (previous?.scale === scale && previous.offset === offset) {
      return;
    }

    this.store.setState({
      timelineViewport: {
        ...state.timelineViewport,
        [projectId]: { projectId, scale, offset },
      },
    });
  }

  timelineTimeAtClientX(
    projectId: string,
    bounds: DOMRect,
    clientX: number,
  ): number | null {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null ||
      !Number.isFinite(bounds.left) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.right) ||
      bounds.width <= 0 ||
      !Number.isFinite(clientX) ||
      clientX < bounds.left ||
      clientX > bounds.right
    ) {
      return null;
    }

    const composition = this.selectionCompositionReader(projectId);
    if (composition === null) {
      return null;
    }

    const frameRate = Number(composition.frameRate);
    const viewport = state.timelineViewport[projectId];
    const scale = viewport?.scale ?? (48 * state.view.timelineZoom) / frameRate;
    const offset = viewport?.offset ?? 0;
    if (
      !Number.isFinite(frameRate) ||
      frameRate <= 0 ||
      !Number.isFinite(scale) ||
      scale <= 0 ||
      !Number.isFinite(offset) ||
      offset < 0
    ) {
      return null;
    }

    const frame = (clientX - bounds.left + offset) / scale;
    return Math.max(0, frame / frameRate);
  }

  setTransitionDropCandidate(
    projectId: string,
    candidate?: {
      kind: VisualTransitionKind;
      cutFrame: number;
      durationFrames: number;
      valid: boolean;
      feedback?: string;
    },
  ): void {
    // 
    const state = this.store.getState();
    if (state.activeProjectId !== projectId || state.view === null) {
      return;
    }

    const previous = state.transitionDropCandidate;
    if (candidate === undefined) {
      if (previous?.projectId === projectId) {
        this.store.setState({ transitionDropCandidate: null });
      }
      return;
    }

    if (
      previous?.projectId === projectId &&
      previous.kind === candidate.kind &&
      previous.cutFrame === candidate.cutFrame &&
      previous.durationFrames === candidate.durationFrames &&
      previous.valid === candidate.valid &&
      previous.feedback === candidate.feedback
    ) {
      return;
    }

    this.store.setState({
      transitionDropCandidate: { projectId, ...candidate },
    });
  }

  initializeProjectView(projectId: string): void {
    // 
    this.store.setState({
      activeProjectId: projectId,
      cursor: {
        projectId,
        playheadFrame: 0,
        selection: null,
        selectedClipIds: [],
      },
      view: {
        projectId,
        transport: "paused",
        timelineZoom: 1,
        trackHeights: {},
        selectedTrackId: null,
        markers: [],
        mediaPanelOpen: true,
        productionPanelOpen: false,
      },
      transitionDropCandidate: null,
      trackRemovalConfirmation: null,
      unsavedReturnDialogOpen: false,
      transitionContextMenu: null,
    });
  }

  clearProjectView(projectId: string): boolean {
    const state = this.store.getState();
    if (state.activeProjectId !== projectId) {
      return false;
    }

    const timelineViewport = { ...state.timelineViewport };
    delete timelineViewport[projectId];

    this.store.setState({
      activeProjectId: null,
      cursor: null,
      view: null,
      timelineViewport,
      transitionDropCandidate: null,
      trackRemovalConfirmation: null,
      unsavedReturnDialogOpen: false,
      transitionContextMenu: null,
    });
    return true;
  }

  setTrackHeight(
    projectId: string,
    trackId: string,
    height: number,
  ): boolean {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return false;
    }
    if (state.view.trackHeights[trackId] === height) {
      return true;
    }

    this.store.setState({
      view: {
        ...state.view,
        trackHeights: { ...state.view.trackHeights, [trackId]: height },
      },
    });
    return true;
  }

  setMediaPanelVisibility(projectId: string, open: boolean): boolean {
    // 
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return false;
    }
    if (state.view.mediaPanelOpen === open) {
      return true;
    }

    this.store.setState({
      view: { ...state.view, mediaPanelOpen: open },
    });
    return true;
  }

  setProductionPanelVisibility(projectId: string, open: boolean): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return false;
    }
    if (state.view.productionPanelOpen === open) {
      return true;
    }

    this.store.setState({
      view: { ...state.view, productionPanelOpen: open },
    });
    return true;
  }

  setTrackRemovalConfirmation(
    projectId: string,
    trackId: string | null,
  ): boolean {
    const state = this.store.getState();
    if (state.activeProjectId !== projectId) {
      return false;
    }
    if (state.trackRemovalConfirmation === trackId) {
      return true;
    }

    this.store.setState({ trackRemovalConfirmation: trackId });
    return true;
  }

  setUnsavedReturnDialogOpen(
    projectId: string,
    open: boolean,
  ): boolean {
    // 
    const state = this.store.getState();
    if (state.activeProjectId !== projectId) {
      return false;
    }
    if (state.unsavedReturnDialogOpen === open) {
      return true;
    }

    this.store.setState({ unsavedReturnDialogOpen: open });
    return true;
  }

  setTransitionContextMenu(
    projectId: string,
    transitionId: string,
    position: { x: number; y: number },
  ): boolean {
    // 
    const state = this.store.getState();
    if (state.activeProjectId !== projectId) {
      return false;
    }

    const previous = state.transitionContextMenu;
    if (
      previous?.projectId === projectId &&
      previous.transitionId === transitionId &&
      previous.position.x === position.x &&
      previous.position.y === position.y
    ) {
      return true;
    }

    this.store.setState({
      transitionContextMenu: {
        projectId,
        transitionId,
        position: { ...position },
      },
    });
    return true;
  }

  clearTransitionContextMenu(projectId: string): boolean {
    const state = this.store.getState();
    if (state.activeProjectId !== projectId) {
      return false;
    }
    if (state.transitionContextMenu === null) {
      return true;
    }

    this.store.setState({ transitionContextMenu: null });
    return true;
  }

  private updateView(
    projectId: string,
    update: (
      view: EditorViewRuntimeProjection,
    ) => EditorViewRuntimeProjection,
  ): boolean {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return false;
    }

    const nextView = update(state.view);
    if (nextView !== state.view) {
      this.store.setState({ view: nextView });
    }
    return true;
  }

  private removeMarkerFromView(projectId: string, markerId: string): void {
    const state = this.store.getState();
    if (
      state.activeProjectId !== projectId ||
      state.view === null
    ) {
      return;
    }

    const markers = state.view.markers.filter(
      (marker) => marker.markerId !== markerId,
    );
    if (markers.length === state.view.markers.length) {
      return;
    }

    const selection = state.cursor?.selection;
    const cursor =
      selection?.kind === "marker" && selection.targetId === markerId
        ? { ...state.cursor!, selection: null }
        : state.cursor;

    this.store.setState({
      view: { ...state.view, markers },
      cursor,
    });
  }
}
