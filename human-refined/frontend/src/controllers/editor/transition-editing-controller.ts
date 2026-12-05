import type {
  ICompositionAuthoringController,
  ITransitionEditingController,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  EditorInteractionCursor,
  EditorWorkingProjectCompositionProjection,
} from "../../state/browserState";
import type { ProjectCompositionConsistencyAggregate } from "../../types/domain";
import {
  VisualTransitionKind,
  type CanvasRgbColor,
  type TimelineClipEntity,
  type TimelineTransitionEntity,
} from "../../types/domain";
import type { CompositionPreviewController } from "./composition-preview-controller";
import type { EditorCompositionState } from "../../state/editor/editor-composition-state";
import type { EditorUiState } from "../../state/editor/editor-ui-state";
import type { InspectorDraftState } from "../../state/editor/inspector-draft-state";

type VisualClip = Extract<
  TimelineClipEntity,
  { kind: "video" | "image" | "caption" }
>;

type CandidateCut = {
  outgoingClipId: string;
  incomingClipId: string;
  cutFrame: number;
};

type TransitionWindow = {
  trackId: string;
  startFrame: number;
  endFrame: number;
};

type PlacementCheck =
  | {
      valid: true;
      outgoing: VisualClip;
      incoming: VisualClip;
      trackId: string;
      cutFrame: number;
      durationFrames: number;
      startFrame: number;
      endFrame: number;
    }
  | {
      valid: false;
      issue: BrowserRuntimeIssue;
      durationFrames: number;
    };

type EditingContext = {
  projection: EditorWorkingProjectCompositionProjection;
  cursor: EditorInteractionCursor;
};

type CommitResult =
  | {
      accepted: true;
      composition: ProjectCompositionConsistencyAggregate;
      compositionVersion: number;
    }
  | {
      accepted: false;
      issue: BrowserRuntimeIssue;
    };

const BLACK: CanvasRgbColor = { red: 0, green: 0, blue: 0 };
const TRANSITION_KINDS: readonly VisualTransitionKind[] =
  Object.values(VisualTransitionKind);

function makeIssue(code: string, message: string): BrowserRuntimeIssue {
  return { code, message };
}

function isVisualClip(clip: TimelineClipEntity): clip is VisualClip {
  return clip.kind !== "audio";
}

function isTransitionKind(value: unknown): value is VisualTransitionKind {
  return TRANSITION_KINDS.some((kind) => kind === value);
}

function isValidColor(color: CanvasRgbColor): boolean {
  return (
    Number.isInteger(color.red) &&
    color.red >= 0 &&
    color.red <= 255 &&
    Number.isInteger(color.green) &&
    color.green >= 0 &&
    color.green <= 255 &&
    Number.isInteger(color.blue) &&
    color.blue >= 0 &&
    color.blue <= 255
  );
}

function isValidInterval(clip: TimelineClipEntity): boolean {
  const { startFrame, durationFrames } = clip.interval;
  const endFrame = startFrame + durationFrames;

  return (
    Number.isSafeInteger(startFrame) &&
    startFrame >= 0 &&
    Number.isSafeInteger(durationFrames) &&
    durationFrames > 0 &&
    Number.isSafeInteger(endFrame)
  );
}

function clipEndFrame(clip: TimelineClipEntity): number {
  return clip.interval.startFrame + clip.interval.durationFrames;
}

function makeTransitionWindow(
  cutFrame: number,
  durationFrames: number,
): { startFrame: number; endFrame: number } {
  return {
    startFrame: cutFrame - Math.floor(durationFrames / 2),
    endFrame: cutFrame + Math.ceil(durationFrames / 2),
  };
}

export class TransitionEditingController
  implements ITransitionEditingController
{
  constructor(
    private readonly editorCompositionState: EditorCompositionState,
    private readonly compositionAuthoringController: ICompositionAuthoringController,
    private readonly compositionPreviewController: CompositionPreviewController,
    private readonly editorUiState: EditorUiState,
    private readonly inspectorDraftState: InspectorDraftState,
  ) {}

  evaluateCandidate(
    projectId: string,
    transitionType: VisualTransitionKind,
    candidateCut: CandidateCut,
  ): {
    projectId: string;
    cutFrame: number;
    durationFrames: number;
    valid: boolean;
    feedback?: string;
  } {
    // 
    const projection = this.currentProjection(projectId);
    if (projection === null || this.editorUiState.getView(projectId) === null) {
      return {
        projectId,
        cutFrame: candidateCut.cutFrame,
        durationFrames: 0,
        valid: false,
        feedback: "Open the project before placing a transition.",
      };
    }

    const defaultDurationFrames = Number(
      projection.workingComposition.frameRate,
    );

    if (!isTransitionKind(transitionType)) {
      return {
        projectId,
        cutFrame: candidateCut.cutFrame,
        durationFrames: defaultDurationFrames,
        valid: false,
        feedback: "Choose a supported transition.",
      };
    }

    const placement = this.inspectPlacement(
      projection.workingComposition,
      transitionType,
      candidateCut,
      undefined,
      BLACK,
    );

    const result = {
      projectId,
      cutFrame: candidateCut.cutFrame,
      durationFrames: placement.durationFrames,
      valid: placement.valid,
      ...(placement.valid ? {} : { feedback: placement.issue.message }),
    };

    this.editorUiState.setTransitionDropCandidate(projectId, {
      kind: transitionType,
      cutFrame: candidateCut.cutFrame,
      durationFrames: result.durationFrames,
      valid: result.valid,
      ...(result.feedback === undefined
        ? {}
        : { feedback: result.feedback }),
    });

    return result;
  }

  createTransition(
    projectId: string,
    transitionType: VisualTransitionKind,
    targetCut?: CandidateCut,
  ): {
    accepted: boolean;
    transition?: {
      transitionId: string;
      outgoingClipId: string;
      incomingClipId: string;
      cutFrame: number;
      kind: VisualTransitionKind;
      durationFrames: number;
      compositionVersion: number;
    };
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const context = this.currentEditingContext(projectId);
    if (context === null) {
      return {
        accepted: false,
        issue: makeIssue(
          "transition_project_unavailable",
          "Open the project before creating a transition.",
        ),
      };
    }

    this.editorUiState.setTransitionDropCandidate(projectId);

    if (!isTransitionKind(transitionType)) {
      return {
        accepted: false,
        issue: makeIssue(
          "transition_kind_invalid",
          "Choose one of the supported transition types.",
        ),
      };
    }

    const composition = context.projection.workingComposition;
    const selectedCut = targetCut ?? this.resolveChoiceCut(
      composition,
      context.cursor,
      transitionType,
    );

    if ("issue" in selectedCut) {
      return { accepted: false, issue: selectedCut.issue };
    }

    const placement = this.inspectPlacement(
      composition,
      transitionType,
      selectedCut,
      undefined,
      BLACK,
    );

    if (!placement.valid) {
      return { accepted: false, issue: placement.issue };
    }

    const transitionId = globalThis.crypto.randomUUID();
    const transition: TimelineTransitionEntity = {
      transitionId,
      outgoingClipId: selectedCut.outgoingClipId,
      incomingClipId: selectedCut.incomingClipId,
      kind: transitionType,
      durationFrames: placement.durationFrames,
      ...(transitionType === VisualTransitionKind.DipToSolidColor
        ? { dipColor: { ...BLACK } }
        : {}),
    };
    const candidateComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      transitions: [...composition.transitions, transition],
    };

    const committed = this.commitComposition(
      projectId,
      candidateComposition,
      "transition_create",
      [transition.outgoingClipId, transition.incomingClipId],
    );

    if (!committed.accepted) {
      return { accepted: false, issue: committed.issue };
    }

    const acceptedTransition = committed.composition.transitions.find(
      (candidate) => candidate.transitionId === transitionId,
    );
    if (acceptedTransition === undefined) {
      throw new Error(
        "The accepted composition does not contain the created transition.",
      );
    }

    return {
      accepted: true,
      transition: {
        transitionId: acceptedTransition.transitionId,
        outgoingClipId: acceptedTransition.outgoingClipId,
        incomingClipId: acceptedTransition.incomingClipId,
        cutFrame: placement.cutFrame,
        kind: acceptedTransition.kind,
        durationFrames: acceptedTransition.durationFrames,
        compositionVersion: committed.compositionVersion,
      },
    };
  }

  editTransition(
    projectId: string,
    transitionId: string,
    draft: Partial<{
      kind: VisualTransitionKind;
      durationFrames: number;
      dipColor: CanvasRgbColor;
    }>,
  ): {
    accepted: boolean;
    transition?: TimelineTransitionEntity;
    fieldErrors: Record<string, string>;
    compositionVersion?: number;
  } {
    // 
    const context = this.currentEditingContext(projectId);
    if (context === null) {
      return {
        accepted: false,
        fieldErrors: {
          transition: "Open the project before editing a transition.",
        },
      };
    }

    const composition = context.projection.workingComposition;
    const existing = composition.transitions.find(
      (candidate) => candidate.transitionId === transitionId,
    );
    if (existing === undefined) {
      return {
        accepted: false,
        fieldErrors: {
          transition: "The selected transition is no longer available.",
        },
      };
    }

    const inspectorDraft = this.inspectorDraftState.getProjection().draft;
    if (
      inspectorDraft === null ||
      inspectorDraft.kind !== "transition" ||
      inspectorDraft.projectId !== projectId ||
      inspectorDraft.transitionId !== transitionId
    ) {
      return {
        accepted: false,
        fieldErrors: {
          transition: "The transition draft is no longer current.",
        },
      };
    }

    const storedValues = inspectorDraft.values;
    const nextKind = draft.kind ?? storedValues.kind ?? existing.kind;
    const nextDuration =
      draft.durationFrames ??
      storedValues.durationFrames ??
      existing.durationFrames;
    const requestedDipColor = draft.dipColor ?? storedValues.dipColor;
    const fieldErrors: Record<string, string> = {};

    if (!isTransitionKind(nextKind)) {
      fieldErrors.kind = "Choose a supported transition type.";
    }

    if (
      !Number.isSafeInteger(nextDuration) ||
      nextDuration < 2
    ) {
      fieldErrors.durationFrames =
        "Transition duration must be at least two whole project frames.";
    }

    if (
      nextKind !== VisualTransitionKind.DipToSolidColor &&
      requestedDipColor !== undefined
    ) {
      fieldErrors.dipColor =
        "A dip color applies only to Dip to solid color transitions.";
    }

    const nextDipColor =
      nextKind === VisualTransitionKind.DipToSolidColor
        ? requestedDipColor ??
          (existing.kind === VisualTransitionKind.DipToSolidColor
            ? existing.dipColor ?? BLACK
            : BLACK)
        : undefined;

    if (
      nextDipColor !== undefined &&
      !isValidColor(nextDipColor)
    ) {
      fieldErrors.dipColor =
        "Dip color channels must be integers from 0 to 255.";
    }

    if (Object.keys(fieldErrors).length > 0) {
      return { accepted: false, fieldErrors };
    }

    const placement = this.inspectPlacement(
      composition,
      nextKind,
      {
        outgoingClipId: existing.outgoingClipId,
        incomingClipId: existing.incomingClipId,
        cutFrame: this.deriveCutFrame(
          composition,
          existing.outgoingClipId,
          existing.incomingClipId,
        ) ?? -1,
      },
      nextDuration,
      nextDipColor,
      transitionId,
    );

    if (!placement.valid) {
      return {
        accepted: false,
        fieldErrors: this.transitionFieldError(placement.issue),
      };
    }

    let nextTransition: TimelineTransitionEntity = {
      ...existing,
      kind: nextKind,
      durationFrames: placement.durationFrames,
    };

    if (nextKind === VisualTransitionKind.DipToSolidColor) {
      nextTransition = { ...nextTransition, dipColor: { ...nextDipColor! } };
    } else if (nextKind !== existing.kind) {
      nextTransition = { ...nextTransition };
      delete nextTransition.dipColor;
    }

    const candidateComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      transitions: composition.transitions.map((candidate) =>
        candidate.transitionId === transitionId ? nextTransition : candidate,
      ),
    };

    const committed = this.commitComposition(
      projectId,
      candidateComposition,
      "transition_edit",
      [existing.outgoingClipId, existing.incomingClipId],
    );

    if (!committed.accepted) {
      return {
        accepted: false,
        fieldErrors: this.transitionFieldError(committed.issue),
      };
    }

    this.inspectorDraftState.clearInspectorDraft({
      kind: "transition",
      projectId,
      transitionId,
      values: {},
    });

    const acceptedTransition = committed.composition.transitions.find(
      (candidate) => candidate.transitionId === transitionId,
    );
    if (acceptedTransition === undefined) {
      throw new Error(
        "The accepted composition does not contain the edited transition.",
      );
    }

    return {
      accepted: true,
      transition: acceptedTransition,
      fieldErrors: {},
      compositionVersion: committed.compositionVersion,
    };
  }

  removeTransition(
    projectId: string,
    transitionId: string,
  ): {
    removed: boolean;
    transitionId: string;
    compositionVersion?: number;
    issue?: BrowserRuntimeIssue;
  } {
    // 
    const context = this.currentEditingContext(projectId);
    if (context === null) {
      return {
        removed: false,
        transitionId,
        issue: makeIssue(
          "transition_project_unavailable",
          "Open the project before removing a transition.",
        ),
      };
    }

    const composition = context.projection.workingComposition;
    const transition = composition.transitions.find(
      (candidate) => candidate.transitionId === transitionId,
    );
    if (transition === undefined) {
      return {
        removed: false,
        transitionId,
        issue: makeIssue(
          "transition_not_found",
          "The selected transition is no longer available.",
        ),
      };
    }

    const candidateComposition: ProjectCompositionConsistencyAggregate = {
      ...composition,
      transitions: composition.transitions.filter(
        (candidate) => candidate.transitionId !== transitionId,
      ),
    };

    const committed = this.commitComposition(
      projectId,
      candidateComposition,
      "transition_remove",
      [transition.outgoingClipId, transition.incomingClipId],
    );

    if (!committed.accepted) {
      return {
        removed: false,
        transitionId,
        issue: committed.issue,
      };
    }

    this.inspectorDraftState.clearInspectorDraft({
      kind: "transition",
      projectId,
      transitionId,
      values: {},
    });

    const cursor = this.editorUiState.getCursor(projectId);
    if (
      cursor !== null &&
      cursor.selection?.kind === "transition" &&
      cursor.selection.targetId === transitionId &&
      !this.editorUiState.setSelectionContext(projectId, null)
    ) {
      throw new Error(
        "The removed transition selection could not be cleared from the active project.",
      );
    }

    return {
      removed: true,
      transitionId,
      compositionVersion: committed.compositionVersion,
    };
  }

  removeOrphanedTransition(input: {
    candidateComposition: ProjectCompositionConsistencyAggregate;
    affectedClipIds: readonly string[];
    adjoiningCuts: readonly {
      outgoingClipId: string;
      incomingClipId: string;
      cutFrame: number;
    }[];
  }): {
    composition: ProjectCompositionConsistencyAggregate;
    removedTransitionIds: string[];
  } {
    // 
    if (input.affectedClipIds.length === 0) {
      return {
        composition: input.candidateComposition,
        removedTransitionIds: [],
      };
    }

    const affectedClipIds = new Set(input.affectedClipIds);
    const removedTransitionIds = new Set<string>();
    const geometricallyValidTransitions: TimelineTransitionEntity[] = [];

    for (const transition of input.candidateComposition.transitions) {
      const affected =
        affectedClipIds.has(transition.outgoingClipId) ||
        affectedClipIds.has(transition.incomingClipId);

      if (!affected) {
        geometricallyValidTransitions.push(transition);
        continue;
      }

      const priorCut = input.adjoiningCuts.find(
        (cut) =>
          cut.outgoingClipId === transition.outgoingClipId &&
          cut.incomingClipId === transition.incomingClipId,
      );
      if (priorCut === undefined) {
        throw new Error(
          `The prior composition has no adjoining cut for transition ${transition.transitionId}.`,
        );
      }

      const candidateCutFrame = this.deriveCutFrame(
        input.candidateComposition,
        transition.outgoingClipId,
        transition.incomingClipId,
      );

      if (candidateCutFrame === null) {
        removedTransitionIds.add(transition.transitionId);
        continue;
      }

      const placement = this.inspectPlacement(
        {
          ...input.candidateComposition,
          transitions: [],
        },
        transition.kind,
        {
          outgoingClipId: transition.outgoingClipId,
          incomingClipId: transition.incomingClipId,
          cutFrame: candidateCutFrame,
        },
        transition.durationFrames,
        transition.dipColor,
        transition.transitionId,
        false,
      );

      if (!placement.valid) {
        removedTransitionIds.add(transition.transitionId);
        continue;
      }

      geometricallyValidTransitions.push(transition);
    }

    const compositionWithGeometricallyValidTransitions = {
      ...input.candidateComposition,
      transitions: geometricallyValidTransitions,
    };

    for (const transition of geometricallyValidTransitions) {
      if (
        !affectedClipIds.has(transition.outgoingClipId) &&
        !affectedClipIds.has(transition.incomingClipId)
      ) {
        continue;
      }

      const candidateCutFrame = this.deriveCutFrame(
        compositionWithGeometricallyValidTransitions,
        transition.outgoingClipId,
        transition.incomingClipId,
      );
      if (candidateCutFrame === null) {
        removedTransitionIds.add(transition.transitionId);
        continue;
      }

      const placement = this.inspectPlacement(
        compositionWithGeometricallyValidTransitions,
        transition.kind,
        {
          outgoingClipId: transition.outgoingClipId,
          incomingClipId: transition.incomingClipId,
          cutFrame: candidateCutFrame,
        },
        transition.durationFrames,
        transition.dipColor,
        transition.transitionId,
      );

      if (!placement.valid) {
        removedTransitionIds.add(transition.transitionId);
      }
    }

    const removedIds = [...removedTransitionIds];
    if (removedIds.length === 0) {
      return {
        composition: input.candidateComposition,
        removedTransitionIds: [],
      };
    }

    return {
      composition: {
        ...input.candidateComposition,
        transitions: input.candidateComposition.transitions.filter(
          (transition) => !removedTransitionIds.has(transition.transitionId),
        ),
      },
      removedTransitionIds: removedIds,
    };
  }

  private currentProjection(
    projectId: string,
  ): EditorWorkingProjectCompositionProjection | null {
    if (this.editorCompositionState.getActiveProjectId() !== projectId) {
      return null;
    }

    const projection =
      this.editorCompositionState.getProjectProjection(projectId);

    return projection !== null && projection.projectId === projectId
      ? projection
      : null;
  }

  private currentEditingContext(projectId: string): EditingContext | null {
    const projection = this.currentProjection(projectId);
    const cursor = this.editorUiState.getCursor(projectId);

    if (
      projection === null ||
      cursor === null ||
      cursor.projectId !== projectId
    ) {
      return null;
    }

    return { projection, cursor };
  }

  private resolveChoiceCut(
    composition: ProjectCompositionConsistencyAggregate,
    cursor: EditorInteractionCursor,
    transitionType: VisualTransitionKind,
  ): CandidateCut | { issue: BrowserRuntimeIssue } {
    const cuts = this.adjoiningCuts(composition);
    if (cursor.selectedClipIds.length === 2) {
      const selectedIds = new Set(cursor.selectedClipIds);
      const selectedCut = cuts.find((cut) =>
        selectedIds.has(cut.outgoingClipId) && selectedIds.has(cut.incomingClipId),
      );
      return selectedCut ?? {
        issue: makeIssue(
          "transition_cut_unavailable",
          "Select two adjoining visual clips on the same track.",
        ),
      };
    }
    const eligibleAtPlayhead = cuts.filter(
      (cut) =>
        cut.cutFrame === cursor.playheadFrame &&
        this.inspectPlacement(
          composition,
          transitionType,
          cut,
          undefined,
          BLACK,
        ).valid,
    );

    if (eligibleAtPlayhead.length > 1) {
      return {
        issue: makeIssue(
          "transition_cut_ambiguous",
          "More than one eligible transition cut is at the playhead. Choose a cut explicitly.",
        ),
      };
    }

    if (eligibleAtPlayhead.length === 1) {
      return eligibleAtPlayhead[0];
    }

    if (cursor.selection?.kind !== "clip") {
      return {
        issue: makeIssue(
          "transition_cut_unavailable",
          "Place the playhead at an eligible cut or select a clip with one eligible adjoining cut.",
        ),
      };
    }

    const eligibleForSelection = cuts.filter(
      (cut) =>
        (cut.outgoingClipId === cursor.selection!.targetId ||
          cut.incomingClipId === cursor.selection!.targetId) &&
        this.inspectPlacement(
          composition,
          transitionType,
          cut,
          undefined,
          BLACK,
        ).valid,
    );

    if (eligibleForSelection.length > 1) {
      return {
        issue: makeIssue(
          "transition_cut_ambiguous",
          "The selected clip has more than one eligible adjoining cut. Choose a cut explicitly.",
        ),
      };
    }

    if (eligibleForSelection.length === 0) {
      return {
        issue: makeIssue(
          "transition_cut_unavailable",
          "The selected clip has no eligible adjoining transition cut.",
        ),
      };
    }

    return eligibleForSelection[0];
  }

  private adjoiningCuts(
    composition: ProjectCompositionConsistencyAggregate,
  ): CandidateCut[] {
    const cuts: CandidateCut[] = [];

    for (const outgoing of composition.clips) {
      if (!isVisualClip(outgoing) || !isValidInterval(outgoing)) {
        continue;
      }

      for (const incoming of composition.clips) {
        if (
          !isVisualClip(incoming) ||
          !isValidInterval(incoming) ||
          outgoing.clipId === incoming.clipId ||
          outgoing.trackId !== incoming.trackId ||
          clipEndFrame(outgoing) !== incoming.interval.startFrame
        ) {
          continue;
        }

        cuts.push({
          outgoingClipId: outgoing.clipId,
          incomingClipId: incoming.clipId,
          cutFrame: incoming.interval.startFrame,
        });
      }
    }

    return cuts;
  }

  private deriveCutFrame(
    composition: ProjectCompositionConsistencyAggregate,
    outgoingClipId: string,
    incomingClipId: string,
  ): number | null {
    const outgoing = composition.clips.find(
      (clip) => clip.clipId === outgoingClipId,
    );
    const incoming = composition.clips.find(
      (clip) => clip.clipId === incomingClipId,
    );

    if (
      outgoing === undefined ||
      incoming === undefined ||
      !isVisualClip(outgoing) ||
      !isVisualClip(incoming) ||
      !isValidInterval(outgoing) ||
      !isValidInterval(incoming) ||
      outgoing.trackId !== incoming.trackId ||
      clipEndFrame(outgoing) !== incoming.interval.startFrame
    ) {
      return null;
    }

    const track = composition.tracks.find(
      (candidate) => candidate.trackId === outgoing.trackId,
    );

    return track?.kind === "visual" ? incoming.interval.startFrame : null;
  }

  private inspectPlacement(
    composition: ProjectCompositionConsistencyAggregate,
    transitionType: VisualTransitionKind,
    candidateCut: CandidateCut,
    requestedDurationFrames: number | undefined,
    dipColor: CanvasRgbColor | undefined,
    excludeTransitionId?: string,
    checkConflicts = true,
  ): PlacementCheck {
    const fallbackDuration = Number(composition.frameRate);

    if (!isTransitionKind(transitionType)) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_kind_invalid",
          "Choose a supported transition type.",
        ),
        durationFrames: fallbackDuration,
      };
    }

    if (
      candidateCut.outgoingClipId.length === 0 ||
      candidateCut.incomingClipId.length === 0 ||
      !Number.isSafeInteger(candidateCut.cutFrame) ||
      candidateCut.cutFrame < 0
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_cut_invalid",
          "Choose a valid project-frame cut between adjoining visual clips.",
        ),
        durationFrames: fallbackDuration,
      };
    }

    const outgoing = composition.clips.find(
      (clip) => clip.clipId === candidateCut.outgoingClipId,
    );
    const incoming = composition.clips.find(
      (clip) => clip.clipId === candidateCut.incomingClipId,
    );

    if (
      outgoing === undefined ||
      incoming === undefined ||
      !isVisualClip(outgoing) ||
      !isVisualClip(incoming) ||
      !isValidInterval(outgoing) ||
      !isValidInterval(incoming)
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_clips_invalid",
          "A transition requires two available visual clips.",
        ),
        durationFrames: fallbackDuration,
      };
    }

    const track = composition.tracks.find(
      (candidate) => candidate.trackId === outgoing.trackId,
    );
    if (
      outgoing.trackId !== incoming.trackId ||
      track === undefined ||
      track.kind !== "visual" ||
      clipEndFrame(outgoing) !== incoming.interval.startFrame ||
      candidateCut.cutFrame !== incoming.interval.startFrame
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_cut_not_adjoining",
          "A transition must join adjacent visual clips on the same visual track.",
        ),
        durationFrames: fallbackDuration,
      };
    }

    const frameRate = Number(composition.frameRate);
    if (!Number.isSafeInteger(frameRate) || frameRate <= 0) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_frame_rate_invalid",
          "The project frame rate is unavailable.",
        ),
        durationFrames: fallbackDuration,
      };
    }

    const maximumDurationFrames = Math.min(
      frameRate * 2,
      outgoing.interval.durationFrames,
      incoming.interval.durationFrames,
    );

    if (maximumDurationFrames < 2) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_duration_unavailable",
          "The adjoining clips are too short for a transition.",
        ),
        durationFrames: maximumDurationFrames,
      };
    }

    const durationFrames =
      requestedDurationFrames ?? Math.min(frameRate, maximumDurationFrames);

    if (
      !Number.isSafeInteger(durationFrames) ||
      durationFrames < 2 ||
      durationFrames > maximumDurationFrames
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_duration_invalid",
          `Transition duration must be a whole number of frames from 2 to ${maximumDurationFrames}.`,
        ),
        durationFrames,
      };
    }

    if (
      transitionType === VisualTransitionKind.DipToSolidColor &&
      (dipColor === undefined || !isValidColor(dipColor))
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_dip_color_invalid",
          "Dip to solid color requires valid RGB color channels.",
        ),
        durationFrames,
      };
    }

    const window = makeTransitionWindow(
      candidateCut.cutFrame,
      durationFrames,
    );
    if (
      window.startFrame < outgoing.interval.startFrame ||
      window.endFrame > clipEndFrame(incoming)
    ) {
      return {
        valid: false,
        issue: makeIssue(
          "transition_window_invalid",
          "The centered transition window must fit within both adjoining clips.",
        ),
        durationFrames,
      };
    }

    if (checkConflicts) {
      for (const existing of composition.transitions) {
        if (existing.transitionId === excludeTransitionId) {
          continue;
        }

        const existingWindow = this.existingTransitionWindow(
          composition,
          existing,
        );
        if (existingWindow === null) {
          return {
            valid: false,
            issue: makeIssue(
              "transition_existing_invalid",
              "An existing transition no longer has a valid adjoining cut.",
            ),
            durationFrames,
          };
        }

        if (
          existingWindow.trackId === outgoing.trackId &&
          window.startFrame < existingWindow.endFrame &&
          existingWindow.startFrame < window.endFrame
        ) {
          return {
            valid: false,
            issue: makeIssue(
              "transition_window_overlap",
              "Transition windows on the same track cannot overlap.",
            ),
            durationFrames,
          };
        }
      }
    }

    return {
      valid: true,
      outgoing,
      incoming,
      trackId: outgoing.trackId,
      cutFrame: candidateCut.cutFrame,
      durationFrames,
      startFrame: window.startFrame,
      endFrame: window.endFrame,
    };
  }

  private existingTransitionWindow(
    composition: ProjectCompositionConsistencyAggregate,
    transition: TimelineTransitionEntity,
  ): TransitionWindow | null {
    if (
      !Number.isSafeInteger(transition.durationFrames) ||
      transition.durationFrames < 2
    ) {
      return null;
    }

    const cutFrame = this.deriveCutFrame(
      composition,
      transition.outgoingClipId,
      transition.incomingClipId,
    );
    if (cutFrame === null) {
      return null;
    }

    const outgoing = composition.clips.find(
      (clip) => clip.clipId === transition.outgoingClipId,
    );
    if (outgoing === undefined) {
      return null;
    }

    const window = makeTransitionWindow(cutFrame, transition.durationFrames);

    return {
      trackId: outgoing.trackId,
      startFrame: window.startFrame,
      endFrame: window.endFrame,
    };
  }

  private transitionFieldError(
    issue: BrowserRuntimeIssue,
  ): Record<string, string> {
    if (issue.code.includes("duration")) {
      return { durationFrames: issue.message };
    }

    if (issue.code.includes("color")) {
      return { dipColor: issue.message };
    }

    if (issue.code.includes("kind")) {
      return { kind: issue.message };
    }

    return { transition: issue.message };
  }

  private commitComposition(
    projectId: string,
    candidateComposition: ProjectCompositionConsistencyAggregate,
    commandKind: string,
    affectedClipIds: string[],
  ): CommitResult {
    // 
    const result = this.compositionAuthoringController.commitEdit({
      projectId,
      nextComposition: candidateComposition,
      command: {
        kind: commandKind,
        affectedClipIds,
      },
    });

    if (!result.accepted) {
      if (result.issue === undefined) {
        throw new Error(
          "A rejected composition edit must include its validation issue.",
        );
      }

      return { accepted: false, issue: result.issue };
    }

    if (result.composition === undefined) {
      throw new Error(
        "An accepted composition edit must include its complete composition.",
      );
    }

    const projection = this.editorCompositionState.getProjectProjection(projectId);
    if (
      this.editorCompositionState.getActiveProjectId() !== projectId ||
      projection === null ||
      projection.projectId !== projectId ||
      projection.workingComposition !== result.composition
    ) {
      throw new Error(
        "The accepted transition edit is not observable in the active project composition.",
      );
    }

    const cursor = this.editorUiState.getCursor(projectId);
    if (cursor === null || cursor.projectId !== projectId) {
      throw new Error(
        "The accepted transition edit has no active project preview cursor.",
      );
    }

    const compositionVersion =
      this.compositionPreviewController.getCompositionVersion(projectId);
    this.compositionPreviewController.requestSample(
      projectId,
      cursor.playheadFrame,
      compositionVersion,
    );

    return {
      accepted: true,
      composition: result.composition,
      compositionVersion,
    };
  }

}

// 
