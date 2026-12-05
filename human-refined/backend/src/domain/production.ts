import { ProductionJobState } from "./enums";

export { ProductionJobState } from "./enums";

export interface ProductionIdempotencyBinding {
  key: string;
  canonicalRequestFingerprint: string;
  acceptedAtUtc: string;
}

export interface ProductionFailureDiagnostic {
  correlationId: string;
  occurredAtUtc: string;
  attempt: number;
  description: string;
}

export interface ProductionSettings {
  outputFilename: string;
  resolution: {
    width: 1280;
    height: 720;
  };
  frameRate: 24 | 25 | 30;
  quality: "draft" | "balanced" | "high_quality";
}

export interface DurableProductionJobLifecycleEntity {
  jobId: string;
  ownerAccountId: string;
  projectId: string;
  capturedRevisionId: string;
  capturedSourceIds: string[];
  settings: ProductionSettings;
  submittedAtUtc: string;
  state: ProductionJobState;
  attemptCount: number;
  progress: number | null;
  idempotency?: ProductionIdempotencyBinding;
  diagnostic?: ProductionFailureDiagnostic;
  artifactId?: string;
}

const productionJobTransitions: Record<
  ProductionJobState,
  readonly ProductionJobState[]
> = {
  [ProductionJobState.Queued]: [
    ProductionJobState.Processing,
    ProductionJobState.Failed,
    ProductionJobState.Canceled,
  ],
  [ProductionJobState.Processing]: [
    ProductionJobState.Queued,
    ProductionJobState.Succeeded,
    ProductionJobState.Failed,
    ProductionJobState.Canceled,
  ],
  [ProductionJobState.Succeeded]: [],
  [ProductionJobState.Failed]: [],
  [ProductionJobState.Canceled]: [],
};

export const ProductionJobLifecycleStateMachine = productionJobTransitions;

export function canTransitionProductionJob(
  current: ProductionJobState,
  next: ProductionJobState,
  attemptCount: number,
  retryable: boolean,
): boolean {
  if (
    current === ProductionJobState.Processing &&
    next === ProductionJobState.Queued
  ) {
    return retryable && attemptCount < 3;
  }

  return productionJobTransitions[current].includes(next);
}
