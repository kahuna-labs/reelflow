import type { BrowserRuntimeIssue } from "./browserRuntimeIssue_eda34c";

export interface ProductionSettings {
  outputFilename: string;
  resolution: {
    width: 1280;
    height: 720;
  };
  frameRate: 24 | 25 | 30;
  quality: "draft" | "balanced" | "high_quality";
}

export type ProductionSubmissionOperationState =
  | { state: "idle" }
  | {
      state: "pending";
      projectId: string;
      revisionId: string;
      settings: ProductionSettings;
      callerIdempotencyKey?: string;
    }
  | {
      state: "failed";
      projectId: string;
      issue: BrowserRuntimeIssue;
    };
