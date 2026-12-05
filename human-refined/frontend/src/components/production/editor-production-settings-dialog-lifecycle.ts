import { useLayoutEffect, useRef } from "react";

/**
 * Discards the dialog's local draft when it is dismissed or its host or
 * project changes. The existing dialog remains the owner of the draft state.
 */
export function useEditorProductionSettingsDialogLifecycle(
  open: boolean,
  hostIdentity: unknown,
  projectId: string,
  discardLocalDraft: () => void,
): void {
  const previous = useRef({ open, hostIdentity, projectId });

  useLayoutEffect(() => {
    const prior = previous.current;
    const hostChanged = !Object.is(prior.hostIdentity, hostIdentity);
    const projectChanged = !Object.is(prior.projectId, projectId);
    const dismissed = prior.open && !open;

    if (hostChanged || projectChanged || dismissed) {
      discardLocalDraft();
    }

    previous.current = { open, hostIdentity, projectId };
  }, [open, hostIdentity, projectId, discardLocalDraft]);
}
