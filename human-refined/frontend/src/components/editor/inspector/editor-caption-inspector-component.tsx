import { IconButton } from "../../shared/icon-button";
import { Bold, Italic } from "lucide-react";
import React, { useEffect, useState } from "react";

import { CAPTION_FONT_FAMILY_OPTIONS } from "../../../contracts/caption-font-catalog";
import type { EditorInspectorDraft } from "../../../state/browserState";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { EditorUiState } from "../../../state/editor/editor-ui-state";
import { InspectorDraftState } from "../../../state/editor/inspector-draft-state";
import type { CaptionVisualProperties, CanvasRgbColor } from "../../../types/domain";

interface EditorCaptionInspectorComponentProps {
  projectId: string;
  editorCompositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  inspectorDraftState: InspectorDraftState;
  onDraftChange(projectId: string, clipId: string, field: string, value: unknown): void;
}

function colorInputValue(color: CanvasRgbColor): string {
  const hex = (channel: number): string =>
    Math.max(0, Math.min(255, Math.round(channel)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(color.red)}${hex(color.green)}${hex(color.blue)}`;
}

function DecimalInput(props: {
  label: string; value: number; digits: number; invalid: boolean;
  onChange(value: string): void;
}): React.ReactElement {
  const format = (value: number): string => value.toFixed(props.digits);
  const [text, setText] = useState(() => format(props.value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(format(props.value));
  }, [props.value, props.digits, focused]);
  return <input type="number" step="any" aria-label={props.label} aria-invalid={props.invalid}
    value={text} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    onChange={(event) => { setText(event.currentTarget.value); props.onChange(event.currentTarget.value); }} />;
}

function matchingCaptionDraft(
  draft: EditorInspectorDraft | null,
  projectId: string,
  clipId: string,
): Extract<EditorInspectorDraft, { kind: "caption" }> | null {
  return draft?.kind === "caption" &&
    draft.projectId === projectId &&
    draft.clipId === clipId
    ? draft
    : null;
}

export function EditorCaptionInspectorComponent(
  props: EditorCaptionInspectorComponentProps,
): React.ReactElement | null {
  const compositionProjection =
    props.editorCompositionState.useProjectProjection(props.projectId);
  const cursor = props.editorUiState.useCursor(props.projectId);
  const inspectorProjection = props.inspectorDraftState.useProjection();
  const selectedClipId =
    cursor?.projectId === props.projectId && cursor.selection?.kind === "clip"
      ? cursor.selection.targetId
      : null;
  const selectedClip = compositionProjection?.projectId === props.projectId
    ? compositionProjection.workingComposition.clips.find(
        (clip) => clip.clipId === selectedClipId,
      )
    : undefined;

  if (selectedClip?.kind !== "caption") {
    return null;
  }

  const draft = matchingCaptionDraft(
    inspectorProjection.draft,
    props.projectId,
    selectedClip.clipId,
  );
  const values: CaptionVisualProperties = {
    ...selectedClip.visual,
    ...(draft?.values ?? {}),
  };
  const errors = draft === null ? {} : inspectorProjection.fieldErrors;
  const updateText = (
    field: Exclude<keyof CaptionVisualProperties, "textColor" | "backgroundColor">,
    value: string | number | boolean,
  ): void => props.onDraftChange(props.projectId, selectedClip.clipId, field, value);

  return (
    <section className="editor-caption-inspector" aria-label="Caption inspector">
      <h2>Caption</h2>
      <label>
        Caption text
        <textarea
          value={values.text}
          aria-invalid={errors.text !== undefined}
          onChange={(event) => updateText("text", event.currentTarget.value)}
        />
      </label>
      {errors.text === undefined ? null : (
        <p className="action-error" role="alert">{errors.text}</p>
      )}
      <div className="caption-font-controls">
      <label>
        Font family
        <select
          value={values.fontFamilyId}
          aria-invalid={errors.fontFamilyId !== undefined}
          onChange={(event) => updateText("fontFamilyId", event.currentTarget.value)}
        >
          {CAPTION_FONT_FAMILY_OPTIONS.map((font) => (
            <option key={font.id} value={font.id}>{font.label}</option>
          ))}
        </select>
      </label>
      <label>
        Size
        <DecimalInput key={`${selectedClip.clipId}-size`} label="Font size (pixels)" digits={1} value={values.fontSizePixels}
          invalid={errors.fontSizePixels !== undefined} onChange={(value) => updateText("fontSizePixels", value)} />
      </label>
      </div>
      {errors.fontFamilyId === undefined ? null : (
        <p className="action-error" role="alert">{errors.fontFamilyId}</p>
      )}
      {errors.fontSizePixels === undefined ? null : (
        <p className="action-error" role="alert">{errors.fontSizePixels}</p>
      )}
      <div className="editor-caption-inspector-position">
        <label>
          Horizontal position (%)
          <DecimalInput key={`${selectedClip.clipId}-x`} label="Horizontal position (%)" digits={2} value={values.xPercent}
            invalid={errors.xPercent !== undefined} onChange={(value) => updateText("xPercent", value)} />
        </label>
        <label>
          Vertical position (%)
          <DecimalInput key={`${selectedClip.clipId}-y`} label="Vertical position (%)" digits={2} value={values.yPercent}
            invalid={errors.yPercent !== undefined} onChange={(value) => updateText("yPercent", value)} />
        </label>
      </div>
      {errors.xPercent === undefined ? null : (
        <p className="action-error" role="alert">{errors.xPercent}</p>
      )}
      {errors.yPercent === undefined ? null : (
        <p className="action-error" role="alert">{errors.yPercent}</p>
      )}
      <div className="caption-color-controls">
      <label>
        Text
        <input
          type="color"
          aria-label="Text color"
          value={colorInputValue(values.textColor)}
          aria-invalid={errors.textColor !== undefined}
          onChange={(event) =>
            props.onDraftChange(
              props.projectId,
              selectedClip.clipId,
              "textColor",
              event.currentTarget.value,
            )
          }
        />
      </label>
      <label>α<input type="number" min="0" max="100" step="any" aria-label="Caption opacity (%)"
        value={values.opacityPercent} aria-invalid={errors.opacityPercent !== undefined}
        onChange={(event) => updateText("opacityPercent", event.currentTarget.value)} /></label>
      <label>
        Background
        <input
          type="color"
          aria-label="Background color"
          value={colorInputValue(values.backgroundColor)}
          aria-invalid={errors.backgroundColor !== undefined}
          onChange={(event) =>
            props.onDraftChange(
              props.projectId,
              selectedClip.clipId,
              "backgroundColor",
              event.currentTarget.value,
            )
          }
        />
      </label>
      <label>α<input type="number" min="0" max="100" step="any" aria-label="Background opacity (%)"
        value={values.backgroundOpacityPercent} aria-invalid={errors.backgroundOpacityPercent !== undefined}
        onChange={(event) => updateText("backgroundOpacityPercent", event.currentTarget.value)} /></label>
      </div>
      {errors.textColor === undefined ? null : <p className="action-error" role="alert">{errors.textColor}</p>}
      {errors.backgroundColor === undefined ? null : (
        <p className="action-error" role="alert">{errors.backgroundColor}</p>
      )}
      {errors.opacityPercent === undefined ? null : <p className="action-error" role="alert">{errors.opacityPercent}</p>}
      {errors.backgroundOpacityPercent === undefined ? null : <p className="action-error" role="alert">{errors.backgroundOpacityPercent}</p>}
      <div className="caption-style-controls">
        <IconButton icon={Bold} type="button" aria-pressed={values.bold} onClick={() => updateText("bold", !values.bold)}>Bold</IconButton>
        <IconButton icon={Italic} type="button" aria-pressed={values.italic} onClick={() => updateText("italic", !values.italic)}>Italic</IconButton>
      </div>
      {errors.form === undefined ? null : (
        <p className="action-error" role="alert">{errors.form}</p>
      )}
    </section>
  );
}
