import { IconButton } from "../../shared/icon-button";
import { ArrowDown, ArrowUp, Check, Trash2, X } from "lucide-react";
import React, { useEffect, useState } from "react";

import type { EditorInspectorDraft } from "../../../state/browserState";
import type { EffectStackController } from "../../../controllers/editor/effect-stack-controller";
import { visualEffectAvailability } from "../../../controllers/editor/effect-stack-controller";
import type { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import type { InspectorDraftState } from "../../../state/editor/inspector-draft-state";
import type {
  CanvasRgbColor,
  TimelineClipEntity,
  VisualEffectKind,
  VisualEffectParameters,
} from "../../../types/domain";
import { VisualEffectKind as VisualEffectKindValue } from "../../../types/domain";

type EffectInspectorDraft = Extract<EditorInspectorDraft, { kind: "effect" }>;

interface EditorEffectInspectorComponentProps {
  projectId: string;
  clipId: string | null;
  compositionState: EditorCompositionState;
  inspectorDraftState: InspectorDraftState;
  effectStackController: EffectStackController;
  onDiscardDraft(projectId: string, clipId: string, effectEntryId: string): void;
}

interface NumericEffectField {
  parameter: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}

function effectLabel(kind: VisualEffectKind): string {
  return kind
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function rgbToHex(color: CanvasRgbColor): string {
  return `#${color.red.toString(16).padStart(2, "0")}${color.green
    .toString(16)
    .padStart(2, "0")}${color.blue.toString(16).padStart(2, "0")}`;
}

function hexToRgb(value: string): CanvasRgbColor {
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

function numericFields(
  parameters: VisualEffectParameters,
): NumericEffectField[] {
  switch (parameters.kind) {
    case VisualEffectKindValue.Brightness:
      return [{ parameter: "amountPercent", label: "Brightness", value: parameters.amountPercent, min: -100, max: 100, step: 1, unit: "%" }];
    case VisualEffectKindValue.Contrast:
      return [{ parameter: "amountPercent", label: "Contrast", value: parameters.amountPercent, min: 0, max: 200, step: 1, unit: "%" }];
    case VisualEffectKindValue.Saturation:
      return [{ parameter: "amountPercent", label: "Saturation", value: parameters.amountPercent, min: 0, max: 200, step: 1, unit: "%" }];
    case VisualEffectKindValue.HueShift:
      return [{ parameter: "degrees", label: "Hue shift", value: parameters.degrees, min: -180, max: 180, step: 1, unit: "°" }];
    case VisualEffectKindValue.Exposure:
      return [{ parameter: "stops", label: "Exposure", value: parameters.stops, min: -2, max: 2, step: 0.1, unit: " stops" }];
    case VisualEffectKindValue.Gamma:
      return [{ parameter: "gamma", label: "Gamma", value: parameters.gamma, min: 0.5, max: 2, step: 0.01, unit: "" }];
    case VisualEffectKindValue.Grayscale:
      return [{ parameter: "amountPercent", label: "Grayscale", value: parameters.amountPercent, min: 0, max: 100, step: 1, unit: "%" }];
    case VisualEffectKindValue.Sepia:
      return [{ parameter: "amountPercent", label: "Sepia", value: parameters.amountPercent, min: 0, max: 100, step: 1, unit: "%" }];
    case VisualEffectKindValue.GaussianBlur:
      return [{ parameter: "radiusPixels", label: "Blur radius", value: parameters.radiusPixels, min: 0, max: 20, step: 0.1, unit: " px" }];
    case VisualEffectKindValue.Sharpen:
      return [{ parameter: "strengthPercent", label: "Sharpen strength", value: parameters.strengthPercent, min: 0, max: 100, step: 1, unit: "%" }];
    case VisualEffectKindValue.Vignette:
      return [{ parameter: "strengthPercent", label: "Vignette strength", value: parameters.strengthPercent, min: 0, max: 100, step: 1, unit: "%" }];
    case VisualEffectKindValue.Pixelate:
      return [{ parameter: "blockSizePixels", label: "Block size", value: parameters.blockSizePixels, min: 2, max: 32, step: 1, unit: " px" }];
    case VisualEffectKindValue.ChromaKey:
      return [{ parameter: "tolerancePercent", label: "Tolerance", value: parameters.tolerancePercent, min: 0, max: 100, step: 1, unit: "%" }];
  }
}

function effectDraftFor(
  draft: EditorInspectorDraft | null,
  projectId: string,
  clipId: string,
  effectEntryId: string,
): EffectInspectorDraft | null {
  return draft?.kind === "effect" &&
    draft.projectId === projectId &&
    draft.clipId === clipId &&
    draft.effectEntryId === effectEntryId
    ? draft
    : null;
}

function isVisualClip(
  clip: TimelineClipEntity | undefined,
): clip is Extract<TimelineClipEntity, { kind: "video" | "image" | "caption" }> {
  return clip !== undefined && clip.kind !== "audio";
}

export function EditorEffectInspectorComponent(
  props: EditorEffectInspectorComponentProps,
): React.ReactElement {
  const projection = props.compositionState.useProjectProjection(props.projectId);
  const inspectorProjection = props.inspectorDraftState.useProjection();
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setFeedback(null);
  }, [props.projectId, props.clipId]);

  if (
    projection === null ||
    projection.projectId !== props.projectId ||
    props.clipId === null
  ) {
    return (
      <section className="editor-effect-inspector" aria-label="Visual effects">
        <h2>Visual effects</h2>
        <p role="status">Select a video, image, or caption clip to edit its effects.</p>
      </section>
    );
  }

  const clip = projection.workingComposition.clips.find(
    (candidate) => candidate.clipId === props.clipId,
  );

  if (clip === undefined) {
    return (
      <section className="editor-effect-inspector" aria-label="Visual effects">
        <h2>Visual effects</h2>
        <p role="status">The selected clip is no longer available.</p>
      </section>
    );
  }

  if (!isVisualClip(clip)) {
    return (
      <section className="editor-effect-inspector" aria-label="Visual effects">
        <h2>Visual effects</h2>
        <p role="status">Visual effects can be added only to video, image, or caption clips.</p>
      </section>
    );
  }

  const setOutcomeFeedback = (result: {
    accepted: boolean;
    issue?: { message: string };
  }): void => {
    setFeedback(
      result.accepted
        ? null
        : result.issue?.message ?? "The effect change could not be applied.",
    );
  };

  const updateParameter = (
    effectEntryId: string,
    parameter: string,
    value: unknown,
  ): void => {
    const result = props.effectStackController.updateParameterDraft({
      projectId: props.projectId,
      clipId: clip.clipId,
      effectEntryId,
      parameter,
      value,
    });
    setOutcomeFeedback(result);
  };

  const addEffect = (effectId: VisualEffectKind): void => {
    setOutcomeFeedback(
      props.effectStackController.addEffect({
        projectId: props.projectId,
        clipId: clip.clipId,
        effectId,
      }),
    );
  };

  const effects = clip.effects;
  const usedEffectKinds = new Set(effects.map((entry) => entry.parameters.kind));
  const effectOptions = Object.values(VisualEffectKindValue).filter(
    (effectId) => !usedEffectKinds.has(effectId) && visualEffectAvailability(clip, effectId).available,
  );

  return (
    <section className="editor-effect-inspector" aria-label="Visual effects">
      <h2>Visual effects</h2>
      <p>Effects apply to this clip in the listed order.</p>

      <label className="editor-effect-add">
        <span className="icon-button-label">Add visual effect</span>
        <select
          aria-label="Add visual effect"
          value=""
          disabled={effectOptions.length === 0}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value !== "") addEffect(value as VisualEffectKind);
          }}
        >
          <option value="">{effectOptions.length === 0 ? "All effects added" : "Add visual effect"}</option>
          {effectOptions.map((effectId) => (
            <option key={effectId} value={effectId}>{effectLabel(effectId)}</option>
          ))}
        </select>
      </label>

      {effects.length === 0 ? (
        <p role="status">No effects on this clip.</p>
      ) : (
        <ol className="editor-effect-stack" aria-label="Applied visual effects">
          {effects.map((entry, index) => {
            const draft = effectDraftFor(
              inspectorProjection.draft,
              props.projectId,
              clip.clipId,
              entry.effectEntryId,
            );
            const parameters = draft?.parameters.kind === entry.parameters.kind
              ? { ...entry.parameters, ...draft.parameters } as VisualEffectParameters
              : entry.parameters;
            const hasParameterErrors =
              draft !== null && Object.keys(inspectorProjection.fieldErrors).length > 0;
            const changed = JSON.stringify(parameters) !== JSON.stringify(entry.parameters);
            const label = effectLabel(entry.parameters.kind);

            const applyDraft = (): void => {
              if (draft === null || hasParameterErrors || !changed) {
                return;
              }
              setOutcomeFeedback(
                props.effectStackController.configureEffect({
                  projectId: props.projectId,
                  clipId: clip.clipId,
                  effectEntryId: entry.effectEntryId,
                  draft: parameters,
                }),
              );
            };

            const reorder = (destinationIndex: number): void => {
              setOutcomeFeedback(
                props.effectStackController.reorderEffect({
                  projectId: props.projectId,
                  clipId: clip.clipId,
                  effectEntryId: entry.effectEntryId,
                  destinationIndex,
                }),
              );
            };

            const remove = (): void => {
              setOutcomeFeedback(
                props.effectStackController.removeEffect({
                  projectId: props.projectId,
                  clipId: clip.clipId,
                  effectEntryId: entry.effectEntryId,
                }),
              );
            };

            return (
              <li key={entry.effectEntryId} className="editor-effect-entry">
                <fieldset>
                  <legend className="visually-hidden">{index + 1}. {label}</legend>
                  <div className="editor-effect-entry-heading">
                    <div className="editor-effect-entry-actions">
                    <IconButton icon={ArrowUp}
                      type="button"
                      aria-label={`Move ${label} up`}
                      disabled={index === 0}
                      onClick={() => reorder(index - 1)}
                    >
                      Move up
                    </IconButton>
                    <IconButton icon={ArrowDown}
                      type="button"
                      aria-label={`Move ${label} down`}
                      disabled={index === effects.length - 1}
                      onClick={() => reorder(index + 1)}
                    >
                      Move down
                    </IconButton>
                    <IconButton icon={Trash2} type="button" onClick={remove}>
                      Remove {label}
                    </IconButton>
                    </div>
                    <span>{index + 1}. {label}</span>
                  </div>

                  {numericFields(parameters).map((field) => (
                    <label key={field.parameter} className="editor-effect-field">
                      <span>{field.label}</span>
                      <input
                        type="range"
                        min={field.min}
                        max={field.max}
                        step={field.step}
                        value={field.value}
                        aria-label={`${label} ${field.label}`}
                        onChange={(event) =>
                          updateParameter(
                            entry.effectEntryId,
                            field.parameter,
                            Number(event.currentTarget.value),
                          )
                        }
                      />
                      <output>{field.value}{field.unit}</output>
                      {inspectorProjection.fieldErrors[field.parameter] === undefined ? null : (
                        <span role="alert">{inspectorProjection.fieldErrors[field.parameter]}</span>
                      )}
                    </label>
                  ))}

                  {parameters.kind === VisualEffectKindValue.ChromaKey ? (
                    <label className="editor-effect-field">
                      <span>Key color</span>
                      <input
                        type="color"
                        value={rgbToHex(parameters.keyColor)}
                        aria-label="Chroma key color"
                        onChange={(event) =>
                          updateParameter(
                            entry.effectEntryId,
                            "keyColor",
                            hexToRgb(event.currentTarget.value),
                          )
                        }
                      />
                      {inspectorProjection.fieldErrors.keyColor === undefined ? null : (
                        <span role="alert">{inspectorProjection.fieldErrors.keyColor}</span>
                      )}
                    </label>
                  ) : null}

                  {draft === null ? null : (
                    <div className="editor-effect-draft-actions">
                      <IconButton icon={Check}
                        type="button"
                        disabled={!changed || hasParameterErrors}
                        onClick={applyDraft}
                      >
                        Apply
                      </IconButton>
                      <IconButton icon={X}
                        type="button"
                        onClick={() =>
                          props.onDiscardDraft(props.projectId, clip.clipId, entry.effectEntryId)
                        }
                      >
                        Cancel
                      </IconButton>
                    </div>
                  )}
                </fieldset>
              </li>
            );
          })}
        </ol>
      )}

      {feedback === null ? null : <p className="action-error" role="alert">{feedback}</p>}
    </section>
  );
}
