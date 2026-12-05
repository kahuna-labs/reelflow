import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { sanitizeDownloadFilename } from "../../../../shared/download-filename";
import { PORTABLE_PROJECT_PACKAGE_IMPORT_FILE_PART_NAME } from "../../contracts/transport/packages";
import type {
  PortableProjectExportTransportRequest,
  PortableProjectExportTransportResponse,
  PortableProjectImportTransportResponse,
} from "../../contracts/transport/packages";
import { SharedRestApiClient } from "../shared-rest-api-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((entry: unknown) => typeof entry === "string" && entry.length > 0)
  );
}

function requireSuccessfulBody<T>(result: {
  ok: boolean;
  body?: T;
  issue?: BrowserRuntimeIssue;
}): T {
  if (!result.ok) {
    const issue = result.issue;
    if (issue === undefined) {
      throw new TypeError("The REST client reported failure without a normalized issue.");
    }
    throw issue;
  }

  const body = result.body;
  if (body === undefined) {
    throw new TypeError("The REST client reported success without a response body.");
  }
  return body;
}

function parseExportResponse(
  value: unknown,
  requestedRevisionId: string,
): PortableProjectExportTransportResponse {
  if (!isRecord(value)) {
    throw new TypeError("The package export response must be an object.");
  }

  const packageId = value.package_id;
  const revisionId = value.revision_id;
  const suggestedFilename = value.suggested_filename;
  const mimeType = value.mime_type;

  if (
    typeof packageId !== "string" ||
    packageId.length === 0 ||
    typeof revisionId !== "string" ||
    revisionId !== requestedRevisionId ||
    typeof suggestedFilename !== "string" ||
    suggestedFilename.length === 0 ||
    mimeType !== "application/zip"
  ) {
    throw new TypeError("The package export response is incomplete or mismatched.");
  }

  return {
    package_id: packageId,
    revision_id: revisionId,
    suggested_filename: suggestedFilename,
    mime_type: mimeType,
  };
}

function parseImportResponse(
  value: unknown,
): PortableProjectImportTransportResponse {
  if (!isRecord(value)) {
    throw new TypeError("The package import response must be an object.");
  }

  const projectId = value.project_id;
  const revisionId = value.revision_id;
  const sourceIds = value.source_ids;

  if (
    typeof projectId !== "string" ||
    projectId.length === 0 ||
    typeof revisionId !== "string" ||
    revisionId.length === 0 ||
    !isNonEmptyStringArray(sourceIds)
  ) {
    throw new TypeError("The package import response is incomplete.");
  }

  return {
    project_id: projectId,
    revision_id: revisionId,
    source_ids: [...sourceIds],
  };
}

export class PortableProjectPackageInterface {
  private readonly exportsInFlight = new Map<
    string,
    Promise<PortableProjectExportTransportResponse>
  >();

  constructor(private readonly restClient: SharedRestApiClient) {}

  async import(file: File): Promise<PortableProjectImportTransportResponse> {
    const body = new FormData();
    body.append(PORTABLE_PROJECT_PACKAGE_IMPORT_FILE_PART_NAME, file);

    const result = await this.restClient.send<
      FormData,
      PortableProjectImportTransportResponse
    >({
      method: "POST",
      path: "/api/project-packages/import",
      body,
      responseType: "json",
    });

    return parseImportResponse(requireSuccessfulBody(result));
  }

  /**  Export the explicitly supplied saved revision, never a working composition. */
  export(
    projectId: string,
    revisionId: string,
  ): Promise<PortableProjectExportTransportResponse> {
    const key = JSON.stringify([projectId, revisionId]);
    const existing = this.exportsInFlight.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const pending = this.sendExport(projectId, revisionId);
    this.exportsInFlight.set(key, pending);

    void pending.then(
      () => {
        if (this.exportsInFlight.get(key) === pending) {
          this.exportsInFlight.delete(key);
        }
      },
      () => {
        if (this.exportsInFlight.get(key) === pending) {
          this.exportsInFlight.delete(key);
        }
      },
    );

    return pending;
  }

  private async sendExport(
    projectId: string,
    revisionId: string,
  ): Promise<PortableProjectExportTransportResponse> {
    const request: PortableProjectExportTransportRequest = {
      revision_id: revisionId,
    };

    const result = await this.restClient.send<
      PortableProjectExportTransportRequest,
      PortableProjectExportTransportResponse
    >({
      method: "POST",
      path: "/api/projects/{project_id}/packages",
      pathParams: { project_id: projectId },
      body: request,
      responseType: "json",
    });

    const response = requireSuccessfulBody(result);
    return parseExportResponse(response, revisionId);
  }

  packageDownload(packageId: string): Promise<{ body: Blob; headers: Headers }> {
    return this.restClient.getPortableProjectPackage(packageId);
  }

  /**  Offer only a confirmed ZIP response using the filename from the successful export result. */
  async handlePackageDownloadResponse(
    response: { body: Blob; headers: Headers },
    suggestedFilename: string,
  ): Promise<void> {
    if (response.headers.get("Content-Type") !== "application/zip") {
      throw new TypeError('Portable package response must have Content-Type "application/zip".');
    }

    if (response.headers.get("Content-Disposition") === null) {
      throw new TypeError("Portable package response must include Content-Disposition.");
    }

    if (suggestedFilename.length === 0) {
      throw new TypeError("A confirmed package filename is required for download.");
    }

    this.startBrowserDownload(response.body, suggestedFilename);
  }

  /**  The two declared response handlers share the same validation and download behavior. */
  handlePackageResponse(
    response: { body: Blob; headers: Headers },
    suggestedFilename: string,
  ): Promise<void> {
    return this.handlePackageDownloadResponse(response, suggestedFilename);
  }

  startBrowserDownload(bytes: Blob, filename: string): void {
    const objectUrl = URL.createObjectURL(bytes);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = sanitizeDownloadFilename(filename, "project.zip");
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();

    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

// 
