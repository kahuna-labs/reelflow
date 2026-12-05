import type {
  IProductionJobSubmissionMutation,
  IProductionPanel,
} from "../../contracts/production";
import type { ProductionJobSubmissionTransportRequest, ProductionJobTransportProjection } from "../../contracts/transport/production";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { ProductionSubmissionInterface } from "../../api/production/production-submission-interface";
import { ProductionJobState } from "../../types/domain";

export class ProductionJobSubmissionMutation
  implements IProductionJobSubmissionMutation
{
  constructor(
    private readonly submissionInterface: ProductionSubmissionInterface,
    private readonly productionPanel: IProductionPanel,
  ) {}

  // Forward only the caller-provided idempotency key; the submission interface validates the confirmed response against this request.
  mutate(
    request: ProductionJobSubmissionTransportRequest,
    callerIdempotencyKey?: string,
  ): Promise<ProductionJobTransportProjection> {
    if (callerIdempotencyKey === undefined) {
      return this.submissionInterface.submit(
        request.project_id,
        request.revision_id,
        request.settings,
      );
    }

    return this.submissionInterface.submit(
      request.project_id,
      request.revision_id,
      request.settings,
      callerIdempotencyKey,
    );
  }

  // Only reconcile a stable, queued server response for the submitted project; the panel verifies the active submission's revision and settings.
  async onSuccess(
    acceptedJob: ProductionJobTransportProjection,
    context: { accountId: string; projectId: string },
  ): Promise<void> {
    if (
      acceptedJob.job_id.length === 0 ||
      acceptedJob.project_id !== context.projectId ||
      acceptedJob.revision_id.length === 0 ||
      acceptedJob.state !== ProductionJobState.Queued
    ) {
      throw new TypeError(
        "The accepted production job must have stable identities, match the submitted project, and be queued.",
      );
    }

    this.productionPanel.reconcileAcceptedJob(acceptedJob);
  }

  // The panel preserves the dialog draft and confirmed history while presenting contextual failure feedback.
  onError(error: BrowserRuntimeIssue, projectId: string): void {
    this.productionPanel.handleSubmissionError(projectId, error);
  }
}

// 
