import {
  QueryObserver,
  type QueryClient,
  type QueryObserverResult,
} from "@tanstack/react-query";

import type { SharedRestApiClient } from "../../api/shared-rest-api-client";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { IProductionHistoryQuery } from "../../contracts/production";
import type { ProductionHistoryTransportResponse } from "../../contracts/transport/production";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../../state/browserState";

interface ActiveHistoryQuery {
  accountId: string;
  projectId: string;
}

function orderHistory(
  response: ProductionHistoryTransportResponse,
  projectId: string,
): ProductionHistoryTransportResponse {
  const datedJobs = response.jobs.map((job) => {
    if (job.project_id !== projectId) {
      throw new TypeError(
        "Production history contains a job for another project.",
      );
    }

    const submittedAt = Date.parse(job.submitted_at_utc);
    if (!Number.isFinite(submittedAt)) {
      throw new TypeError(
        "Production submission timestamps must be valid dates.",
      );
    }

    return { job, submittedAt };
  });

  datedJobs.sort((left, right) => {
    const timeOrder = right.submittedAt - left.submittedAt;
    if (timeOrder !== 0) {
      return timeOrder;
    }

    if (left.job.job_id < right.job.job_id) {
      return -1;
    }

    if (left.job.job_id > right.job.job_id) {
      return 1;
    }

    return 0;
  });

  return {
    ...response,
    jobs: datedJobs.map(({ job }) => job),
  };
}

export class ProductionHistoryQuery implements IProductionHistoryQuery {
  private readonly readIdentityProjection: () => AuthenticatedAccountIdentityProjection;
  private activeQuery: ActiveHistoryQuery | null = null;
  private activeObserver: QueryObserver<
    ProductionHistoryTransportResponse,
    BrowserRuntimeIssue
  > | null = null;
  private activeObserverUnsubscribe: (() => void) | null = null;

  constructor(
    private readonly apiClient: SharedRestApiClient,
    private readonly queryClient: QueryClient,
    identityProjection:
      | AuthenticatedAccountIdentityProjection
      | (() => AuthenticatedAccountIdentityProjection),
  ) {
    this.readIdentityProjection =
      typeof identityProjection === "function"
        ? identityProjection
        : () => identityProjection;
  }

  subscribe(projectId: string): void {
    this.disposeActiveObserver();

    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      this.activeQuery = null;
      return;
    }

    this.activeQuery = { accountId, projectId };
    const observer = this.createObserver(accountId, projectId);
    this.watchUntilSettled(observer);
    // 
  }

  async fetch(projectId: string): Promise<ProductionHistoryTransportResponse> {
    const accountId = this.confirmedAccountId();
    if (accountId === null) {
      throw new TypeError(
        "A confirmed account identity is required to read production history.",
      );
    }

    return this.fetchForAccount(projectId, accountId);
  }

  async refetch(): Promise<
    QueryObserverResult<ProductionHistoryTransportResponse, BrowserRuntimeIssue>
  > {
    const activeQuery = this.activeQuery;
    if (activeQuery === null) {
      throw new TypeError(
        "Production history must be subscribed before it can be refreshed.",
      );
    }

    const accountId = this.confirmedAccountId();
    if (accountId === null || accountId !== activeQuery.accountId) {
      throw new TypeError(
        "A matching confirmed account identity is required to refresh production history.",
      );
    }

    const observer = this.createObserver(
      activeQuery.accountId,
      activeQuery.projectId,
    );

    try {
      return await observer.refetch();
    } finally {
      observer.destroy();
    }
    // 
  }

  private confirmedAccountId(): string | null {
    const identityProjection = this.readIdentityProjection();
    if (
      identityProjection.state !==
      AccountIdentityProjectionState.Authenticated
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

  private createObserver(
    accountId: string,
    projectId: string,
  ): QueryObserver<
    ProductionHistoryTransportResponse,
    BrowserRuntimeIssue
  > {
    return new QueryObserver<
      ProductionHistoryTransportResponse,
      BrowserRuntimeIssue
    >(this.queryClient, {
      queryKey: this.historyQueryKey(accountId, projectId),
      queryFn: () => this.fetchForAccount(projectId, accountId),
      enabled: true,
      refetchOnMount: "always",
      retry: false,
    });
  }

  private historyQueryKey(
    accountId: string,
    projectId: string,
  ): readonly ["productionHistory", string, string] {
    // This exact account/project key is shared with accepted-job and cancellation reconciliation.
    // 
    return ["productionHistory", accountId, projectId];
  }

  private async fetchForAccount(
    projectId: string,
    expectedAccountId: string,
  ): Promise<ProductionHistoryTransportResponse> {
    const accountId = this.confirmedAccountId();
    if (accountId === null || accountId !== expectedAccountId) {
      throw new TypeError(
        "The production-history query account must match the confirmed account identity.",
      );
    }

    const outcome = await this.apiClient.send<
      void,
      ProductionHistoryTransportResponse
    >({
      method: "GET",
      path: "/api/projects/{project_id}/production-jobs",
      pathParams: { project_id: projectId },
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(
          "A failed production-history request must include a normalized issue.",
        );
      }

      throw issue;
    }

    const response = outcome.body;
    if (response === undefined) {
      throw new TypeError(
        "A successful production-history request must include its response body.",
      );
    }

    // TanStack Query retains prior successful data on refresh failure; successful results are project-matched and ordered here.
    // 
    return orderHistory(response, projectId);
  }

  private watchUntilSettled(
    observer: QueryObserver<
      ProductionHistoryTransportResponse,
      BrowserRuntimeIssue
    >,
  ): void {
    this.activeObserver = observer;
    this.activeObserverUnsubscribe = null;

    let subscriptionReady = false;
    let disposeAfterSubscribe = false;
    let requestStarted = false;

    const release = (): void => {
      const unsubscribe = this.activeObserverUnsubscribe;
      if (!subscriptionReady || unsubscribe === null) {
        disposeAfterSubscribe = true;
        return;
      }

      this.releaseObserver(observer, unsubscribe);
    };

    const unsubscribe = observer.subscribe((result) => {
      if (result.isFetching) {
        requestStarted = true;
        return;
      }

      if (requestStarted && (result.isSuccess || result.isError)) {
        release();
      }
    });

    subscriptionReady = true;
    this.activeObserverUnsubscribe = unsubscribe;

    if (disposeAfterSubscribe) {
      this.releaseObserver(observer, unsubscribe);
    }
  }

  private releaseObserver(
    observer: QueryObserver<
      ProductionHistoryTransportResponse,
      BrowserRuntimeIssue
    >,
    unsubscribe: () => void,
  ): void {
    if (this.activeObserver !== observer) {
      return;
    }

    this.activeObserver = null;
    this.activeObserverUnsubscribe = null;
    unsubscribe();
    observer.destroy();
  }

  private disposeActiveObserver(): void {
    const observer = this.activeObserver;
    if (observer === null) {
      return;
    }

    const unsubscribe = this.activeObserverUnsubscribe;
    this.activeObserver = null;
    this.activeObserverUnsubscribe = null;

    if (unsubscribe !== null) {
      unsubscribe();
    }

    observer.destroy();
  }
}

// 
