import type {
  QueryObserverResult,
  UseQueryResult,
} from "@tanstack/react-query";
import type { BrowserRuntimeIssue } from "./httpTransport";
import type {
  ProjectCompositionConsistencyAggregate,
  ProductionSettings,
} from "../types/domain";
import type { ProjectRevisionIdentityTransportResponse } from "./transport/projects";
import type {
  ProductionCancellationTransportResponse,
  ProductionHistoryTransportResponse,
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "./transport/production";

export interface IEditorProductionSettingsDialog {
  continueProductionPreflight(
    savedRevision: ProjectRevisionIdentityTransportResponse,
    settings: ProductionSettings,
    submittedComposition: ProjectCompositionConsistencyAggregate,
  ): Promise<void>;
  retainPreflightDraft(issue: BrowserRuntimeIssue): void;
}

export interface IBrowserRuntimeProductionPanel {
  renderConfirmedHistory(response: ProductionHistoryTransportResponse): void;
  handleHistoryReadFailure(issue: BrowserRuntimeIssue): void;
}

export interface IProductionPanel {
  submitProduction(
    request: ProductionJobSubmissionTransportRequest,
    callerIdempotencyKey?: string,
    preflight?: ProductionSubmissionPreflightSnapshot,
  ): Promise<void>;
  submitProductionConfirmed(
    request: ProductionJobSubmissionTransportRequest,
    callerIdempotencyKey?: string,
    preflight?: ProductionSubmissionPreflightSnapshot,
  ): Promise<ProductionJobTransportProjection>;
  reconcileAcceptedJob(acceptedJob: ProductionJobTransportProjection): void;
  handleSubmissionError(
    projectId: string,
    error: BrowserRuntimeIssue,
  ): void;
  reconcileCancellationResult(
    result: ProductionCancellationTransportResponse,
  ): void;
  handleCancellationFailure(jobId: string, error: BrowserRuntimeIssue): void;
  reconcileConfirmedStatus(
    jobId: string,
    response: ProductionJobTransportProjection,
  ): void;
  reconcileConfirmedCancellationStatus(
    jobId: string,
    response: ProductionJobTransportProjection,
  ): void;
  handleStatusReadFailure(jobId: string, issue: BrowserRuntimeIssue): void;
}

export interface ProductionSubmissionPreflightSnapshot {
  submittedComposition: ProjectCompositionConsistencyAggregate;
}

export interface IProductionJobSubmissionMutation {
  mutate(
    request: ProductionJobSubmissionTransportRequest,
  ): Promise<ProductionJobTransportProjection>;
  onSuccess(
    acceptedJob: ProductionJobTransportProjection,
    context: { accountId: string; projectId: string },
  ): Promise<void>;
  onError(error: BrowserRuntimeIssue, projectId: string): void;
}

export interface IProductionHistoryQuery {
  subscribe(projectId: string): void;
  fetch(projectId: string): Promise<ProductionHistoryTransportResponse>;
  refetch(): Promise<
    QueryObserverResult<ProductionHistoryTransportResponse, BrowserRuntimeIssue>
  >;
}

export interface IProductionStatusQuery {
  subscribe(
    accountId: string,
    jobId: string,
  ): UseQueryResult<ProductionJobTransportProjection, BrowserRuntimeIssue>;
  refetch(
    accountId: string,
    jobId: string,
  ): Promise<
    QueryObserverResult<ProductionJobTransportProjection, BrowserRuntimeIssue>
  >;
  refresh(
    accountId: string,
    jobId: string,
  ): Promise<
    QueryObserverResult<ProductionJobTransportProjection, BrowserRuntimeIssue>
  >;
}

export interface IProductionCancellationMutation {
  mutate(jobId: string): Promise<ProductionCancellationTransportResponse>;
  onSuccess(
    result: ProductionCancellationTransportResponse,
    context: { accountId: string; projectId: string },
  ): Promise<void>;
  onError(
    error: BrowserRuntimeIssue,
    context: { accountId: string; projectId: string; jobId: string },
  ): void;
}
