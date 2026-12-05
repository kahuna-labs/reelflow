import { IconButton } from "../../shared/icon-button";
import { productionDownloadFilename } from "../../../../../shared/download-filename";
import { Clapperboard, X } from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import type { IProductionPreflightSaveMutation } from "../../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type { ProductionSubmissionPreflightSnapshot } from "../../../contracts/production";
import type { ProductionJobTransportProjection } from "../../../contracts/transport/production";
import type {
  ProjectRevisionIdentityTransportResponse,
} from "../../../contracts/transport/projects";
import type {
  EditorWorkingProjectCompositionProjection,
} from "../../../state/browserState";
import type {
  ProjectCompositionConsistencyAggregate,
  ProductionSettings,
} from "../../../types/domain";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import { ProductionPanel } from "./production-panel";

export type EditorProductionSettingsDialogProps = {
  projectId: string;
  projectName: string;
  savedRevisionId: string;
  onDismiss(): void;
  compositionState: EditorCompositionState;
  productionPreflightSaveMutation: IProductionPreflightSaveMutation;
  productionPanel: ProductionPanel;
  onSubmitProduction(
    projectId: string,
    revisionId: string,
    settings: ProductionSettings,
    callerIdempotencyKey?: string,
    preflight?: ProductionSubmissionPreflightSnapshot,
  ): Promise<ProductionJobTransportProjection>;
  callerIdempotencyKey?: string;
};

type FeedbackOperation = "save" | "submission";

const PRODUCTION_RESOLUTION = {
  width: 1280,
  height: 720,
} as const;

function isSupportedFrameRate(
  value: number,
): value is ProductionSettings["frameRate"] {
  return value === 24 || value === 25 || value === 30;
}

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  if (
    !("code" in value) ||
    typeof value.code !== "string" ||
    !("message" in value) ||
    typeof value.message !== "string"
  ) {
    return false;
  }

  if (
    "correlationId" in value &&
    value.correlationId !== undefined &&
    typeof value.correlationId !== "string"
  ) {
    return false;
  }

  if (
    "requestId" in value &&
    value.requestId !== undefined &&
    typeof value.requestId !== "string"
  ) {
    return false;
  }

  if (
    "httpStatus" in value &&
    value.httpStatus !== undefined &&
    typeof value.httpStatus !== "number"
  ) {
    return false;
  }

  return true;
}

function issueFeedback(
  issue: BrowserRuntimeIssue,
  operation: FeedbackOperation,
): string {
  let message: string;

  if (issue.httpStatus === 401 || issue.httpStatus === 403) {
    message =
      operation === "save"
        ? "The project could not be saved. Sign in again or confirm access to this project."
        : "Production could not be started. Sign in again or confirm access to this project.";
  } else if (operation === "save" && issue.httpStatus === 409 && issue.code === "revision_conflict") {
    message =
      "The saved project changed elsewhere. Your edits are preserved; reopen the project before trying again.";
  } else if (operation === "save" && issue.httpStatus === 422) {
    message =
      "The composition could not be saved. Your edits are preserved; review the composition and try again.";
  } else if (operation === "submission" && issue.httpStatus === 422) {
    message = "The production settings were rejected. Review them and try again.";
  } else if (operation === "submission" && issue.httpStatus === 409) {
    message =
      "The production request conflicts with an existing request. Review the request and try again.";
  } else if (operation === "submission" && issue.httpStatus === 429) {
    message =
      "The account production-job limit has been reached. Try again after a job finishes.";
  } else {
    message =
      operation === "save"
        ? "The project could not be saved. Your edits are preserved; try again."
        : "Production could not be started. Your settings are preserved; try again.";
  }

  const reference = issue.correlationId ?? issue.requestId;
  return reference === undefined ? message : `${message} Reference: ${reference}`;
}

export function EditorProductionSettingsDialog(
  props: EditorProductionSettingsDialogProps,
): React.ReactElement | null {
  const panelSnapshot = props.productionPanel.useSnapshot();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const submissionInFlight = useRef(false);
  const isOpen =
    panelSnapshot.produceDialogOpen &&
    panelSnapshot.projection.projectId === props.projectId;
  const projectName = props.projectName;

  const [pendingOperation, setPendingOperation] = useState<
    "idle" | "saving" | "submitting"
  >("idle");
  const [preflightFeedback, setPreflightFeedback] = useState<string | null>(
    null,
  );
  const [submissionFeedback, setSubmissionFeedback] = useState<string | null>(
    null,
  );

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    formState: { errors },
  } = useForm<ProductionSettings>({
    defaultValues: {
      outputFilename: "",
      resolution: PRODUCTION_RESOLUTION,
      frameRate: 30,
      quality: "balanced",
    },
  });

  const initializeForm = useCallback(
    (confirmedProjectName: string): void => {
      reset({
        outputFilename: productionDownloadFilename(confirmedProjectName),
        resolution: PRODUCTION_RESOLUTION,
        frameRate: 30,
        quality: "balanced",
      });
    },
    [reset],
  );

  const initializeFormDefaults = initializeForm;

  useEffect(() => {
    if (isOpen) {
      if (projectName.length === 0) {
        throw new TypeError(
          "An open production-settings dialog requires a confirmed project name.",
        );
      }

      // 
      initializeFormDefaults(projectName);
    } else {
      initializeFormDefaults(projectName);
    }

    setPreflightFeedback(null);
    setSubmissionFeedback(null);
  }, [
    initializeFormDefaults,
    isOpen,
    projectName,
    props.projectId,
  ]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }

    if (isOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isOpen && dialog.open) {
      dialog.close();
    }
  }, [isOpen]);

  const getCurrentProjection =
    useCallback((): EditorWorkingProjectCompositionProjection | null => {
      if (
        props.compositionState.getActiveProjectId() !== props.projectId
      ) {
        return null;
      }

      const current = props.compositionState.getProjectProjection(
        props.projectId,
      );

      if (
        current === null ||
        current.projectId !== props.projectId
      ) {
        return null;
      }

      return current;
    }, [props.compositionState, props.projectId]);

  const reconcileSubmissionFailure = useCallback(
    (issue: BrowserRuntimeIssue): void => {
      // 
      setSubmissionFeedback(issueFeedback(issue, "submission"));
    },
    [],
  );

  useEffect(() => {
    const operation = panelSnapshot.submissionOperation;

    if (operation.state === "pending" && operation.projectId === props.projectId) {
      setSubmissionFeedback(null);
      return;
    }

    if (operation.state === "failed" && operation.projectId === props.projectId) {
      reconcileSubmissionFailure(operation.issue);
    }
  }, [
    panelSnapshot.submissionOperation,
    props.projectId,
    reconcileSubmissionFailure,
  ]);

  const submitAgainstRevision = useCallback(
    async (
      revisionId: string,
      settings: ProductionSettings,
      submittedComposition?: ProjectCompositionConsistencyAggregate,
    ): Promise<void> => {
      const current = getCurrentProjection();

      if (
        current === null ||
        current.savedRevisionId !== revisionId
      ) {
        setPreflightFeedback(
          "The active project or saved revision changed. Production was not started.",
        );
        return;
      }

      setPendingOperation("submitting");
      setPreflightFeedback(null);
      setSubmissionFeedback(null);

      const preflight =
        submittedComposition === undefined
          ? undefined
          : { submittedComposition };
      try {
        await props.onSubmitProduction(
          props.projectId,
          revisionId,
          settings,
          props.callerIdempotencyKey,
          preflight,
        );
      } catch (error: unknown) {
        if (!isBrowserRuntimeIssue(error)) {
          throw error;
        }

        reconcileSubmissionFailure(error);
      }
    },
    [
      getCurrentProjection,
      props.callerIdempotencyKey,
      props.onSubmitProduction,
      props.projectId,
      reconcileSubmissionFailure,
    ],
  );

  const continueProductionPreflight = useCallback(
    async (
      savedRevision: ProjectRevisionIdentityTransportResponse,
      settings: ProductionSettings,
      submittedComposition: ProjectCompositionConsistencyAggregate,
    ): Promise<void> => {
      const current = getCurrentProjection();

      if (
        savedRevision.project_id !== props.projectId ||
        current === null ||
        current.savedRevisionId !== savedRevision.revision_id
      ) {
        setPreflightFeedback(
          "The saved revision no longer matches the active project. Production was not started.",
        );
        return;
      }

      try {
        await submitAgainstRevision(
          savedRevision.revision_id,
          settings,
          submittedComposition,
        );
      } catch {
        setSubmissionFeedback(
          "Production could not be started. Your settings are preserved; try again.",
        );
      }
    },
    [getCurrentProjection, props.projectId, submitAgainstRevision],
  );

  const retainPreflightDraft = useCallback(
    (issue: BrowserRuntimeIssue): void => {
      // 
      setPreflightFeedback(issueFeedback(issue, "save"));
    },
    [],
  );

  const handleSettingsSubmit = useCallback(
    async (formValues: ProductionSettings): Promise<void> => {
      if (submissionInFlight.current) {
        return;
      }

      const outputFilename = formValues.outputFilename.trim();
      if (outputFilename.length === 0) {
        setError("outputFilename", {
          type: "validate",
          message: "Enter an output filename.",
        });
        return;
      }

      if (!isSupportedFrameRate(formValues.frameRate)) {
        setError("frameRate", {
          type: "validate",
          message: "Choose 24, 25, or 30 fps.",
        });
        return;
      }

      if (
        formValues.quality !== "draft" &&
        formValues.quality !== "balanced" &&
        formValues.quality !== "high_quality"
      ) {
        setError("quality", {
          type: "validate",
          message: "Choose a supported quality.",
        });
        return;
      }

      const normalizedFilename = productionDownloadFilename(outputFilename);

      setValue("outputFilename", normalizedFilename, {
        shouldDirty: true,
        shouldValidate: true,
      });

      const settings: ProductionSettings = {
        outputFilename: normalizedFilename,
        resolution: PRODUCTION_RESOLUTION,
        frameRate: formValues.frameRate,
        quality: formValues.quality,
      };

      const current = getCurrentProjection();
      if (current === null || current.savedRevisionId !== props.savedRevisionId) {
        setPreflightFeedback(
          "Open the confirmed project with its current saved revision before starting production.",
        );
        return;
      }

      submissionInFlight.current = true;
      setPendingOperation("saving");
      setPreflightFeedback(null);
      setSubmissionFeedback(null);

      try {
        if (!props.compositionState.getDirtyState(props.projectId)) {
          await submitAgainstRevision(current.savedRevisionId, settings);
          return;
        }

        const existingSave =
          props.compositionState.getSaveOperationState(props.projectId);
        if (existingSave?.state === "pending") {
          setPreflightFeedback(
            "A project save is already in progress. Wait for it to finish before starting production.",
          );
          return;
        }

        const pendingSave = props.compositionState.beginSave(
          globalThis.crypto.randomUUID(),
        );

        if (pendingSave === null) {
          setPreflightFeedback(
            "The project could not begin a production save. Your settings are preserved; try again.",
          );
          return;
        }

        const submittedComposition: ProjectCompositionConsistencyAggregate =
          structuredClone(pendingSave.submittedComposition);

        try {
          await props.productionPreflightSaveMutation.mutate({
            projectId: props.projectId,
            expectedRevisionId: pendingSave.expectedRevisionId,
            composition: submittedComposition,
            activeProjectId: props.projectId,
            settings,
            dialog: {
              continueProductionPreflight,
              retainPreflightDraft,
            },
          });
        } catch (error: unknown) {
          if (!isBrowserRuntimeIssue(error)) {
            throw error;
          }

          return;
        }
      } finally {
        submissionInFlight.current = false;
        setPendingOperation("idle");
      }
    },
    [
      getCurrentProjection,
      continueProductionPreflight,
      props.compositionState,
      props.projectId,
      props.callerIdempotencyKey,
      props.savedRevisionId,
      props.productionPreflightSaveMutation,
      retainPreflightDraft,
      setError,
      setValue,
      submitAgainstRevision,
    ],
  );

  const panelSubmissionPending =
    panelSnapshot.submissionOperation.state === "pending" &&
    panelSnapshot.submissionOperation.projectId === props.projectId;
  const isBusy = pendingOperation !== "idle" || panelSubmissionPending;

  if (!isOpen) {
    return null;
  }

  if (projectName.length === 0) {
    throw new TypeError(
      "An open production-settings dialog requires a confirmed project name.",
    );
  }

  return (
    <dialog
      ref={dialogRef}
      className="production-dialog"
      aria-labelledby="production-settings-heading"
      onCancel={(event) => {
        event.preventDefault();
        if (!isBusy) {
          props.onDismiss();
        }
      }}
    >
      <header>
        <h2 id="production-settings-heading">Produce video</h2>
        <IconButton icon={X}
          type="button"
          className="production-dialog-close"
          aria-label="Close production settings"
          disabled={isBusy}
          onClick={props.onDismiss}
        >
          Close
        </IconButton>
      </header>

      <form onSubmit={handleSubmit(handleSettingsSubmit)}>
        <label htmlFor="production-output-filename">Output filename</label>
        <input
          id="production-output-filename"
          type="text"
          autoComplete="off"
          aria-invalid={errors.outputFilename !== undefined}
          aria-describedby={
            errors.outputFilename === undefined
              ? undefined
              : "production-output-filename-error"
          }
          {...register("outputFilename", {
            required: "Enter an output filename.",
            validate: (value) =>
              value.trim().length > 0 || "Enter an output filename.",
          })}
        />
        {errors.outputFilename?.message !== undefined ? (
          <p
            id="production-output-filename-error"
            className="action-error"
            role="alert"
          >
            {errors.outputFilename.message}
          </p>
        ) : null}

        <p>
          <span>Resolution</span>{" "}
          <output aria-label="Output resolution">1280 × 720</output>
        </p>

        <label htmlFor="production-frame-rate">Frame rate</label>
        <select
          id="production-frame-rate"
          aria-invalid={errors.frameRate !== undefined}
          aria-describedby={
            errors.frameRate === undefined
              ? undefined
              : "production-frame-rate-error"
          }
          {...register("frameRate", {
            valueAsNumber: true,
            validate: (value) =>
              isSupportedFrameRate(value) || "Choose 24, 25, or 30 fps.",
          })}
        >
          <option value={24}>24 fps</option>
          <option value={25}>25 fps</option>
          <option value={30}>30 fps</option>
        </select>
        {errors.frameRate?.message !== undefined ? (
          <p
            id="production-frame-rate-error"
            className="action-error"
            role="alert"
          >
            {errors.frameRate.message}
          </p>
        ) : null}

        <label htmlFor="production-quality">Quality</label>
        <select
          id="production-quality"
          aria-invalid={errors.quality !== undefined}
          aria-describedby={
            errors.quality === undefined
              ? undefined
              : "production-quality-error"
          }
          {...register("quality", {
            required: "Choose a supported quality.",
            validate: (value) =>
              value === "draft" ||
              value === "balanced" ||
              value === "high_quality" ||
              "Choose a supported quality.",
          })}
        >
          <option value="draft">Draft</option>
          <option value="balanced">Balanced</option>
          <option value="high_quality">High quality</option>
        </select>
        {errors.quality?.message !== undefined ? (
          <p
            id="production-quality-error"
            className="action-error"
            role="alert"
          >
            {errors.quality.message}
          </p>
        ) : null}

        {pendingOperation === "saving" ? (
          <p className="action-pending" role="status">
            Saving the current composition before production…
          </p>
        ) : null}
        {pendingOperation === "submitting" || panelSubmissionPending ? (
          <p className="action-pending" role="status">
            Submitting production…
          </p>
        ) : null}

        {preflightFeedback !== null ? (
          <p className="action-error" role="alert">
            {preflightFeedback}
          </p>
        ) : null}
        {(submissionFeedback ?? panelSnapshot.submissionFeedback) !== null ? (
          <p className="action-error" role="alert">
            {submissionFeedback ?? panelSnapshot.submissionFeedback}
          </p>
        ) : null}

        <footer>
          <IconButton icon={Clapperboard} type="submit" disabled={isBusy}>
            {isBusy ? "Working…" : "Start production"}
          </IconButton>
        </footer>
      </form>
    </dialog>
  );
}

/*  */
/*  */
/*  */
/*  */
