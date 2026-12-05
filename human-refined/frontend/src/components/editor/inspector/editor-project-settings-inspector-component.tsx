import React, { useState } from "react";

import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { ProjectFrameRate, type CanvasRgbColor } from "../../../types/domain";

interface EditorProjectSettingsInspectorComponentProps {
  projectId: string;
  editorCompositionState: EditorCompositionState;
  compositionAuthoringController: CompositionAuthoringController;
  children?: React.ReactNode;
}

function rgbToHex(color: CanvasRgbColor): string {
  return `#${color.red.toString(16).padStart(2, "0")}${color.green.toString(16).padStart(2, "0")}${color.blue.toString(16).padStart(2, "0")}`;
}

function hexToRgb(value: string): CanvasRgbColor {
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16),
  };
}

export function EditorProjectSettingsInspectorComponent(
  props: EditorProjectSettingsInspectorComponentProps,
): React.ReactElement {
  const projection = props.editorCompositionState.useProjectProjection(props.projectId);
  const [error, setError] = useState<string | null>(null);

  const update = (settings: { backgroundColor?: CanvasRgbColor; frameRate?: ProjectFrameRate }): void => {
    const result = props.compositionAuthoringController.applyProjectSettings({
      projectId: props.projectId,
      ...settings,
    });
    setError(result.accepted ? null : result.issue?.message ?? "Project settings could not be updated.");
  };

  return (
    <section className="editor-project-settings" aria-label="Project settings">
      <h2>Project settings</h2>
      {projection === null || projection.projectId !== props.projectId ? (
        <p role="status">Project settings are unavailable until the project is open.</p>
      ) : (
        <div className="project-settings-controls">
          <label>
            <span>Color</span>
            <input
              type="color"
              aria-label="Canvas background color"
              value={rgbToHex(projection.workingComposition.canvas.backgroundColor)}
              onChange={(event) => update({ backgroundColor: hexToRgb(event.currentTarget.value) })}
            />
          </label>
          <label>
            <span>FPS</span>
            <select
              aria-label="Frame rate"
              value={String(projection.workingComposition.frameRate)}
              onChange={(event) => update({ frameRate: Number(event.currentTarget.value) as ProjectFrameRate })}
            >
              <option value="24">24</option>
              <option value="25">25</option>
              <option value="30">30</option>
            </select>
          </label>
        </div>
      )}
      {props.children}
      {error !== null ? <p className="action-error" role="alert">{error}</p> : null}
    </section>
  );
}
