import { IconButton } from "../../shared/icon-button";
import { Blend, Trash2 } from "lucide-react";
import React from "react";

import type { EditorInspectorDraft } from "../../../state/browserState";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";
import { InspectorDraftState } from "../../../state/editor/inspector-draft-state";
import {
  TransitionThumbnail,
  transitionLabel,
} from "../transition-choice-visual";
import {
  VisualTransitionKind,
  type CanvasRgbColor,
  type TimelineTransitionEntity,
} from "../../../types/domain";

type TransitionValues = Extract<
  EditorInspectorDraft,
  { kind: "transition" }
>["values"];

interface EditorTransitionInspectorActions {
  createTransitionAtPlayhead(
    projectId: string,
    kind: VisualTransitionKind,
  ): string | null;
  handleTransitionApply(
    projectId: string,
    transitionId: string,
    draft: TransitionValues,
  ): void;
  handleRemoveTransition(projectId: string, transitionId: string): void;
}

interface EditorTransitionInspectorComponentProps {
  projectId: string;
  compositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  inspectorDraftState: InspectorDraftState;
  browserRuntimeEditor: EditorTransitionInspectorActions;
}

const BLACK: CanvasRgbColor = { red: 0, green: 0, blue: 0 };

function rgbToHex(color: CanvasRgbColor): string {
  const channel = (value: number): string =>
    value.toString(16).padStart(2, "0");
  return `#${channel(color.red)}${channel(color.green)}${channel(color.blue)}`;
}

function hexToRgb(value: string): CanvasRgbColor {
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

function matchingTransitionDraft(
  draft: EditorInspectorDraft | null,
  projectId: string,
  transitionId: string,
): TransitionValues | undefined {
  return draft?.kind === "transition" &&
    draft.projectId === projectId &&
    draft.transitionId === transitionId
    ? draft.values
    : undefined;
}

function transitionColor(transition: TimelineTransitionEntity): CanvasRgbColor {
  return transition.kind === VisualTransitionKind.DipToSolidColor
    ? transition.dipColor ?? BLACK
    : BLACK;
}

export function EditorTransitionInspectorComponent(
  props: EditorTransitionInspectorComponentProps,
): React.ReactElement {
  const [creationFeedback, setCreationFeedback] = React.useState<string | null>(
    null,
  );
  const projection = props.compositionState.useProjectProjection(props.projectId);
  const cursor = props.editorUiState.useCursor(props.projectId);
  const inspectorProjection = props.inspectorDraftState.useProjection();

  if (projection === null || projection.projectId !== props.projectId) {
    return (
      <section className="editor-transition-inspector" aria-label="Transition inspector">
        <h2>Transitions</h2>
        <p role="status">Open the project to edit transitions.</p>
      </section>
    );
  }

  const selectedTransition =
    cursor?.selection?.kind === "transition"
      ? projection.workingComposition.transitions.find(
          (transition) => transition.transitionId === cursor.selection?.targetId,
        ) ?? null
      : null;

  const values = selectedTransition === null
    ? undefined
    : matchingTransitionDraft(
        inspectorProjection.draft,
        props.projectId,
        selectedTransition.transitionId,
      );
  const currentKind = values?.kind ?? selectedTransition?.kind;
  const currentDuration =
    values?.durationFrames ?? selectedTransition?.durationFrames;
  const currentColor =
    values?.dipColor ??
    (selectedTransition === null ? BLACK : transitionColor(selectedTransition));
  const kindError = values === undefined ? undefined : inspectorProjection.fieldErrors.kind;
  const durationError = values === undefined
    ? undefined
    : inspectorProjection.fieldErrors.durationFrames;
  const colorError = values === undefined ? undefined : inspectorProjection.fieldErrors.dipColor;
  const formError = values === undefined
    ? undefined
    : inspectorProjection.fieldErrors.transition;
  const visibleError =
    selectedTransition === null ? creationFeedback : formError;
  const hasDraft = values !== undefined;

  const setDraft = (nextKind: VisualTransitionKind, durationFrames: number, dipColor?: CanvasRgbColor): void => {
    if (selectedTransition === null) {
      return;
    }

    props.inspectorDraftState.setInspectorDraft({
      kind: "transition",
      projectId: props.projectId,
      transitionId: selectedTransition.transitionId,
      values: {
        kind: nextKind,
        durationFrames,
        ...(nextKind === VisualTransitionKind.DipToSolidColor
          ? { dipColor: dipColor ?? BLACK }
          : {}),
      },
    });
  };

  const chooseKind = (kind: VisualTransitionKind): void => {
    if (selectedTransition === null) {
      setCreationFeedback(
        props.browserRuntimeEditor.createTransitionAtPlayhead(
          props.projectId,
          kind,
        ),
      );
      return;
    }

    setCreationFeedback(null);
    const nextColor = kind === VisualTransitionKind.DipToSolidColor
      ? currentKind === VisualTransitionKind.DipToSolidColor
        ? currentColor
        : BLACK
      : undefined;
    setDraft(kind, currentDuration ?? 2, nextColor);
  };

  return (
    <section className="editor-transition-inspector" aria-label="Transition inspector">
      <h2>{selectedTransition === null ? "Transition choices" : "Transition inspector"}</h2>
      {selectedTransition === null ? (
        <p>Place the playhead at a shared cut, then choose a transition.</p>
      ) : (
        <>
          <p>Changes stay in the inspector until you apply them.</p>
          <label>
            Duration (frames)
            <input
              aria-label="Transition duration in frames"
              type="number"
              min={2}
              step={1}
              value={currentDuration ?? selectedTransition.durationFrames}
              onChange={(event) =>
                setDraft(
                  currentKind ?? selectedTransition.kind,
                  Number(event.currentTarget.value),
                  currentKind === VisualTransitionKind.DipToSolidColor
                    ? currentColor
                    : undefined,
                )
              }
            />
          </label>
          {durationError === undefined ? null : (
            <p className="action-error" role="alert">{durationError}</p>
          )}
          {currentKind === VisualTransitionKind.DipToSolidColor ? (
            <label>
              Dip color
              <input
                aria-label="Transition dip color"
                type="color"
                value={rgbToHex(currentColor)}
                onChange={(event) =>
                  setDraft(
                    currentKind,
                    currentDuration ?? selectedTransition.durationFrames,
                    hexToRgb(event.currentTarget.value),
                  )
                }
              />
            </label>
          ) : null}
          {colorError === undefined ? null : (
            <p className="action-error" role="alert">{colorError}</p>
          )}
          {kindError === undefined ? null : (
            <p className="action-error" role="alert">{kindError}</p>
          )}
        </>
      )}
      {visibleError === undefined || visibleError === null ? null : (
        <p className="action-error" role="alert">
          {visibleError}
        </p>
      )}

      <div role="group" aria-label="Built-in transitions">
        {Object.values(VisualTransitionKind).map((kind) => (
          <IconButton icon={Blend}
            key={kind}
            type="button"
            visual={<TransitionThumbnail kind={kind} />}
            aria-label={transitionLabel(kind)}
            aria-pressed={currentKind === kind}
            title={transitionLabel(kind)}
            onClick={() => chooseKind(kind)}
            className="transition-choice"
          >
            {transitionLabel(kind)}
          </IconButton>
        ))}
      </div>

      {selectedTransition === null ? null : (
        <div className="editor-transition-inspector-actions">
          <IconButton icon={Trash2}
            type="button"
            onClick={() => props.browserRuntimeEditor.handleRemoveTransition(props.projectId, selectedTransition.transitionId)}
          >
            Remove transition
          </IconButton>
          <IconButton icon={Blend}
            type="button"
            disabled={!hasDraft}
            onClick={() =>
              props.browserRuntimeEditor.handleTransitionApply(
                props.projectId,
                selectedTransition.transitionId,
                values ?? {},
              )
            }
          >
            Apply transition
          </IconButton>
        </div>
      )}
    </section>
  );
}
