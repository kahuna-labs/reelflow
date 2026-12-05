import { useCallback, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IBrowserRuntimeEditor,
  IProjectSaveMutation,
} from "../../contracts/editor";
import type { ProjectRevisionIdentityTransportResponse } from "../../contracts/transport/projects";
import type { ProjectCompositionConsistencyAggregate } from "../../types/domain";
import { ProjectSaveInterface } from "../../api/projects/project-save-interface";

type ProjectSaveMutationInput = Parameters<
  IProjectSaveMutation["mutate"]
>[0];

type SubmittedProjectSave = {
  operationId: string;
  projectId: string;
  expectedRevisionId: string;
  composition: ProjectCompositionConsistencyAggregate;
};

function cloneSubmission(
  input: ProjectSaveMutationInput,
): ProjectSaveMutationInput {
  return {
    operationId: input.operationId,
    projectId: input.projectId,
    expectedRevisionId: input.expectedRevisionId,
    composition: structuredClone(input.composition),
  };
}

function normalizeBrowserRuntimeIssue(error: unknown): BrowserRuntimeIssue {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    const issue: BrowserRuntimeIssue = {
      code: error.code,
      message: error.message,
    };

    if ("correlationId" in error && error.correlationId !== undefined) {
      if (typeof error.correlationId !== "string") {
        throw new TypeError(
          "A save failure correlationId must be a string when present.",
        );
      }
      issue.correlationId = error.correlationId;
    }

    if ("requestId" in error && error.requestId !== undefined) {
      if (typeof error.requestId !== "string") {
        throw new TypeError(
          "A save failure requestId must be a string when present.",
        );
      }
      issue.requestId = error.requestId;
    }

    if ("httpStatus" in error && error.httpStatus !== undefined) {
      if (typeof error.httpStatus !== "number") {
        throw new TypeError(
          "A save failure httpStatus must be a number when present.",
        );
      }
      issue.httpStatus = error.httpStatus;
    }

    return issue;
  }

  if (error instanceof Error) {
    return { code: error.name, message: error.message };
  }

  throw new TypeError(
    "A failed project-save mutation must provide a browser runtime issue.",
  );
}

export class ProjectSaveMutation {
  constructor(
    private readonly projectSaveInterface: ProjectSaveInterface,
    private readonly browserRuntimeEditor: IBrowserRuntimeEditor,
  ) {}

  execute(
    submitted: SubmittedProjectSave,
  ): Promise<ProjectRevisionIdentityTransportResponse> {
    return this.projectSaveInterface.save(
      submitted.projectId,
      submitted.expectedRevisionId,
      submitted.composition,
    );
  }

  onSuccess(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    submitted: SubmittedProjectSave,
    activeProjectId: string,
  ): void {
    if (savedRevision.project_id !== submitted.projectId) {
      throw new TypeError(
        "The committed save response does not match the submitted project.",
      );
    }

    if (activeProjectId !== submitted.projectId) {
      this.browserRuntimeEditor.settleInactiveSaveOperation(
        submitted.projectId,
        submitted.operationId,
      );
      return;
    }

    // 
    this.browserRuntimeEditor.reconcileSavedRevision(
      savedRevision,
      submitted.projectId,
      submitted.composition,
    );
  }

  onError(
    error: BrowserRuntimeIssue,
    submitted: SubmittedProjectSave,
  ): void {
    // Preserve normalized status and error codes for the editor's reconciliation.
    this.browserRuntimeEditor.reconcileSaveFailure(
      {
        projectId: submitted.projectId,
        operationId: submitted.operationId,
        expectedRevisionId: submitted.expectedRevisionId,
        submittedComposition: submitted.composition,
      },
      error,
    );
  }
}

export function useProjectSaveMutation(
  projectSaveInterface: ProjectSaveInterface,
  browserRuntimeEditor: IBrowserRuntimeEditor,
  activeProjectId: string,
): IProjectSaveMutation {
  const saveMutationHandler = useMemo(
    () =>
      new ProjectSaveMutation(
        projectSaveInterface,
        browserRuntimeEditor,
      ),
    [browserRuntimeEditor, projectSaveInterface],
  );

  const mutation = useMutation<
    ProjectRevisionIdentityTransportResponse,
    unknown,
    ProjectSaveMutationInput
  >({
    mutationFn: (submitted) => saveMutationHandler.execute(submitted),
    onSuccess: (savedRevision, submitted) =>
      saveMutationHandler.onSuccess(
        savedRevision,
        submitted,
        activeProjectId,
      ),
    onError: (error, submitted) =>
      saveMutationHandler.onError(
        normalizeBrowserRuntimeIssue(error),
        submitted,
      ),
  });

  const mutate = useCallback<IProjectSaveMutation["mutate"]>(
    (input) => mutation.mutate(cloneSubmission(input)),
    [mutation.mutate],
  );

  return useMemo(() => ({ mutate }), [mutate]);
}

//  */
