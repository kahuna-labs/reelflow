import React from "react";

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
  onCreate(projectId: string): void;
  onDraftChange(projectId: string, clipId: string, field: string, value: unknown): void;
  onApply(projectId: string, clipId: string): void;
  onCancel(projectId: string, clipId: string): void;
}

function colorInputValue(color: CanvasRgbColor): string {
  const hex = (channel: number): string =>
    Math.max(0, Math.min(255, Math.round(channel)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(color.red)}${hex(color.green)}${hex(color.blue)}`;
}

function colorFromInput(value: string): CanvasRgbColor {
  const channels = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value);
  if (channels === null) {
    return { red: 255, green: 255, blue: 255 };
  }
  return {
    red: Number.parseInt(channels[1], 16),
    green: Number.parseInt(channels[2], 16),
    blue: Number.parseInt(channels[3], 16),
  };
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
    return (
      <section className="editor-caption-inspector" aria-label="Caption inspector">
        <h2>Captions</h2>
        <button type="button" onClick={() => props.onCreate(props.projectId)}>
          Add caption at playhead
        </button>
        <p>Select a caption on the canvas or timeline to edit its properties.</p>
      </section>
    );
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
  const hasDraft = draft !== null;
  const hasChanges = hasDraft && Object.keys(draft.values).length > 0;
  const hasFieldErrors = Object.keys(errors).some((field) => field !== "form");
  const updateText = (
    field: Exclude<keyof CaptionVisualProperties, "textColor" | "backgroundColor">,
    value: string | number | boolean,
  ): void => props.onDraftChange(props.projectId, selectedClip.clipId, field, value);

  return (
    <section className="editor-caption-inspector" aria-label="Caption inspector">
      <h2>Caption</h2>
      <button type="button" onClick={() => props.onCreate(props.projectId)}>
        Add caption at playhead
      </button>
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
      {errors.fontFamilyId === undefined ? null : (
        <p className="action-error" role="alert">{errors.fontFamilyId}</p>
      )}
      <label>
        Font size (pixels)
        <input
          type="number"
          step="any"
          value={values.fontSizePixels}
          aria-invalid={errors.fontSizePixels !== undefined}
          onChange={(event) => updateText("fontSizePixels", event.currentTarget.value)}
        />
      </label>
      {errors.fontSizePixels === undefined ? null : (
        <p className="action-error" role="alert">{errors.fontSizePixels}</p>
      )}
      <div className="editor-caption-inspector-position">
        <label>
          Horizontal position (%)
          <input
            type="number"
            step="any"
            value={values.xPercent}
            aria-invalid={errors.xPercent !== undefined}
            onChange={(event) => updateText("xPercent", event.currentTarget.value)}
          />
        </label>
        <label>
          Vertical position (%)
          <input
            type="number"
            step="any"
            value={values.yPercent}
            aria-invalid={errors.yPercent !== undefined}
            onChange={(event) => updateText("yPercent", event.currentTarget.value)}
          />
        </label>
      </div>
      {errors.xPercent === undefined ? null : (
        <p className="action-error" role="alert">{errors.xPercent}</p>
      )}
      {errors.yPercent === undefined ? null : (
        <p className="action-error" role="alert">{errors.yPercent}</p>
      )}
      <label>
        Text color
        <input
          type="color"
          value={colorInputValue(values.textColor)}
          aria-invalid={errors.textColor !== undefined}
          onChange={(event) =>
            props.onDraftChange(
              props.projectId,
              selectedClip.clipId,
              "textColor",
              colorFromInput(event.currentTarget.value),
            )
          }
        />
      </label>
      {errors.textColor === undefined ? null : (
        <p className="action-error" role="alert">{errors.textColor}</p>
      )}
      <label>
        Background color
        <input
          type="color"
          value={colorInputValue(values.backgroundColor)}
          aria-invalid={errors.backgroundColor !== undefined}
          onChange={(event) =>
            props.onDraftChange(
              props.projectId,
              selectedClip.clipId,
              "backgroundColor",
              colorFromInput(event.currentTarget.value),
            )
          }
        />
      </label>
      {errors.backgroundColor === undefined ? null : (
        <p className="action-error" role="alert">{errors.backgroundColor}</p>
      )}
      {(
        ["backgroundOpacityPercent", "opacityPercent", "fadeInFrames", "fadeOutFrames"] as const
      ).map((field) => (
        <label key={field}>
          {field === "backgroundOpacityPercent"
            ? "Background opacity (%)"
            : field === "opacityPercent"
              ? "Caption opacity (%)"
              : field === "fadeInFrames"
                ? "Fade in (frames)"
                : "Fade out (frames)"}
          <input
            type="number"
            step="any"
            value={values[field]}
            aria-invalid={errors[field] !== undefined}
            onChange={(event) => updateText(field, event.currentTarget.value)}
          />
          {errors[field] === undefined ? null : (
            <span className="action-error" role="alert">{errors[field]}</span>
          )}
        </label>
      ))}
      <label>
        <input
          type="checkbox"
          checked={values.bold}
          onChange={(event) => updateText("bold", event.currentTarget.checked)}
        />
        Bold
      </label>
      <label>
        <input
          type="checkbox"
          checked={values.italic}
          onChange={(event) => updateText("italic", event.currentTarget.checked)}
        />
        Italic
      </label>
      {errors.form === undefined ? null : (
        <p className="action-error" role="alert">{errors.form}</p>
      )}
      <div className="editor-caption-inspector-actions">
        <button
          type="button"
          disabled={!hasChanges || hasFieldErrors}
          onClick={() => props.onApply(props.projectId, selectedClip.clipId)}
        >
          Apply
        </button>
        <button
          type="button"
          disabled={!hasDraft}
          onClick={() => props.onCancel(props.projectId, selectedClip.clipId)}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
