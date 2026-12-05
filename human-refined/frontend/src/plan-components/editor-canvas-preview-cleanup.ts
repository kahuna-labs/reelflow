import type { ICompositionPreviewController } from "../contracts/editor";

export function cleanupPreviewLifecycle(
  projectId: string,
  compositionPreviewController: Pick<ICompositionPreviewController, "cleanup">,
): void {
  compositionPreviewController.cleanup(projectId);
}
