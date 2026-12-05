import { ProductionJobState } from "./enums";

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

export const ProductionJobLifecycleStateMachine = {
  canTransitionProductionJob,
} as const;
