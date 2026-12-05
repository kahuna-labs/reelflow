import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { IProductionCancellationMutation } from "../../contracts/production";
import type { ProductionCancellationTransportResponse } from "../../contracts/transport/production";
import { ProductionJobState } from "../../types/domain";
import { ProductionCancellationInterface } from "../../api/production/production-cancellation-interface";
import { ProductionPanel } from "../../components/editor/production/production-panel";
import { ProductionStatusQuery } from "../../queries/production/production-status-query";

export class ProductionCancellationMutation
  implements IProductionCancellationMutation
{
  constructor(
    private readonly cancellationInterface: ProductionCancellationInterface,
    private readonly productionPanel: ProductionPanel,
    private readonly productionStatusQuery: ProductionStatusQuery,
  ) {}

  mutate(jobId: string): Promise<ProductionCancellationTransportResponse> {
    // The panel has already checked current confirmed status and per-job eligibility.
    // 
    return this.cancellationInterface.cancelProduction(jobId);
  }

  async onSuccess(
    result: ProductionCancellationTransportResponse,
    context: { accountId: string; projectId: string },
  ): Promise<void> {
    if (result.state === ProductionJobState.Canceled) {
      // Only the server-confirmed terminal result changes the panel projection.
      this.productionPanel.reconcileCancellationResult(result);
      // Refresh the matching protected status query after cancellation confirmation. 
      const refreshed = await this.productionStatusQuery.refresh(
        context.accountId,
        result.job_id,
      );
      if (refreshed.isSuccess) {
        this.productionPanel.reconcileConfirmedCancellationStatus(
          result.job_id,
          refreshed.data,
        );
      }
      return;
    }

    // A non-canceled response is not cancellation confirmation. Keep retry disabled
    // until a fresh status read resolves the pending outcome.
    this.productionPanel.releaseCancellationGuard(result.job_id, "uncertain");
    const refreshed = await this.productionStatusQuery.refresh(
      context.accountId,
      result.job_id,
    );
    if (refreshed.isSuccess) {
      this.productionPanel.reconcileConfirmedCancellationStatus(
        result.job_id,
        refreshed.data,
      );
    } else if (refreshed.isError) {
      this.productionPanel.handleStatusReadFailure(
        result.job_id,
        refreshed.error,
      );
    }
  }

  onError(
    error: BrowserRuntimeIssue,
    context: { accountId: string; projectId: string; jobId: string },
  ): void {
    // The panel retains confirmed status, reports the failure, and refreshes uncertain outcomes.
    this.productionPanel.handleCancellationFailure(context.jobId, error);
    // 
  }
}

// 
