import { IconButton } from "../../shared/icon-button";
import { AudioLines } from "lucide-react";
import { useState } from "react";

import { AudioMixController } from "../../../controllers/editor/audio-mix-controller";
import { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import { TimelineTrackKind, type ProjectCompositionConsistencyAggregate } from "../../../types/domain";

interface EditorDetachAudioInspectorProps {
  projectId: string;
  clipId: string;
  composition: ProjectCompositionConsistencyAggregate;
  audioMixController: AudioMixController;
  compositionAuthoringController: CompositionAuthoringController;
}

export function EditorDetachAudioInspectorComponent(
  props: EditorDetachAudioInspectorProps,
): JSX.Element {
  const [trackId, setTrackId] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const audioTracks = props.composition.tracks.filter(
    (track) => track.kind === "audio" && !track.locked,
  );

  const createAudioTrack = (): void => {
    const result = props.compositionAuthoringController.addTrack({
      projectId: props.projectId,
      type: TimelineTrackKind.Audio,
    });
    const createdTrack = result.composition?.tracks.find(
      (track) => track.kind === "audio" &&
        !props.composition.tracks.some((existing) => existing.trackId === track.trackId),
    );
    if (!result.accepted || createdTrack?.kind !== "audio") {
      setIssue(result.issue?.message ?? "A new audio track could not be created.");
      return;
    }
    setIssue(null);
    setTrackId(createdTrack.trackId);
  };

  const detach = (): void => {
    const result = props.audioMixController.detachAudio(
      props.projectId,
      props.clipId,
      trackId,
    );
    if (result.accepted) {
      setIssue(null);
      return;
    }
    setIssue(result.issue?.message ?? "The embedded audio could not be detached.");
  };

  return (
    <section className="editor-detach-audio-inspector" aria-label="Embedded video audio">
      <h3>Embedded video audio</h3>
      <label>
        Detach to audio track
        <select value={trackId} onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === "__create_audio_track__") {
            createAudioTrack();
          } else {
            setTrackId(value);
            setIssue(null);
          }
        }}>
          <option value="">Choose an unlocked audio track</option>
          {audioTracks.map((track) => (
            <option key={track.trackId} value={track.trackId}>{track.name}</option>
          ))}
          <option value="__create_audio_track__">Create a new Audio Track</option>
        </select>
      </label>
      <IconButton
        icon={AudioLines}
        type="button"
        disabled={!audioTracks.some((track) => track.trackId === trackId)}
        onClick={detach}
      >
        Detach audio
      </IconButton>
      {audioTracks.length === 0 ? <p>Add an unlocked audio track before detaching audio.</p> : null}
      {issue !== null ? <p className="action-error" role="alert">{issue}</p> : null}
    </section>
  );
}
