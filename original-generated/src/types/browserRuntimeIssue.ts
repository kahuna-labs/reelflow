export interface BrowserRuntimeIssue {
  code: string;
  message: string;
  correlationId?: string;
  requestId?: string;
  httpStatus?: number;
}
