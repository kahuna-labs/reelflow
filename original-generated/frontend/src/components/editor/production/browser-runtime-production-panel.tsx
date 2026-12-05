import React, { useCallback, useState } from "react";
import type { QueryObserverResult } from "@tanstack/react-query";

import type { IProductionPreflightSaveMutation } from "../../../contracts/editor";
import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  ProductionSubmissionPreflightSnapshot,
} from "../../../contracts/production";
import type {
  ProductionHistoryTransportResponse,
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "../../../contracts/transport/production";
import type {
  EditorViewRuntimeProjection,
  ProductionJobPanelProjection,
  ProductionPanelRuntimeProjection,
} from "../../../state/browserState";
import { ProductionJobState } from "../../../types/domain";
import type { ProductionSettings } from "../../../types/domain";
import { ProductionArtifactDownloadService } from "../../../services/production/production-artifact-download-service";
import { ProductionStatusQuery } from "../../../queries/production/production-status-query";
import { ProductionPanel } from "./production-panel";
import type { ProductionPanelSnapshot } from "./production-panel";
import { ProductionHistoryQuery } from "../../../queries/production/production-history-query";
import { EditorProductionSettingsDialog } from "./editor-production-settings-dialog";
import { EditorCompositionState } from "../../../state/editor/editor-composition-state";

type BrowserRuntimeProductionPanelProps = {
  projectId: string;
  accountId: string;
  editorView: EditorViewRuntimeProjection;
  runtimeProjection: ProductionPanelRuntimeProjection;
  productionPanel: ProductionPanel;
  compositionState: EditorCompositionState;
  productionPreflightSaveMutation: IProductionPreflightSaveMutation;
  callerIdempotencyKey?: string;
  productionHistoryQuery: ProductionHistoryQuery;
  productionStatusQuery: ProductionStatusQuery;
  productionArtifactDownloadService: ProductionArtifactDownloadService;
  onProductionPanelOpenChange(projectId: string, open: boolean): void;
};

type StatusConfirmation = {
  projectId: string;
  state: ProductionJobState;
};

type JobFeedback = {
  projectId: string;
  jobId: string;
  message: string;
};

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

function feedbackForIssue(
  issue: BrowserRuntimeIssue,
  operation: "status" | "download",
): string {
  const message =
    operation === "status"
      ? "Production status could not be refreshed."
      : "The finished video could not be prepared for download.";
  const reference = issue.correlationId ?? issue.requestId;

  return reference === undefined ? message : `${message} Reference: ${reference}`;
}

export function BrowserRuntimeProductionPanel(
  props: BrowserRuntimeProductionPanelProps,
): React.ReactElement {
  const panelSnapshot: ProductionPanelSnapshot =
    props.productionPanel.useSnapshot();
  const projection = panelSnapshot.projection;
  const compositionProjection = props.compositionState.useProjectProjection(
    props.projectId,
  );

  const [historyPending, setHistoryPending] = useState(false);
  const [statusConfirmationByJobId, setStatusConfirmationByJobId] = useState<
    Record<string, StatusConfirmation>
  >({});
  const [statusFeedback, setStatusFeedback] = useState<JobFeedback | null>(null);
  const [downloadPending, setDownloadPending] = useState<JobFeedback | null>(
    null,
  );
  const [downloadFeedback, setDownloadFeedback] = useState<JobFeedback | null>(
    null,
  );

  const isActiveProject = useCallback(
    (projectId: string): boolean =>
      projectId === props.projectId &&
      projectId === props.editorView.projectId &&
      projectId === props.runtimeProjection.projectId &&
      projectId === projection.projectId,
    [
      projection.projectId,
      props.editorView.projectId,
      props.projectId,
      props.runtimeProjection.projectId,
    ],
  );

  const findActiveJob = useCallback(
    (jobId: string): ProductionJobPanelProjection | undefined =>
      projection.jobs.find(
        (job) => job.jobId === jobId && job.projectId === props.projectId,
      ),
    [projection.jobs, props.projectId],
  );

  const reconcileHistoryRefresh = useCallback(
    (
      projectId: string,
      result: QueryObserverResult<
        ProductionHistoryTransportResponse,
        BrowserRuntimeIssue
      >,
    ): void => {
      if (
        !isActiveProject(projectId) ||
        !projection.open ||
        projection.projectId !== projectId
      ) {
        return;
      }

      if (result.isSuccess) {
        props.productionPanel.renderConfirmedHistory(result.data);
        return;
      }

      if (result.isError) {
        props.productionPanel.handleHistoryReadFailure(result.error);
        return;
      }

      throw new TypeError(
        "A settled production-history refresh must have success or error state.",
      );
    },
    [isActiveProject, projection.open, projection.projectId, props.productionPanel],
  );

  const refreshHistory = useCallback(
    async (projectId: string): Promise<void> => {
      if (!isActiveProject(projectId) || !projection.open) {
        return;
      }

      setHistoryPending(true);

      try {
        const result = await props.productionHistoryQuery.refetch();
        reconcileHistoryRefresh(projectId, result);
      } finally {
        setHistoryPending(false);
      }
    },
    [
      isActiveProject,
      projection.open,
      props.productionHistoryQuery,
      reconcileHistoryRefresh,
    ],
  );

  const handleHistoryPanelOpen = useCallback(
    (projectId: string): void => {
      if (!isActiveProject(projectId)) {
        return;
      }

      props.productionPanel.openHistoryPanel(projectId);
      props.onProductionPanelOpenChange(projectId, true);
      void refreshHistory(projectId);
      // 
    },
    [
      isActiveProject,
      props.onProductionPanelOpenChange,
      props.productionPanel,
      refreshHistory,
    ],
  );

  const openProductionPanel = useCallback((): void => {
    handleHistoryPanelOpen(props.projectId);
  }, [handleHistoryPanelOpen, props.projectId]);

  const closeProductionPanel = useCallback((): void => {
    if (!isActiveProject(props.projectId)) {
      return;
    }

    props.productionPanel.closeHistoryPanel();
    props.onProductionPanelOpenChange(props.projectId, false);
    // 
  }, [
    isActiveProject,
    props.onProductionPanelOpenChange,
    props.productionPanel,
    props.projectId,
  ]);

  const readConfirmedStatus = useCallback(
    async (jobId: string): Promise<ProductionJobTransportProjection | null> => {
      const job = findActiveJob(jobId);

      if (
        job === undefined ||
        !projection.open ||
        !isActiveProject(props.projectId)
      ) {
        return null;
      }

      if (projection.selectedJobId !== jobId) {
        props.productionPanel.selectJob(jobId);
      } else {
        props.productionStatusQuery.subscribe(props.accountId, jobId);
      }

      const result = await props.productionStatusQuery.refetch(
        props.accountId,
        jobId,
      );

      if (result.isError) {
        setStatusConfirmationByJobId((current) => {
          const next = { ...current };
          delete next[jobId];
          return next;
        });
        setStatusFeedback({
          projectId: props.projectId,
          jobId,
          message: feedbackForIssue(result.error, "status"),
        });
        props.productionPanel.handleStatusReadFailure(jobId, result.error);
        return null;
      }

      if (!result.isSuccess) {
        throw new TypeError(
          "A settled production-status refresh must have success or error state.",
        );
      }

      const confirmedJob: ProductionJobTransportProjection = result.data;

      if (
        confirmedJob.job_id !== jobId ||
        confirmedJob.project_id !== props.projectId
      ) {
        setStatusConfirmationByJobId((current) => {
          const next = { ...current };
          delete next[jobId];
          return next;
        });
        setStatusFeedback({
          projectId: props.projectId,
          jobId,
          message: "This production status could not be matched to the active project.",
        });
        props.productionPanel.handleStatusReadFailure(jobId, {
          code: "production_status_project_mismatch",
          message: "The production status did not match the active project.",
        });
        return null;
      }

      props.productionPanel.reconcileConfirmedStatus(jobId, confirmedJob);
      setStatusConfirmationByJobId((current) => ({
        ...current,
        [jobId]: {
          projectId: props.projectId,
          state: confirmedJob.state,
        },
      }));
      setStatusFeedback(null);
      return confirmedJob;
      // 
    },
    [
      findActiveJob,
      isActiveProject,
      projection.open,
      projection.selectedJobId,
      props.accountId,
      props.productionPanel,
      props.productionStatusQuery,
      props.projectId,
    ],
  );

  const refreshStatus = useCallback(
    async (jobId: string): Promise<void> => {
      await readConfirmedStatus(jobId);
    },
    [readConfirmedStatus],
  );

  const cancelButtonOnClick = useCallback(
    async (jobId: string): Promise<void> => {
      const job = findActiveJob(jobId);

      if (
        job === undefined ||
        !projection.open ||
        !isActiveProject(props.projectId) ||
        projection.cancellationByJobId[jobId] !== undefined
      ) {
        return;
      }

      const confirmedJob = await readConfirmedStatus(jobId);

      if (
        confirmedJob === null ||
        (confirmedJob.state !== ProductionJobState.Queued &&
          confirmedJob.state !== ProductionJobState.Processing)
      ) {
        return;
      }

      await props.productionPanel.requestCancellation(jobId);
      // 
    },
    [
      findActiveJob,
      isActiveProject,
      projection.cancellationByJobId,
      projection.open,
      props.productionPanel,
      props.projectId,
      readConfirmedStatus,
    ],
  );

  const handleDownloadClick = useCallback(
    async (jobId: string): Promise<void> => {
      const job = findActiveJob(jobId);

      if (
        job === undefined ||
        !projection.open ||
        !isActiveProject(props.projectId)
      ) {
        return;
      }

      const confirmedJob = await readConfirmedStatus(jobId);

      if (
        confirmedJob === null ||
        confirmedJob.state !== ProductionJobState.Succeeded
      ) {
        setDownloadFeedback({
          projectId: props.projectId,
          jobId,
          message:
            "Download is available only after the active project’s production is confirmed as finished.",
        });
        return;
      }

      setDownloadPending({
        projectId: props.projectId,
        jobId,
        message: "Preparing the finished video…",
      });
      setDownloadFeedback(null);

      try {
        await props.productionArtifactDownloadService.download(jobId, {
          accountId: props.accountId,
          projectId: props.projectId,
          historyJob: job,
        });
        setDownloadFeedback({
          projectId: props.projectId,
          jobId,
          message:
            "The browser was offered the finished video. Your browser has not confirmed that it was saved.",
        });
      } catch (error: unknown) {
        if (!isBrowserRuntimeIssue(error)) {
          throw error;
        }

        setDownloadFeedback({
          projectId: props.projectId,
          jobId,
          message: feedbackForIssue(error, "download"),
        });
      } finally {
        setDownloadPending(null);
      }
      // 
    },
    [
      findActiveJob,
      isActiveProject,
      projection.open,
      props.productionArtifactDownloadService,
      props.projectId,
      readConfirmedStatus,
    ],
  );

  const handleHistoryRefresh = useCallback((): void => {
    void refreshHistory(props.projectId);
    // 
  }, [props.projectId, refreshHistory]);

  const renderCancellationPending = useCallback(
    (jobId: string): React.ReactElement | null => {
      const tracker = projection.cancellationByJobId[jobId];

      if (tracker === undefined) {
        return null;
      }

      return (
        <p className="action-pending" role="status">
          {tracker.state === "pending"
            ? "Cancellation requested; the confirmed production status is unchanged."
            : "Cancellation is awaiting a fresh status confirmation."}
        </p>
      );
      // 
    },
    [projection.cancellationByJobId],
  );

  const showPanel =
    props.editorView.productionPanelOpen &&
    projection.open &&
    isActiveProject(props.projectId);
  const productionContextReady =
    isActiveProject(props.projectId) &&
    panelSnapshot.projectName !== null &&
    compositionProjection?.projectId === props.projectId;
  const showProductionSettingsDialog =
    panelSnapshot.produceDialogOpen &&
    projection.projectId === props.projectId &&
    productionContextReady;

  const handleProduceClick = useCallback((): void => {
    if (!productionContextReady) {
      return;
    }

    props.productionPanel.openProduceDialog(props.projectId);
  }, [productionContextReady, props.productionPanel, props.projectId]);

  const submitProduction = useCallback(
    (
      projectId: string,
      revisionId: string,
      settings: ProductionSettings,
      callerIdempotencyKey?: string,
      preflight?: ProductionSubmissionPreflightSnapshot,
    ): Promise<ProductionJobTransportProjection> => {
      if (!isActiveProject(projectId)) {
        throw new TypeError(
          "A production request must match the active editor project.",
        );
      }

      const request: ProductionJobSubmissionTransportRequest = {
        project_id: projectId,
        revision_id: revisionId,
        settings,
      };

      return props.productionPanel.submitProductionConfirmed(
        request,
        callerIdempotencyKey,
        preflight,
      );
    },
    [isActiveProject, props.productionPanel],
  );

  const isHistoryLastKnown = projection.historyState === "last_known";

  return (
    <section
      className="editor-production-panel"
      aria-label="Production"
      data-project-id={props.projectId}
    >
      <button
        type="button"
        disabled={!productionContextReady}
        onClick={handleProduceClick}
      >
        Produce
      </button>
      <button
        type="button"
        className="panel-toggle"
        aria-expanded={showPanel}
        aria-controls="editor-production-history"
        onClick={showPanel ? closeProductionPanel : openProductionPanel}
      >
        {showPanel ? "Close production panel" : "Production history"}
      </button>

      {showPanel ? (
        <aside
          id="editor-production-history"
          className="editor-production-panel"
          aria-label="Production history and controls"
        >
          <header>
            <h2>Production</h2>
            <button
              type="button"
              disabled={historyPending}
              onClick={handleHistoryRefresh}
            >
              {historyPending ? "Refreshing…" : "Refresh history"}
            </button>
          </header>

          {panelSnapshot.historyFeedback !== null ? (
            <p className="action-error" role="alert">
              {panelSnapshot.historyFeedback}
            </p>
          ) : null}

          {projection.historyState === "loading" ? (
            <p className="action-pending" role="status">
              Loading production history…
            </p>
          ) : null}

          {projection.historyState === "refreshing" ? (
            <p className="action-pending" role="status">
              Refreshing production history…
            </p>
          ) : null}

          {projection.historyState === "unavailable" ? (
            <p role="status">Production history is unavailable.</p>
          ) : null}

          {isHistoryLastKnown ? (
            <p className="last-known-status" role="status">
              Showing last-known production history.
            </p>
          ) : null}

          {projection.historyState === "confirmed" &&
          projection.jobs.length === 0 ? (
            <p role="status">No production jobs yet.</p>
          ) : null}

          <ol aria-label="Production jobs">
            {projection.jobs.map((job: ProductionJobPanelProjection) => {
              const statusConfirmation =
                statusConfirmationByJobId[job.jobId];
              const hasCurrentStatus =
                statusConfirmation?.projectId === props.projectId &&
                job.confirmation === "current" &&
                statusConfirmation.state === job.state;
              const cancellationPending =
                projection.cancellationByJobId[job.jobId] !== undefined;
              const cancelEligible =
                hasCurrentStatus &&
                (job.state === ProductionJobState.Queued ||
                  job.state === ProductionJobState.Processing) &&
                !cancellationPending;
              const downloadEligible =
                hasCurrentStatus && job.state === ProductionJobState.Succeeded;
              const currentStatusFeedback =
                statusFeedback?.projectId === props.projectId &&
                statusFeedback.jobId === job.jobId
                  ? statusFeedback.message
                  : null;
              const currentDownloadFeedback =
                downloadFeedback?.projectId === props.projectId &&
                downloadFeedback.jobId === job.jobId
                  ? downloadFeedback.message
                  : null;
              const isDownloadPending =
                downloadPending?.projectId === props.projectId &&
                downloadPending.jobId === job.jobId;

              return (
                <li key={job.jobId} className="production-job">
                  <article
                    aria-label={`Production ${job.outputFilename}`}
                    data-production-state={job.state}
                  >
                    <h3>{job.outputFilename}</h3>
                    <p>
                      Submitted{" "}
                      <time dateTime={job.submittedAtUtc}>
                        {job.submittedAtUtc}
                      </time>
                    </p>
                    <p>
                      {job.settings.resolution.width}×
                      {job.settings.resolution.height} ·{" "}
                      {job.settings.frameRate} fps · {job.settings.quality}
                    </p>
                    <p>
                      Status: {job.state}
                      {job.confirmation === "last_known"
                        ? " (last known)"
                        : ""}
                    </p>

                    {job.progress === null ? (
                      <p>Progress is unavailable.</p>
                    ) : (
                      <progress
                        value={job.progress}
                        max={100}
                        aria-label={`Production progress for ${job.outputFilename}`}
                      />
                    )}

                    {job.diagnostic !== undefined ? (
                      <section aria-label="Production failure details">
                        <p>{job.diagnostic.description}</p>
                        <p>
                          Attempt {job.diagnostic.attempt} ·{" "}
                          <time dateTime={job.diagnostic.occurredAtUtc}>
                            {job.diagnostic.occurredAtUtc}
                          </time>
                        </p>
                      </section>
                    ) : null}

                    <button
                      type="button"
                      aria-pressed={projection.selectedJobId === job.jobId}
                      onClick={() => props.productionPanel.selectJob(job.jobId)}
                    >
                      {projection.selectedJobId === job.jobId
                        ? "Selected production"
                        : "Select production"}
                    </button>

                    <button
                      type="button"
                      disabled={!projection.open}
                      onClick={() => void refreshStatus(job.jobId)}
                    >
                      Refresh status
                    </button>

                    {currentStatusFeedback !== null ? (
                      <p className="action-error" role="alert">
                        {currentStatusFeedback}
                      </p>
                    ) : null}

                    {renderCancellationPending(job.jobId)}

                    <button
                      type="button"
                      disabled={!cancelEligible}
                      aria-describedby={`cancel-feedback-${job.jobId}`}
                      onClick={() => void cancelButtonOnClick(job.jobId)}
                    >
                      {cancellationPending
                        ? "Cancellation pending…"
                        : "Cancel production"}
                    </button>
                    <span
                      id={`cancel-feedback-${job.jobId}`}
                      className="action-disabled-reason"
                    >
                      {cancelEligible
                        ? ""
                        : "Refresh status to confirm that this job can be canceled."}
                    </span>

                    <button
                      type="button"
                      disabled={!downloadEligible || isDownloadPending}
                      onClick={() => void handleDownloadClick(job.jobId)}
                    >
                      {isDownloadPending ? "Preparing download…" : "Download"}
                    </button>

                    {currentDownloadFeedback !== null ? (
                      <p
                        className={
                          isDownloadPending ? "action-pending" : "action-error"
                        }
                        role={isDownloadPending ? "status" : "alert"}
                      >
                        {currentDownloadFeedback}
                      </p>
                    ) : null}
                  </article>
                </li>
              );
            })}
          </ol>

        </aside>
      ) : null}
      {showProductionSettingsDialog ? (
        <EditorProductionSettingsDialog
          projectId={props.projectId}
          projectName={panelSnapshot.projectName ?? ""}
          savedRevisionId={compositionProjection?.savedRevisionId ?? ""}
          onDismiss={() => props.productionPanel.dismissProduceDialog()}
          compositionState={props.compositionState}
          productionPreflightSaveMutation={
            props.productionPreflightSaveMutation
          }
          productionPanel={props.productionPanel}
          onSubmitProduction={submitProduction}
          callerIdempotencyKey={props.callerIdempotencyKey}
        />
      ) : null}
    </section>
  );
}

/*  */
