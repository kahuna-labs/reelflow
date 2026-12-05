import { ProductionJobLifecycleDataAccessManager_A } from "./data-access/production-job-lifecycle-data-access-manager";
import { CompositionOutputEffectRenderer } from "./rendering/composition-output-effect-renderer";
import { ProductionRenderWorker } from "./production-render-worker";
import { getRuntimeConfig } from "../config/runtimeConfig";
import { DurableMediaStorage } from "../storage/durable-media-storage";
import { SqliteConnectivityProvider_A } from "./persistence/sqlite-connectivity-provider";
import { SqliteTransactionScope_A } from "./persistence/sqlite-transaction-scope";

type RenderWorkerParticipants = {
  connectivityProvider: SqliteConnectivityProvider_A;
  transactionScope: SqliteTransactionScope_A;
  jobLifecycle: ProductionJobLifecycleDataAccessManager_A;
  effectRenderer: CompositionOutputEffectRenderer;
  renderWorker: ProductionRenderWorker;
};

export class RenderWorkerRuntime {
  private registrationFrozen = false;
  private registeredParticipants: Readonly<RenderWorkerParticipants> | undefined;

  register_render_worker_participants(
    participants: RenderWorkerParticipants,
  ): void {
    if (this.registrationFrozen) {
      throw new Error("Render-worker participants have already been registered.");
    }

    if (typeof participants !== "object" || participants === null) {
      throw new TypeError("Render-worker participants must be provided.");
    }

    if (
      !(participants.connectivityProvider instanceof SqliteConnectivityProvider_A) ||
      !(participants.transactionScope instanceof SqliteTransactionScope_A) ||
      !(participants.jobLifecycle instanceof ProductionJobLifecycleDataAccessManager_A) ||
      !(participants.effectRenderer instanceof CompositionOutputEffectRenderer) ||
      !(participants.renderWorker instanceof ProductionRenderWorker)
    ) {
      throw new TypeError("Every render-worker participant must have its declared component type.");
    }

    const instances = [
      participants.connectivityProvider,
      participants.transactionScope,
      participants.jobLifecycle,
      participants.effectRenderer,
      participants.renderWorker,
    ];

    if (new Set(instances).size !== instances.length) {
      throw new TypeError("Render-worker participants must be distinct instances.");
    }

    this.registeredParticipants = Object.freeze({ ...participants });
    this.registrationFrozen = true;
  }

  registersParticipantsBeforeStartingRecovery(): boolean {
    return (
      this.registrationFrozen &&
      this.registeredParticipants !== undefined
    );
  }

  private async retryInitialization(
    operation: () => Promise<void>,
  ): Promise<void> {
    for (;;) {
      try {
        await operation();
        return;
      } catch {
        // Recovery and queue binding use durable records, so retrying cannot
        // discard accepted work or create a replacement job.
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  async startupEntryPoint(): Promise<void> {
    const runtimeConfig = getRuntimeConfig();
    const connectivityProvider = new SqliteConnectivityProvider_A(runtimeConfig);
    const transactionScope = new SqliteTransactionScope_A(connectivityProvider);
    const jobLifecycle = new ProductionJobLifecycleDataAccessManager_A(
      connectivityProvider,
      transactionScope,
    );
    const effectRenderer = new CompositionOutputEffectRenderer();
    const artifactStore = new DurableMediaStorage(runtimeConfig);
    const renderWorker = new ProductionRenderWorker(
      jobLifecycle,
      effectRenderer,
      artifactStore,
      runtimeConfig,
    );

    this.register_render_worker_participants({
      connectivityProvider,
      transactionScope,
      jobLifecycle,
      effectRenderer,
      renderWorker,
    });

    if (!this.registersParticipantsBeforeStartingRecovery()) {
      throw new Error("Render-worker participants were not registered.");
    }

    await this.retryInitialization(() => renderWorker.processStarted());
    await this.retryInitialization(() => renderWorker.queueReady());

    for (;;) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      await this.retryInitialization(() => renderWorker.consumeEligibleWork());
    }
  }
}

// 
