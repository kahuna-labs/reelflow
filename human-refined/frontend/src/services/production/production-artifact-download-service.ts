import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { productionDownloadFilename } from "../../../../shared/download-filename";
import type { ProductionJobTransportProjection } from "../../contracts/transport/production";
import type { ProductionJobPanelProjection } from "../../state/browserState";
import type { SharedRestApiClient } from "../../api/shared-rest-api-client";
import type { ProductionStatusQuery } from "../../queries/production/production-status-query";
import { ProductionJobState } from "../../types/domain";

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

  if ("correlationId" in value && typeof value.correlationId !== "string") {
    return false;
  }

  if ("requestId" in value && typeof value.requestId !== "string") {
    return false;
  }

  if ("httpStatus" in value && typeof value.httpStatus !== "number") {
    return false;
  }

  return true;
}

function toDownloadIssue(
  error: unknown,
  message: string,
): BrowserRuntimeIssue {
  if (isBrowserRuntimeIssue(error)) {
    return error;
  }

  return {
    code: "production_artifact_download_failed",
    message,
  };
}

function splitContentDisposition(value: string): string[] | null {
  const segments: string[] = [];
  let segment = "";
  let quoted = false;
  let escaped = false;

  for (const character of value) {
    if (quoted && escaped) {
      segment += character;
      escaped = false;
      continue;
    }

    if (quoted && character === "\\") {
      segment += character;
      escaped = true;
      continue;
    }

    if (character === '"') {
      quoted = !quoted;
      segment += character;
      continue;
    }

    if (character === ";" && !quoted) {
      segments.push(segment.trim());
      segment = "";
      continue;
    }

    segment += character;
  }

  if (quoted || escaped) {
    return null;
  }

  segments.push(segment.trim());
  return segments;
}

function isValidRegularFilename(value: string): boolean {
  let filename = value;

  if (value.startsWith('"')) {
    if (!value.endsWith('"')) {
      return false;
    }

    filename = "";
    const quotedContent = value.slice(1, -1);

    for (let index = 0; index < quotedContent.length; index += 1) {
      const character = quotedContent[index];

      if (character === '"') {
        return false;
      }

      if (character === "\\") {
        index += 1;
        if (index >= quotedContent.length) {
          return false;
        }
        filename += quotedContent[index];
      } else {
        filename += character;
      }
    }
  } else if (value.includes('"')) {
    return false;
  }

  return filename.length > 0 && !/[\u0000-\u001f\u007f]/.test(filename);
}

function isValidExtendedFilename(value: string): boolean {
  const prefix = /^UTF-8'[^']*'/i.exec(value);
  if (prefix === null) {
    return false;
  }

  const encodedFilename = value.slice(prefix[0].length);
  if (
    encodedFilename.length === 0 ||
    /%(?![0-9a-f]{2})/i.test(encodedFilename)
  ) {
    return false;
  }

  const unescapedFilename = encodedFilename.replace(/%[0-9a-f]{2}/gi, "");
  return (
    /^[A-Za-z0-9!#$&+.^_`|~-]*$/.test(unescapedFilename) &&
    !/[\u0000-\u001f\u007f]/.test(unescapedFilename)
  );
}

function hasValidAttachmentFilename(value: string): boolean {
  const segments = splitContentDisposition(value);
  if (
    segments === null ||
    segments[0]?.toLowerCase() !== "attachment"
  ) {
    return false;
  }

  for (const segment of segments.slice(1)) {
    const separatorIndex = segment.indexOf("=");
    if (separatorIndex < 0) {
      continue;
    }

    const name = segment.slice(0, separatorIndex).trim().toLowerCase();
    const parameterValue = segment.slice(separatorIndex + 1).trim();

    if (
      name === "filename" &&
      isValidRegularFilename(parameterValue)
    ) {
      return true;
    }

    if (
      name === "filename*" &&
      isValidExtendedFilename(parameterValue)
    ) {
      return true;
    }
  }

  return false;
}

export class ProductionArtifactDownloadService {
  private artifactRequestTransport!: SharedRestApiClient;

  constructor(
    private readonly statusQuery: ProductionStatusQuery,
    apiClient: SharedRestApiClient,
  ) {
    this.bindArtifactRequestTransport(apiClient);
  }

  bindArtifactRequestTransport(apiClient: SharedRestApiClient): void {
    this.artifactRequestTransport = apiClient;
  }

  async download(
    jobId: string,
    context: {
      accountId: string;
      projectId: string;
      historyJob: ProductionJobPanelProjection;
      isCurrent?: () => boolean;
    },
  ): Promise<void> {
    if (
      context.historyJob.jobId !== jobId ||
      context.historyJob.projectId !== context.projectId
    ) {
      this.showDownloadResult(false, {
        code: "production_download_context_mismatch",
        message: "This production could not be matched to the active project. Refresh its history and try again.",
      });
      return;
    }

    let statusResult: Awaited<
      ReturnType<ProductionStatusQuery["refetch"]>
    >;

    try {
      statusResult = await this.statusQuery.refetch(
        context.accountId,
        jobId,
      );
    } catch (error: unknown) {
      this.showDownloadResult(
        false,
        toDownloadIssue(
          error,
          "The production status could not be checked. Try again.",
        ),
      );
      return;
    }

    if (!statusResult.isSuccess) {
      this.showDownloadResult(
        false,
        toDownloadIssue(
          statusResult.error,
          "The production status could not be checked. Try again.",
        ),
      );
      return;
    }

    const confirmedJob: ProductionJobTransportProjection = statusResult.data;

    if (
      confirmedJob.job_id !== jobId ||
      confirmedJob.project_id !== context.projectId
    ) {
      this.showDownloadResult(false, {
        code: "production_status_context_mismatch",
        message: "This production could not be matched to the active project. Refresh its status and try again.",
      });
      return;
    }

    if (confirmedJob.state !== ProductionJobState.Succeeded) {
      this.showDownloadResult(false, {
        code: "production_artifact_not_ready",
        message: "This production does not have a confirmed finished video to download.",
      });
      return;
    }

    if (context.isCurrent?.() === false) return;

    let response: Response;
    try {
      const artifact = await this.artifactRequestTransport.get(jobId);
      response = new Response(artifact.body, {
        status: 200,
        headers: artifact.headers,
      });
    } catch (error: unknown) {
      this.showDownloadResult(
        false,
        toDownloadIssue(
          error,
          "The finished video could not be retrieved. Try again.",
        ),
      );
      return;
    }

    if (context.isCurrent?.() === false) return;
    await this.handleArtifactResponse(response, confirmedJob.output_filename, context.isCurrent);
  }

  async handleArtifactResponse(
    response: Response,
    requestedFilename: string,
    isCurrent?: () => boolean,
  ): Promise<void> {
    // 
    if (!response.ok) {
      this.showDownloadResult(false, {
        code: "production_artifact_response_failed",
        message: "The finished video could not be retrieved. Try again.",
        httpStatus: response.status,
      });
      return;
    }

    if (response.headers.get("Content-Type") !== "video/mp4") {
      this.showDownloadResult(false, {
        code: "production_artifact_invalid_content_type",
        message: "The video response could not be verified. Try again.",
      });
      return;
    }

    const contentDisposition = response.headers.get("Content-Disposition");
    if (
      contentDisposition === null ||
      !hasValidAttachmentFilename(contentDisposition)
    ) {
      this.showDownloadResult(false, {
        code: "production_artifact_invalid_download_metadata",
        message: "The video response could not be verified. Try again.",
      });
      return;
    }

    try {
      const bytes = await response.blob();
      if (isCurrent?.() === false) return;
      await this.initiateBrowserDownload(bytes, requestedFilename);
    } catch (error: unknown) {
      this.showDownloadResult(
        false,
        toDownloadIssue(
          error,
          "The browser could not prepare the video download. Try again.",
        ),
      );
      return;
    }

    this.showDownloadResult(true);
  }

  async initiateBrowserDownload(
    bytes: Blob,
    requestedFilename: string,
  ): Promise<void> {
    // 
    const objectUrl = window.URL.createObjectURL(bytes);
    let anchor: HTMLAnchorElement | undefined;

    try {
      anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = productionDownloadFilename(requestedFilename);
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
    } finally {
      anchor?.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
    }
  }

  showDownloadResult(
    success: boolean,
    issue?: BrowserRuntimeIssue,
  ): void {
    // Failed results propagate as BrowserRuntimeIssue for the panel caller to present.
    if (!success) {
      if (issue === undefined) {
        throw new TypeError(
          "A failed production download result must include a BrowserRuntimeIssue.",
        );
      }

      throw issue;
    }
  }
}

// 
