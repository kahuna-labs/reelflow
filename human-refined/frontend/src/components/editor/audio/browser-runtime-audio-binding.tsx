import type { ReactElement } from "react";

import {
  AudioEditingSurface,
  type AudioEditingSurfaceProps,
} from "./audio-editing-surface";

/**  Forwards the current selection and shared editor references without subscribing or creating state. */
export function BrowserRuntimeAudioBinding(
  props: AudioEditingSurfaceProps,
): ReactElement {
  // AudioEditingSurface rejects a target whose bound selection differs from this delivered selection.
  return <AudioEditingSurface {...props} />;
}
