import { useCallback, useMemo } from "react";
import { useMutation as useTanStackMutation } from "@tanstack/react-query";

import type {
  IBrowserRuntimeEditor,
  IProductionPreflightSaveMutation,
  ProductionPreflightSaveMutationInput,
} from "../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  ProjectRevisionIdentityTransportResponse,
} from "../../contracts/transport/projects";
import { ProjectSaveInterface } from "../../api/projects/project-save-interface";

function normalizeBrowserRuntimeIssue(value: unknown): BrowserRuntimeIssue {
  if (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string"
  ) {
    const issue: BrowserRuntimeIssue = {
      code: value.code,
      message: value.message,
    };

    if ("correlationId" in value && value.correlationId !== undefined) {
      if (typeof value.correlationId === "string") {
        issue.correlationId = value.correlationId;
      }
    }

    if ("requestId" in value && value.requestId !== undefined) {
      if (typeof value.requestId === "string") {
        issue.requestId = value.requestId;
      }
    }

    if ("httpStatus" in value && value.httpStatus !== undefined) {
      if (typeof value.httpStatus === "number") {
        issue.httpStatus = value.httpStatus;
      }
    }

    return issue;
  }

  if (value instanceof Error) {
    return { code: value.name, message: value.message };
  }

  return {
    code: "production_preflight_save_failed",
    message: "The project could not be saved for production.",
  };
}

function cloneInput(
  input: ProductionPreflightSaveMutationInput,
): ProductionPreflightSaveMutationInput {
  return {
    projectId: input.projectId,
    expectedRevisionId: input.expectedRevisionId,
    composition: structuredClone(input.composition),
    activeProjectId: input.activeProjectId,
    settings: { ...input.settings, resolution: { ...input.settings.resolution } },
    dialog: input.dialog,
  };
}

export class ProductionPreflightSaveMutation {
  constructor(
    private readonly projectSaveInterface: ProjectSaveInterface,
    private readonly browserRuntimeEditor: IBrowserRuntimeEditor,
  ) {}

  execute(
    input: ProductionPreflightSaveMutationInput,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    if (input.activeProjectId !== input.projectId) {
      return Promise.reject({
        code: "preflight_project_mismatch",
        message:
          "The active project changed. Production was not started; your settings are preserved.",
      } satisfies BrowserRuntimeIssue);
    }

    return this.projectSaveInterface.save(
      input.projectId,
      input.expectedRevisionId,
      input.composition,
    );
  }

  async onSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    input: ProductionPreflightSaveMutationInput,
    activeProjectId: string,
  ): Promise<void> {
    if (
      savedRevision.project_id !== input.projectId ||
      input.activeProjectId !== input.projectId ||
      activeProjectId !== input.projectId
    ) {
      throw {
        code: "preflight_revision_mismatch",
        message:
          "The saved revision does not match the active project. Production was not started.",
      } satisfies BrowserRuntimeIssue;
    }

    const reconciled =
      this.browserRuntimeEditor.reconcilePreflightSaveSuccess(
        savedRevision,
        input.composition,
      );

    if (!reconciled) {
      throw {
        code: "preflight_revision_unreconciled",
        message:
          "The saved revision could not be reconciled with the active project. Production was not started.",
      } satisfies BrowserRuntimeIssue;
    }

    await input.dialog.continueProductionPreflight(
      savedRevision,
      input.settings,
      input.composition,
    );
  }

  onError(error: unknown, input: ProductionPreflightSaveMutationInput): void {
    const issue = normalizeBrowserRuntimeIssue(error);
    this.browserRuntimeEditor.reconcilePreflightSaveFailure(
      input.projectId,
      issue,
    );
    input.dialog.retainPreflightDraft(issue);
  }
}

export function useProductionPreflightSaveMutation(
  projectSaveInterface: ProjectSaveInterface,
  browserRuntimeEditor: IBrowserRuntimeEditor,
  activeProjectId: string,
): IProductionPreflightSaveMutation {
  const handler = useMemo(
    () =>
      new ProductionPreflightSaveMutation(
        projectSaveInterface,
        browserRuntimeEditor,
      ),
    [browserRuntimeEditor, projectSaveInterface],
  );

  const mutation = useTanStackMutation<
    ProjectRevisionIdentityTransportResponse,
    unknown,
    ProductionPreflightSaveMutationInput
  >({
    mutationFn: (input) => handler.execute(input),
    onSuccess: (savedRevision, input) =>
      handler.onSuccess(savedRevision, input, activeProjectId),
    onError: (error, input) => handler.onError(error, input),
  });

  const mutate = useCallback(
    (input: ProductionPreflightSaveMutationInput) =>
      mutation.mutateAsync(cloneInput(input)),
    [mutation.mutateAsync],
  );

  return useMemo(() => ({ mutate }), [mutate]);
}
