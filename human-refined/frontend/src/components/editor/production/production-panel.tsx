import { useSyncExternalStore } from "react";
import { create } from "zustand";

import type {
  IProductionPanel,
  ProductionSubmissionPreflightSnapshot,
} from "../../../contracts/production";
import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  ProductionCancellationTransportResponse,
  ProductionHistoryTransportResponse,
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "../../../contracts/transport/production";
import type {
  AuthenticatedAccountIdentityProjection,
  ProductionJobCancellationDeferredOutcomeTracker,
  ProductionJobPanelProjection,
  ProductionPanelRuntimeProjection,
  ProductionSubmissionOperationState,
} from "../../../state/browserState";
import {
  AccountIdentityProjectionState,
} from "../../../state/browserState";
import {
  ProductionJobState,
  type ProjectCompositionConsistencyAggregate,
  type ProductionSettings,
} from "../../../types/domain";
import { ProductionCancellationMutation } from "../../../mutations/production/production-cancellation-mutation";
import { ProductionJobSubmissionMutation } from "../../../mutations/production/production-job-submission-mutation";
import { ProductionHistoryQuery } from "../../../queries/production/production-history-query";
import { ProductionStatusQuery } from "../../../queries/production/production-status-query";
import type { EditorWorkingProjectCompositionProjection } from "../../../state/browserState";

export interface ProductionPanelSnapshot {
  projection: ProductionPanelRuntimeProjection;
  produceDialogOpen: boolean;
  projectName: string | null;
  submissionOperation: ProductionSubmissionOperationState;
  submissionFeedback: string | null;
  historyFeedback: string | null;
  statusFeedback: string | null;
  cancellationFeedback: string | null;
}

interface ProductionPanelDependencies {
  historyQuery: ProductionHistoryQuery;
  statusQuery: ProductionStatusQuery;
  submissionMutation: ProductionJobSubmissionMutation;
  cancellationMutation: ProductionCancellationMutation;
}

interface ActiveStatusSubscription {
  accountId: string;
  jobId: string;
}

function emptyProjection(projectId: string | null): ProductionPanelRuntimeProjection {
  return {
    projectId,
    open: false,
    historyState: "unresolved",
    jobs: [],
    cancellationByJobId: {},
  };
}

function initialSnapshot(): ProductionPanelSnapshot {
  return {
    projection: emptyProjection(null),
    produceDialogOpen: false,
    projectName: null,
    submissionOperation: { state: "idle" },
    submissionFeedback: null,
    historyFeedback: null,
    statusFeedback: null,
    cancellationFeedback: null,
  };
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

function requireBrowserRuntimeIssue(error: unknown): BrowserRuntimeIssue {
  if (!isBrowserRuntimeIssue(error)) {
    throw new TypeError(
      "A production request failure must be a normalized BrowserRuntimeIssue.",
    );
  }

  return error;
}

function issueFeedback(
  issue: BrowserRuntimeIssue,
  operation: "history" | "status" | "cancellation" | "submission",
): string {
  if (issue.httpStatus === 401 || issue.httpStatus === 403) {
    return `The production ${operation} request could not be completed. Confirm your sign-in and project access.`;
  }

  if (operation === "submission" && issue.httpStatus === 422) {
    return "The production settings or saved composition were rejected. Review them and try again.";
  }

  if (operation === "submission" && issue.httpStatus === 409) {
    return "The production request conflicts with an existing request. Review the request and try again.";
  }

  if (operation === "submission" && issue.httpStatus === 429) {
    return "The account production-job limit has been reached. Try again after a job finishes.";
  }

  return `The production ${operation} request could not be completed. Try again.`;
}

function requireSubmittedAtUtc(value: string): number {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new TypeError("Production submission timestamps must be valid dates.");
  }

  return timestamp;
}

function orderPanelJobs(
  jobs: ProductionJobPanelProjection[],
): ProductionJobPanelProjection[] {
  return jobs
    .map((job) => ({
      job,
      submittedAt: requireSubmittedAtUtc(job.submittedAtUtc),
    }))
    .sort((left, right) => {
      const timeOrder = right.submittedAt - left.submittedAt;
      if (timeOrder !== 0) {
        return timeOrder;
      }

      if (left.job.jobId < right.job.jobId) {
        return -1;
      }

      if (left.job.jobId > right.job.jobId) {
        return 1;
      }

      return 0;
    })
    .map(({ job }) => job);
}

function sameSettings(left: ProductionSettings, right: ProductionSettings): boolean {
  return (
    left.outputFilename === right.outputFilename &&
    left.resolution.width === right.resolution.width &&
    left.resolution.height === right.resolution.height &&
    left.frameRate === right.frameRate &&
    left.quality === right.quality
  );
}

function sameComposition(
  left: ProjectCompositionConsistencyAggregate,
  right: ProjectCompositionConsistencyAggregate,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function toPanelJob(
  job: ProductionJobTransportProjection,
  confirmation: "current" | "last_known",
): ProductionJobPanelProjection {
  return {
    jobId: job.job_id,
    projectId: job.project_id,
    revisionId: job.revision_id,
    outputFilename: job.output_filename,
    submittedAtUtc: job.submitted_at_utc,
    settings: job.settings,
    state: job.state,
    attempts: job.attempts,
    progress: job.progress,
    ...(job.diagnostic === undefined ? {} : { diagnostic: job.diagnostic }),
    ...(job.artifact_id === undefined ? {} : { artifactId: job.artifact_id }),
    confirmation,
  };
}

export class ProductionPanel implements IProductionPanel {
  private readonly store = create<ProductionPanelSnapshot>(initialSnapshot);
  private dependencies: ProductionPanelDependencies | null = null;
  private identityProjection: AuthenticatedAccountIdentityProjection | null = null;
  private compositionProjection: EditorWorkingProjectCompositionProjection | null =
    null;
  private activeStatusSubscription: ActiveStatusSubscription | null = null;
  private activeHistoryRequestProjectId: string | null = null;
  private initialized = false;

  initialize(
    authSessionState: AuthenticatedAccountIdentityProjection,
    editorCompositionState: EditorWorkingProjectCompositionProjection,
  ): void {
    this.identityProjection = authSessionState;
    this.compositionProjection = editorCompositionState;
    this.initialized = true;
    this.reassessComposition(editorCompositionState.projectId);
  }

  bindDependencies(dependencies: ProductionPanelDependencies): void {
    if (this.dependencies !== null) {
      if (
        this.dependencies.historyQuery === dependencies.historyQuery &&
        this.dependencies.statusQuery === dependencies.statusQuery &&
        this.dependencies.submissionMutation ===
          dependencies.submissionMutation &&
        this.dependencies.cancellationMutation ===
          dependencies.cancellationMutation
      ) {
        return;
      }

      throw new TypeError("Production panel dependencies have already been bound.");
    }

    this.dependencies = dependencies;
  }

  reassessComposition(projectId: string | null): void {
    if (!this.initialized) {
      this.initialized = true;
    }

    const currentProjectId = this.store.getState().projection.projectId;
    if (currentProjectId === projectId) {
      return;
    }

    this.deactivateStatusSubscription();
    this.activeHistoryRequestProjectId = null;
    this.store.setState({
      ...initialSnapshot(),
      projection: emptyProjection(projectId),
    });
    // 
  }

  bindProjectContext(projectId: string, projectName?: string): void {
    const snapshot = this.store.getState();
    if (snapshot.projection.projectId !== projectId) {
      throw new TypeError(
        "Production context must match the active editor project.",
      );
    }

    this.store.setState({
      projectName: projectName ?? snapshot.projectName,
    });
  }

  useSnapshot(): ProductionPanelSnapshot {
    return useSyncExternalStore(
      (onStoreChange) => this.store.subscribe(onStoreChange),
      () => this.store.getState(),
      () => this.store.getState(),
    );
  }

  openProduceDialog(projectId?: string): void {
    const activeProjectId = this.store.getState().projection.projectId;
    if (
      activeProjectId === null ||
      (projectId !== undefined && projectId !== activeProjectId)
    ) {
      throw new TypeError(
        "The production settings dialog requires the active project context.",
      );
    }

    this.store.setState({ produceDialogOpen: true });
    // 
  }

  openSettingsDialog(projectId: string): void {
    this.openProduceDialog(projectId);
  }

  dismissProduceDialog(): void {
    const snapshot = this.store.getState();
    if (snapshot.submissionOperation.state === "pending") {
      return;
    }

    this.store.setState({
      produceDialogOpen: false,
      submissionOperation: { state: "idle" },
      submissionFeedback: null,
    });
  }

  async submitProduction(
    request: ProductionJobSubmissionTransportRequest,
    callerIdempotencyKey?: string,
    preflight?: ProductionSubmissionPreflightSnapshot,
  ): Promise<void> {
    if (this.store.getState().submissionOperation.state === "pending") {
      return;
    }

    try {
      await this.submitProductionConfirmed(
        request,
        callerIdempotencyKey,
        preflight,
      );
    } catch (error: unknown) {
      if (isBrowserRuntimeIssue(error)) {
        return;
      }

      throw error;
    }
  }

  async submitProductionConfirmed(
    request: ProductionJobSubmissionTransportRequest,
    callerIdempotencyKey?: string,
    preflight?: ProductionSubmissionPreflightSnapshot,
  ): Promise<ProductionJobTransportProjection> {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;

    if (projectId === null || request.project_id !== projectId) {
      throw new TypeError(
        "A production request must match the active editor project.",
      );
    }

    const composition = this.compositionProjection;
    if (
      composition === null ||
      composition.projectId !== projectId ||
      request.revision_id.length === 0 ||
      request.revision_id !== composition.savedRevisionId
    ) {
      throw new TypeError(
        "A production request must identify the active project's reconciled saved revision.",
      );
    }

    if (snapshot.submissionOperation.state === "pending") {
      throw new TypeError(
        "A production submission is already pending for the active project.",
      );
    }

    const workingCompositionIsDirty = !sameComposition(
      composition.workingComposition,
      composition.savedComposition,
    );
    if (
      (preflight === undefined && workingCompositionIsDirty) ||
      (preflight !== undefined &&
        !sameComposition(
          preflight.submittedComposition,
          composition.savedComposition,
        ))
    ) {
      throw new TypeError(
        "Production requires the current saved composition or a matching committed preflight snapshot.",
      );
    }

    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      throw new TypeError(
        "A confirmed account identity is required to scope production queries.",
      );
    }

    const dependencies = this.requireDependencies();
    this.store.setState({
      submissionOperation: {
        state: "pending",
        projectId,
        revisionId: request.revision_id,
        settings: request.settings,
        ...(callerIdempotencyKey === undefined
          ? {}
          : { callerIdempotencyKey }),
      },
      submissionFeedback: null,
    });

    try {
      let acceptedJob: ProductionJobTransportProjection;

      try {
        acceptedJob =
          callerIdempotencyKey === undefined
            ? await dependencies.submissionMutation.mutate(request)
            : await dependencies.submissionMutation.mutate(
                request,
                callerIdempotencyKey,
              );
      } catch (error: unknown) {
        const issue = requireBrowserRuntimeIssue(error);
        dependencies.submissionMutation.onError(issue, projectId);
        throw issue;
      }

      await dependencies.submissionMutation.onSuccess(acceptedJob, {
        accountId,
        projectId,
      });
      return acceptedJob;
    } finally {
      const settled = this.store.getState();
      if (settled.submissionOperation.state === "pending") {
        this.store.setState({
          submissionOperation: { state: "idle" },
        });
      }
    }
  }

  reconcileAcceptedJob(acceptedJob: ProductionJobTransportProjection): void {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;

    if (
      projectId === null ||
      acceptedJob.project_id !== projectId ||
      acceptedJob.job_id.length === 0 ||
      acceptedJob.revision_id.length === 0 ||
      acceptedJob.state !== ProductionJobState.Queued
    ) {
      throw new TypeError(
        "A confirmed accepted job must match the active project and contain its stable identity, saved revision, and initial state.",
      );
    }

    const operation = snapshot.submissionOperation;
    if (
      operation.state === "pending" &&
      (operation.projectId !== projectId ||
        operation.revisionId !== acceptedJob.revision_id ||
        !sameSettings(operation.settings, acceptedJob.settings))
    ) {
      throw new TypeError(
        "The accepted job must match the submitted project, revision, and settings.",
      );
    }

    const acceptedProjection = toPanelJob(acceptedJob, "current");
    const jobs = orderPanelJobs([
      ...snapshot.projection.jobs.filter(
        (job) => job.jobId !== acceptedJob.job_id,
      ),
      acceptedProjection,
    ]);

    this.store.setState({
      projection: {
        ...snapshot.projection,
        jobs,
      },
    });

    this.releaseSubmissionGuard(acceptedJob);

    if (this.store.getState().projection.open) {
      void this.refreshHistory();
    }

    // 
  }

  releaseSubmissionGuard(acceptedJob: ProductionJobTransportProjection): void {
    const projectId = this.store.getState().projection.projectId;
    if (
      projectId === null ||
      acceptedJob.project_id !== projectId ||
      acceptedJob.job_id.length === 0 ||
      acceptedJob.revision_id.length === 0 ||
      acceptedJob.state !== ProductionJobState.Queued
    ) {
      throw new TypeError(
        "The submission guard can be released only for a confirmed accepted job in the active project.",
      );
    }

    this.store.setState({
      submissionOperation: { state: "idle" },
      produceDialogOpen: false,
      submissionFeedback: null,
    });
  }

  handleSubmissionError(
    submittedProjectId: string,
    error: BrowserRuntimeIssue,
  ): void {
    const snapshot = this.store.getState();
    const activeSubmissionProjectId =
      snapshot.submissionOperation.state === "pending"
        ? snapshot.submissionOperation.projectId
        : snapshot.projection.projectId;

    if (
      activeSubmissionProjectId === null ||
      activeSubmissionProjectId !== submittedProjectId ||
      activeSubmissionProjectId !== snapshot.projection.projectId
    ) {
      return;
    }

    this.store.setState({
      submissionOperation: {
        state: "failed",
        projectId: activeSubmissionProjectId,
        issue: error,
      },
      submissionFeedback: issueFeedback(error, "submission"),
    });
    // 
  }

  openHistoryPanel(projectId: string): void {
    const snapshot = this.store.getState();
    if (snapshot.projection.projectId !== projectId) {
      throw new TypeError(
        "Production history must be opened for the active editor project.",
      );
    }

    const accountId = this.confirmedAccountId();
    this.activeHistoryRequestProjectId = projectId;
    this.store.setState({
      projection: {
        ...snapshot.projection,
        open: true,
        historyState:
          snapshot.projection.jobs.length === 0 ? "loading" : "refreshing",
      },
      historyFeedback: null,
    });

    if (accountId === null) {
      this.store.setState({
        projection: {
          ...this.store.getState().projection,
          historyState: "unavailable",
        },
        historyFeedback:
          "Sign in to view production history for this project.",
      });
      return;
    }

    const dependencies = this.requireDependencies();
    dependencies.historyQuery.subscribe(projectId);

    if (snapshot.projection.selectedJobId !== undefined) {
      this.observeJobStatus(snapshot.projection.selectedJobId);
    } else if (snapshot.projection.jobs.length > 0) {
      this.selectJob(snapshot.projection.jobs[0].jobId);
    }

    void this.refreshHistory();
  }

  closeHistoryPanel(): void {
    const snapshot = this.store.getState();
    this.deactivateStatusSubscription();
    this.activeHistoryRequestProjectId = null;

    const jobs = snapshot.projection.jobs.map((job) => ({
      ...job,
      confirmation: "last_known" as const,
    }));

    this.store.setState({
      projection: {
        ...snapshot.projection,
        open: false,
        jobs,
      },
    });
  }

  async refreshHistory(): Promise<void> {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;

    if (
      projectId === null ||
      !snapshot.projection.open ||
      this.activeHistoryRequestProjectId !== projectId
    ) {
      throw new TypeError(
        "Production history must be open for the active project before it can be refreshed.",
      );
    }

    const dependencies = this.requireDependencies();
    this.store.setState({
      projection: {
        ...snapshot.projection,
        historyState:
          snapshot.projection.jobs.length === 0 ? "loading" : "refreshing",
      },
      historyFeedback: null,
    });

    const result = await dependencies.historyQuery.refetch();
    const currentProjectId = this.store.getState().projection.projectId;
    if (
      currentProjectId !== projectId ||
      this.activeHistoryRequestProjectId !== projectId
    ) {
      return;
    }

    if (result.status === "success") {
      this.renderConfirmedHistory(result.data);
    } else if (result.status === "error") {
      this.handleHistoryReadFailure(result.error);
    }

    // 
  }

  renderConfirmedHistory(response: ProductionHistoryTransportResponse): void {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;

    if (
      projectId === null ||
      !snapshot.projection.open ||
      this.activeHistoryRequestProjectId !== projectId
    ) {
      return;
    }

    for (const job of response.jobs) {
      if (job.project_id !== projectId) {
        throw new TypeError(
          "Production history contains a job for another project.",
        );
      }
    }

    const jobs = orderPanelJobs(
      response.jobs.map((job) => toPanelJob(job, "last_known")),
    );
    const selectedJobId =
      snapshot.projection.selectedJobId !== undefined &&
      jobs.some((job) => job.jobId === snapshot.projection.selectedJobId)
        ? snapshot.projection.selectedJobId
        : jobs[0]?.jobId;

    this.store.setState({
      projection: {
        ...snapshot.projection,
        historyState: "confirmed",
        jobs,
        ...(selectedJobId === undefined ? {} : { selectedJobId }),
      },
      historyFeedback: null,
    });

    if (
      selectedJobId !== undefined &&
      selectedJobId !== snapshot.projection.selectedJobId
    ) {
      this.observeJobStatus(selectedJobId);
    }
  }

  handleHistoryReadFailure(error: BrowserRuntimeIssue): void {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;
    if (
      projectId === null ||
      !snapshot.projection.open ||
      this.activeHistoryRequestProjectId !== projectId
    ) {
      return;
    }

    const hasKnownHistory = snapshot.projection.jobs.length > 0;
    this.store.setState({
      projection: {
        ...snapshot.projection,
        historyState: hasKnownHistory ? "last_known" : "unavailable",
        jobs: snapshot.projection.jobs.map((job) => ({
          ...job,
          confirmation: "last_known",
        })),
      },
      historyFeedback: issueFeedback(error, "history"),
    });
    // 
  }

  selectJob(jobId: string): void {
    const snapshot = this.store.getState();
    if (!snapshot.projection.jobs.some((job) => job.jobId === jobId)) {
      return;
    }

    if (snapshot.projection.selectedJobId === jobId) {
      return;
    }

    this.deactivateStatusSubscription();
    this.store.setState({
      projection: {
        ...snapshot.projection,
        selectedJobId: jobId,
      },
      statusFeedback: null,
    });

    if (snapshot.projection.open) {
      this.observeJobStatus(jobId);
    }
  }

  reconcileConfirmedStatus(
    jobId: string,
    response: ProductionJobTransportProjection,
  ): void {
    this.applyConfirmedStatus(jobId, response, true);
  }

  reconcileConfirmedCancellationStatus(
    jobId: string,
    response: ProductionJobTransportProjection,
  ): void {
    this.applyConfirmedStatus(jobId, response, false);
  }

  reconcileLiveStatus(jobId: string, response: ProductionJobTransportProjection): void {
    const current = this.store.getState().projection.jobs.find((job) => job.jobId === jobId);
    if (current === undefined ||
      (current.state !== ProductionJobState.Queued && current.state !== ProductionJobState.Processing)) {
      return;
    }
    this.applyConfirmedStatus(jobId, response, false);
  }

  restoreActiveJobs(projectId: string, response: ProductionHistoryTransportResponse): void {
    const snapshot = this.store.getState();
    if (snapshot.projection.projectId !== projectId) return;
    const knownIds = new Set(snapshot.projection.jobs.map((job) => job.jobId));
    const activeJobs = response.jobs
      .filter((job) => job.project_id === projectId && !knownIds.has(job.job_id))
      .map((job) => toPanelJob(job, "current"));
    if (activeJobs.length === 0) return;
    this.store.setState({ projection: {
      ...snapshot.projection,
      jobs: orderPanelJobs([...snapshot.projection.jobs, ...activeJobs]),
    } });
  }

  private applyConfirmedStatus(
    jobId: string,
    response: ProductionJobTransportProjection,
    requireOpenPanel: boolean,
  ): void {
    if (response.job_id !== jobId) {
      throw new TypeError(
        "A production-status response must match the requested job.",
      );
    }

    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;
    if (
      projectId === null ||
      response.project_id !== projectId ||
      (requireOpenPanel && !snapshot.projection.open)
    ) {
      return;
    }

    const existingJob = snapshot.projection.jobs.find(
      (job) => job.jobId === jobId,
    );
    if (existingJob === undefined) {
      return;
    }

    const confirmedJob = toPanelJob(response, "current");
    const jobs = orderPanelJobs(
      snapshot.projection.jobs.map((job) =>
        job.jobId === jobId ? confirmedJob : job,
      ),
    );
    const tracker = snapshot.projection.cancellationByJobId[jobId];
    const cancellationByJobId = { ...snapshot.projection.cancellationByJobId };

    if (tracker?.state === "awaiting_status_refresh") {
      delete cancellationByJobId[jobId];
    }

    this.store.setState({
      projection: {
        ...snapshot.projection,
        jobs,
        cancellationByJobId,
      },
      statusFeedback: null,
      cancellationFeedback:
        tracker?.state === "awaiting_status_refresh"
          ? null
          : snapshot.cancellationFeedback,
    });
    // 
  }

  handleStatusReadFailure(jobId: string, issue: BrowserRuntimeIssue): void {
    const snapshot = this.store.getState();
    const projectId = snapshot.projection.projectId;
    if (projectId === null || !snapshot.projection.open) {
      return;
    }

    const hasJob = snapshot.projection.jobs.some((job) => job.jobId === jobId);
    if (!hasJob) {
      return;
    }

    this.store.setState({
      projection: {
        ...snapshot.projection,
        jobs: snapshot.projection.jobs.map((job) =>
          job.jobId === jobId
            ? { ...job, confirmation: "last_known" }
            : job,
        ),
      },
      statusFeedback: issueFeedback(issue, "status"),
    });
    // 
  }

  canCancel(jobId: string): boolean {
    const snapshot = this.store.getState();
    const job = snapshot.projection.jobs.find(
      (candidate) => candidate.jobId === jobId,
    );

    return (
      job !== undefined &&
      job.confirmation === "current" &&
      (job.state === ProductionJobState.Queued ||
        job.state === ProductionJobState.Processing) &&
      snapshot.projection.cancellationByJobId[jobId] === undefined
    );
  }

  canDownload(jobId: string): boolean {
    const snapshot = this.store.getState();
    const job = snapshot.projection.jobs.find(
      (candidate) => candidate.jobId === jobId,
    );

    return (
      job !== undefined &&
      job.state === ProductionJobState.Succeeded &&
      job.artifactId !== undefined
    );
  }

  async requestCancellation(jobId: string): Promise<void> {
    const snapshot = this.store.getState();
    const job = snapshot.projection.jobs.find(
      (candidate) => candidate.jobId === jobId,
    );

    if (!this.canCancel(jobId) || job === undefined) {
      return;
    }

    const projectId = snapshot.projection.projectId;
    if (projectId === null) {
      throw new TypeError(
        "Cancellation requires an active production project.",
      );
    }

    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      throw new TypeError(
        "A confirmed account identity is required to scope cancellation status.",
      );
    }

    const dependencies = this.requireDependencies();
    const tracker: ProductionJobCancellationDeferredOutcomeTracker = {
      jobId,
      lastConfirmedState: job.state,
      state: "pending",
    };

    this.store.setState({
      projection: {
        ...snapshot.projection,
        cancellationByJobId: {
          ...snapshot.projection.cancellationByJobId,
          [jobId]: tracker,
        },
      },
      cancellationFeedback: null,
    });

    try {
      let result: ProductionCancellationTransportResponse;

      try {
        result = await dependencies.cancellationMutation.mutate(jobId);
      } catch (error: unknown) {
        dependencies.cancellationMutation.onError(
          requireBrowserRuntimeIssue(error),
          { accountId, projectId, jobId },
        );
        return;
      }

      await dependencies.cancellationMutation.onSuccess(result, {
        accountId,
        projectId,
      });
      // 
    } finally {
      const currentTracker =
        this.store.getState().projection.cancellationByJobId[jobId];
      if (currentTracker?.state === "pending") {
        this.releaseCancellationGuard(jobId, "known_failure");
      }
    }
  }

  reconcileCancellationResult(
    result: ProductionCancellationTransportResponse,
  ): void {
    if (result.state !== ProductionJobState.Canceled) {
      throw new TypeError(
        "Only a server-confirmed canceled result can reconcile cancellation.",
      );
    }

    const snapshot = this.store.getState();
    const job = snapshot.projection.jobs.find(
      (candidate) => candidate.jobId === result.job_id,
    );

    if (job === undefined || job.projectId !== snapshot.projection.projectId) {
      throw new TypeError(
        "The confirmed cancellation must match a job in the active project.",
      );
    }

    this.store.setState({
      projection: {
        ...snapshot.projection,
        jobs: orderPanelJobs(
          snapshot.projection.jobs.map((candidate) =>
            candidate.jobId === result.job_id
              ? {
                  ...candidate,
                  state: ProductionJobState.Canceled,
                  artifactId: undefined,
                  confirmation: "current",
                }
              : candidate,
          ),
        ),
        cancellationByJobId: Object.fromEntries(
          Object.entries(snapshot.projection.cancellationByJobId).filter(
            ([trackedJobId]) => trackedJobId !== result.job_id,
          ),
        ),
      },
      cancellationFeedback: null,
    });

    if (snapshot.projection.open) {
      void this.refreshHistory();
    }
    // 
  }

  releaseCancellationGuard(jobId: string, outcome: string): void {
    const snapshot = this.store.getState();
    const tracker = snapshot.projection.cancellationByJobId[jobId];
    if (tracker === undefined) {
      return;
    }

    if (outcome === "confirmed" || outcome === "known_failure") {
      const cancellationByJobId = {
        ...snapshot.projection.cancellationByJobId,
      };
      delete cancellationByJobId[jobId];
      this.store.setState({
        projection: {
          ...snapshot.projection,
          cancellationByJobId,
        },
      });
      return;
    }

    if (outcome === "uncertain") {
      this.store.setState({
        projection: {
          ...snapshot.projection,
          cancellationByJobId: {
            ...snapshot.projection.cancellationByJobId,
            [jobId]: {
              ...tracker,
              state: "awaiting_status_refresh",
            },
          },
        },
      });
      return;
    }

    throw new TypeError(
      "Cancellation outcome must be confirmed, known_failure, or uncertain.",
    );
  }

  handleCancellationFailure(
    jobId: string,
    error: BrowserRuntimeIssue,
  ): void {
    const uncertain =
      error.httpStatus === undefined ||
      error.httpStatus === 409 ||
      error.httpStatus >= 500;

    this.releaseCancellationGuard(
      jobId,
      uncertain ? "uncertain" : "known_failure",
    );

    this.store.setState({
      cancellationFeedback: issueFeedback(error, "cancellation"),
    });

    if (uncertain && this.store.getState().projection.open) {
      void this.refreshStatus(jobId);
    }
    // 
  }

  async refreshStatus(jobId: string): Promise<void> {
    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      throw new TypeError(
        "A confirmed account identity is required to refresh production status.",
      );
    }

    const result = await this.requireDependencies().statusQuery.refresh(
      accountId,
      jobId,
    );

    if (result.status === "success") {
      this.reconcileConfirmedStatus(jobId, result.data);
    } else if (result.status === "error") {
      this.handleStatusReadFailure(jobId, result.error);
    }
  }

  private observeJobStatus(jobId: string): void {
    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      this.store.setState({
        statusFeedback: "Sign in to view current production status.",
      });
      return;
    }

    if (
      this.activeStatusSubscription?.accountId === accountId &&
      this.activeStatusSubscription.jobId === jobId
    ) {
      return;
    }

    this.deactivateStatusSubscription();
    this.requireDependencies().statusQuery.subscribe(accountId, jobId);
    this.activeStatusSubscription = { accountId, jobId };
  }

  private deactivateStatusSubscription(): void {
    const active = this.activeStatusSubscription;
    if (active === null || this.dependencies === null) {
      return;
    }

    this.dependencies.statusQuery.deactivate(active.accountId, active.jobId);
    this.activeStatusSubscription = null;
  }

  private confirmedAccountId(): string | null {
    const identityProjection = this.identityProjection;
    if (
      identityProjection === null ||
      identityProjection.state !== AccountIdentityProjectionState.Authenticated
    ) {
      return null;
    }

    const identity = identityProjection.identity;
    if (identity === undefined) {
      throw new TypeError(
        "An authenticated identity projection must include its identity.",
      );
    }

    return identity.accountId;
  }

  private requireDependencies(): ProductionPanelDependencies {
    if (this.dependencies === null) {
      throw new TypeError(
        "Production panel dependencies must be bound before production operations run.",
      );
    }

    return this.dependencies;
  }

  /*  */
}
