import React from "react";

import type {
  EditorInspectorDraft,
} from "../../../state/browserState";
import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { InspectorDraftState } from "../../../state/editor/inspector-draft-state";
import {
  ProjectFrameRate,
  type CanvasRgbColor,
} from "../../../types/domain";

type ProjectSettingsDraft = Extract<
  EditorInspectorDraft,
  { kind: "project" }
>;

interface EditorProjectSettingsInspectorComponentProps {
  projectId: string;
  editorCompositionState: EditorCompositionState;
  inspectorDraftState: InspectorDraftState;
  compositionAuthoringController: CompositionAuthoringController;
}

function matchingProjectDraft(
  draft: EditorInspectorDraft | null,
  projectId: string,
): ProjectSettingsDraft | undefined {
  return draft?.kind === "project" && draft.projectId === projectId
    ? draft
    : undefined;
}

function rgbToHex(color: CanvasRgbColor): string {
  const red = color.red.toString(16).padStart(2, "0");
  const green = color.green.toString(16).padStart(2, "0");
  const blue = color.blue.toString(16).padStart(2, "0");

  return `#${red}${green}${blue}`;
}

function hexToRgb(value: string): CanvasRgbColor {
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

function frameRateFromSelectValue(value: string): ProjectFrameRate {
  switch (value) {
    case "24":
      return ProjectFrameRate.F24;
    case "25":
      return ProjectFrameRate.F25;
    case "30":
      return ProjectFrameRate.F30;
    default:
      throw new TypeError(`Unsupported project frame rate: ${value}`);
  }
}

export function EditorProjectSettingsInspectorComponent(
  props: EditorProjectSettingsInspectorComponentProps,
): React.ReactElement {
  const compositionProjection =
    props.editorCompositionState.useProjectProjection(props.projectId);
  const inspectorProjection = props.inspectorDraftState.useProjection();

  if (
    compositionProjection === null ||
    compositionProjection.projectId !== props.projectId
  ) {
    return (
      <section
        className="editor-project-settings"
        aria-label="Project settings"
      >
        <h2>Project settings</h2>
        <p role="status">Project settings are unavailable until the project is open.</p>
      </section>
    );
  }

  const settingsDraft = matchingProjectDraft(
    inspectorProjection.draft,
    props.projectId,
  );
  const backgroundColor =
    settingsDraft?.backgroundColor ??
    compositionProjection.workingComposition.canvas.backgroundColor;
  const frameRate =
    settingsDraft?.frameRate ??
    compositionProjection.workingComposition.frameRate;
  const formError =
    settingsDraft === undefined
      ? undefined
      : inspectorProjection.fieldErrors.form;

  const updateSettingsDraft = (
    values: {
      backgroundColor?: CanvasRgbColor;
      frameRate?: ProjectFrameRate;
    },
  ): void => {
    const currentComposition =
      props.editorCompositionState.getProjectProjection(props.projectId);

    if (
      props.editorCompositionState.getActiveProjectId() !== props.projectId ||
      currentComposition === null ||
      currentComposition.projectId !== props.projectId
    ) {
      return;
    }

    const currentDraft = matchingProjectDraft(
      props.inspectorDraftState.getProjection().draft,
      props.projectId,
    );

    props.inspectorDraftState.setInspectorDraft({
      kind: "project",
      projectId: props.projectId,
      backgroundColor:
        values.backgroundColor ??
        currentDraft?.backgroundColor ??
        currentComposition.workingComposition.canvas.backgroundColor,
      frameRate:
        values.frameRate ??
        currentDraft?.frameRate ??
        currentComposition.workingComposition.frameRate,
    });
  };

  const applySettings = (): void => {
    if (
      props.editorCompositionState.getActiveProjectId() !== props.projectId
    ) {
      return;
    }

    const currentDraft = matchingProjectDraft(
      props.inspectorDraftState.getProjection().draft,
      props.projectId,
    );

    if (currentDraft === undefined) {
      return;
    }

    const result = props.compositionAuthoringController.applyProjectSettings({
      projectId: props.projectId,
      ...(currentDraft.backgroundColor === undefined
        ? {}
        : { backgroundColor: currentDraft.backgroundColor }),
      ...(currentDraft.frameRate === undefined
        ? {}
        : { frameRate: currentDraft.frameRate }),
    });

    if (!result.accepted) {
      const issue = result.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A rejected project-settings edit must include its issue.",
        );
      }

      props.inspectorDraftState.setInspectorDraft(currentDraft, {
        form: issue.message,
      });
      return;
    }

    props.inspectorDraftState.clearInspectorDraft(currentDraft);
  };

  const cancelSettings = (): void => {
    if (
      props.editorCompositionState.getActiveProjectId() !== props.projectId
    ) {
      return;
    }

    const currentDraft = matchingProjectDraft(
      props.inspectorDraftState.getProjection().draft,
      props.projectId,
    );

    if (currentDraft !== undefined) {
      props.inspectorDraftState.clearInspectorDraft(currentDraft);
    }
  };

  const hasSettingsDraft =
    settingsDraft?.backgroundColor !== undefined ||
    settingsDraft?.frameRate !== undefined;

  return (
    <section
      className="editor-project-settings"
      aria-label="Project settings"
    >
      <h2>Project settings</h2>

      <label>
        Canvas background
        {/* Typing stays in InspectorDraftState until explicit Apply. */}
        <input
          type="color"
          value={rgbToHex(backgroundColor)}
          onChange={(event) =>
            updateSettingsDraft({
              backgroundColor: hexToRgb(event.currentTarget.value),
            })
          }
        />
      </label>

      <label>
        Frame rate
        {/* Frame-rate selection remains an inspector draft. */}
        <select
          value={String(frameRate)}
          onChange={(event) =>
            updateSettingsDraft({
              frameRate: frameRateFromSelectValue(
                event.currentTarget.value,
              ),
            })
          }
        >
          <option value="24">24 fps</option>
          <option value="25">25 fps</option>
          <option value="30">30 fps</option>
        </select>
      </label>

      {formError === undefined ? null : (
        <p className="action-error" role="alert">
          {formError}
        </p>
      )}

      {/* Apply sends the complete draft through the existing authoring controller. */}
      <div className="editor-project-settings-actions">
        <button
          type="button"
          disabled={!hasSettingsDraft}
          onClick={applySettings}
        >
          Apply
        </button>
        <button
          type="button"
          disabled={!hasSettingsDraft}
          onClick={cancelSettings}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

//  */
