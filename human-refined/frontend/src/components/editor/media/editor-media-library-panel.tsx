import React, { useEffect, useState } from "react";

import { EditorMediaLibrary } from "./editor-media-library";
import type { MediaUploadRuntimeLedger } from "../../../state/browserState";

type EditorMediaLibraryPanelProps = Omit<
  React.ComponentProps<typeof EditorMediaLibrary>,
  "uploadLedger"
>;

export function EditorMediaLibraryPanel(
  props: EditorMediaLibraryPanelProps,
): React.ReactElement {
  /*  */
  const [uploadLedger] = useState<MediaUploadRuntimeLedger>(
    () => new Map(),
  );

  useEffect(
    () => () => {
      uploadLedger.clear();
    },
    [uploadLedger],
  );

  /*
   * The child activates the supplied account-scoped query when isOpen changes,
   * and renders its loading, confirmed, last-known, unavailable, and retry states.
   */
  /*  */
  return <EditorMediaLibrary {...props} uploadLedger={uploadLedger} />;
}

/*  */
/*  */
/*  */
/*  */
/*  */
