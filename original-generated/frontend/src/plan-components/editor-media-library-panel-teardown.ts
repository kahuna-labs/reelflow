import type { MediaUploadRuntimeLedger } from "../state/browserState";

export function teardownEditorMediaLibraryPanel(
  uploadLedger: MediaUploadRuntimeLedger,
): void {
  uploadLedger.clear();
}
