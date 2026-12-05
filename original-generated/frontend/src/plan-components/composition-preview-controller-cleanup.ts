import type { ICompositionPreviewController } from "../contracts/editor";

export function cleanupCompositionPreview(
  projectId: string,
  compositionPreviewController: Pick<ICompositionPreviewController, "cleanup">,
): void {
  compositionPreviewController.cleanup(projectId);
}
