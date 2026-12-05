import {
  QueryObserver,
} from "@tanstack/react-query";
import type {
  QueryClient,
  QueryObserverResult,
  UseQueryResult,
} from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { IProductionStatusQuery } from "../../contracts/production";
import type { GET_api_production_jobs_job_id_Status, ProductionJobTransportProjection } from "../../contracts/transport/production";
import { ProductionJobState } from "../../types/domain";
import type { ProductionPanel } from "../../components/editor/production/production-panel";
import { SharedRestApiClient } from "../../api/shared-rest-api-client";

type StatusQueryResult = QueryObserverResult<
  ProductionJobTransportProjection,
  BrowserRuntimeIssue
>;

type StatusQueryObserver = QueryObserver<
  ProductionJobTransportProjection,
  BrowserRuntimeIssue
>;

interface StatusQueryEntry {
  accountId: string;
  jobId: string;
  active: boolean;
  pollingReady: boolean;
  lastConfirmedState?: ProductionJobState;
  lastHandledError?: unknown;
  observer: StatusQueryObserver | null;
  unsubscribe: (() => void) | null;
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

export class ProductionStatusQuery implements IProductionStatusQuery {
  private readonly entries = new Map<string, StatusQueryEntry>();

  constructor(
    private readonly apiClient: SharedRestApiClient,
    private readonly queryClient: QueryClient,
    private readonly productionPanel: ProductionPanel,
  ) {}

  subscribe(
    accountId: string,
    jobId: string,
  ): UseQueryResult<ProductionJobTransportProjection, BrowserRuntimeIssue> {
    const entry = this.getOrCreateEntry(accountId, jobId);
    entry.active = true;
    entry.pollingReady = false;

    if (entry.observer === null) {
      entry.observer = this.createObserver(entry, true);
      entry.unsubscribe = entry.observer.subscribe((result) => {
        this.observeResult(entry, result);
      });
    } else {
      void entry.observer.refetch();
    }

    // 
    return entry.observer.getCurrentResult();
  }

  readStatus(
    accountId: string,
    jobId: string,
  ): Promise<ProductionJobTransportProjection> {
    const statusPath: GET_api_production_jobs_job_id_Status["path"] =
      "/api/production-jobs/{job_id}";

    // accountId scopes the browser query only; the protected request uses the browser-managed session.
    return this.readProtectedStatus(statusPath, jobId);
  }

  shouldPoll(
    panelOpen: boolean,
    lastConfirmedState?: ProductionJobState,
  ): number | false {
    return this.pollingInterval(panelOpen, lastConfirmedState);
  }

  shouldContinuePolling(
    panelOpen: boolean,
    lastConfirmedState?: ProductionJobState,
  ): boolean {
    return (
      panelOpen &&
      (lastConfirmedState === ProductionJobState.Queued ||
        lastConfirmedState === ProductionJobState.Processing)
    );
  }

  refetch(
    accountId: string,
    jobId: string,
  ): Promise<StatusQueryResult> {
    const entry = this.resolveRefetchEntry(accountId, jobId);

    if (entry.active) {
      if (entry.observer === null) {
        throw new TypeError(
          "An active production-status query must have an observer.",
        );
      }

      return entry.observer.refetch();
    }

    return this.refetchInactiveEntry(entry);
  }

  refresh(
    accountId: string,
    jobId: string,
  ): Promise<StatusQueryResult> {
    return this.refetch(accountId, jobId);
  }

  deactivate(accountId: string, jobId: string): void {
    const entry = this.entries.get(this.entryKey(accountId, jobId));

    if (entry === undefined) {
      throw new TypeError(
        "Cannot deactivate a production-status query that was not subscribed.",
      );
    }

    entry.active = false;
    entry.pollingReady = false;

    entry.unsubscribe?.();
    entry.unsubscribe = null;
    entry.observer = null;

    // 
  }

  private async readProtectedStatus(
    statusPath: GET_api_production_jobs_job_id_Status["path"],
    jobId: string,
  ): Promise<ProductionJobTransportProjection> {
    const outcome = await this.apiClient.send<
      void,
      ProductionJobTransportProjection
    >({
      method: "GET",
      path: statusPath,
      pathParams: { job_id: jobId },
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A failed production-status request must include its issue.",
        );
      }

      throw issue;
    }

    const response = outcome.body;
    if (response === undefined) {
      throw new TypeError(
        "A successful production-status response must include its body.",
      );
    }

    if (response.job_id !== jobId) {
      throw new TypeError(
        "Production-status response job_id must match the requested job.",
      );
    }

    return response;
  }

  private createObserver(
    entry: StatusQueryEntry,
    enabled: boolean,
  ): StatusQueryObserver {
    return new QueryObserver<
      ProductionJobTransportProjection,
      BrowserRuntimeIssue
    >(this.queryClient, {
      queryKey: ["productionStatus", entry.accountId, entry.jobId] as const,
      queryFn: () => this.readAndReconcile(entry),
      enabled,
      staleTime: 0,
      refetchOnMount: "always",
      refetchInterval: () =>
        entry.pollingReady
          ? this.pollingInterval(entry.active, entry.lastConfirmedState)
          : false,
    });
  }

  private async readAndReconcile(
    entry: StatusQueryEntry,
  ): Promise<ProductionJobTransportProjection> {
    try {
      const response = await this.readStatus(entry.accountId, entry.jobId);
      entry.lastConfirmedState = response.state;

      if (entry.active) {
        entry.pollingReady = true;
        this.productionPanel.reconcileConfirmedStatus(entry.jobId, response);
      }

      return response;
    } catch (error: unknown) {
      if (entry.active) {
        // A failed read does not change the last successfully confirmed state.
        entry.pollingReady = true;
      }

      throw isBrowserRuntimeIssue(error)
        ? error
        : {
            code: "production_status_read_failed",
            message: "Production status could not be refreshed.",
          } satisfies BrowserRuntimeIssue;
    }
  }

  private observeResult(
    entry: StatusQueryEntry,
    result: StatusQueryResult,
  ): void {
    if (!entry.active) {
      return;
    }

    if (result.fetchStatus === "fetching") {
      entry.lastHandledError = undefined;
      return;
    }

    if (result.status !== "error" || result.error === entry.lastHandledError) {
      return;
    }

    entry.lastHandledError = result.error;
    const error: unknown = result.error;
    const issue: BrowserRuntimeIssue = isBrowserRuntimeIssue(error)
      ? error
      : {
          code: "production_status_read_failed",
          message: "Production status could not be refreshed.",
        };
    this.productionPanel.handleStatusReadFailure(entry.jobId, issue);
  }

  private pollingInterval(
    panelOpen: boolean,
    lastConfirmedState?: ProductionJobState,
  ): 2000 | false {
    return this.shouldContinuePolling(panelOpen, lastConfirmedState)
      ? 2000
      : false;
  }

  private resolveRefetchEntry(
    accountId: string,
    jobId: string,
  ): StatusQueryEntry {
    return this.getOrCreateEntry(accountId, jobId);
  }

  private async refetchInactiveEntry(
    entry: StatusQueryEntry,
  ): Promise<StatusQueryResult> {
    const observer = this.createObserver(entry, false);

    try {
      return await observer.refetch();
    } finally {
      observer.destroy();
    }
  }

  private getOrCreateEntry(
    accountId: string,
    jobId: string,
  ): StatusQueryEntry {
    const key = this.entryKey(accountId, jobId);
    const existing = this.entries.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const entry: StatusQueryEntry = {
      accountId,
      jobId,
      active: false,
      pollingReady: false,
      observer: null,
      unsubscribe: null,
    };

    this.entries.set(key, entry);
    return entry;
  }

  private entryKey(accountId: string, jobId: string): string {
    return JSON.stringify([accountId, jobId]);
  }
}

//  
