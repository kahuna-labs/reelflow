import React, { useState } from "react";
import type { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { setVisualFade, type FadeClip, type FadeEdge } from "../visual-fade";

export function EditorFadeInspector(props: {
  projectId: string;
  clip: FadeClip;
  locked: boolean;
  controller: CompositionAuthoringController;
}): React.ReactElement {
  const [issue, setIssue] = useState<string | null>(null);
  const toggle = (edge: FadeEdge, enabled: boolean): void => {
    const frames = enabled ? Math.max(1, Math.round(props.clip.interval.durationFrames * 0.1)) : 0;
    const result = setVisualFade(props.controller, props.projectId, props.clip, edge, frames);
    setIssue(result.accepted ? null : result.issue?.message ?? "Could not change the fade.");
  };
  return <section className="editor-fade-inspector" aria-label="Fades">
    <h2>Fades</h2>
    <div className="editor-fade-options">
      <label><input type="checkbox" checked={props.clip.visual.fadeInFrames > 0} disabled={props.locked}
        onChange={(event) => toggle("fadeInFrames", event.currentTarget.checked)} /> Fade in</label>
      <label><input type="checkbox" checked={props.clip.visual.fadeOutFrames > 0} disabled={props.locked}
        onChange={(event) => toggle("fadeOutFrames", event.currentTarget.checked)} /> Fade out</label>
    </div>
    {issue !== null ? <p className="action-error" role="alert">{issue}</p> : null}
  </section>;
}
