import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { SOURCE_MEDIA_UPLOAD_FILE_PART_NAME } from "../../contracts/transport/media";
import type {
  SourceMediaCollectionTransportResponse,
  SourceMediaDeletionTransportResponse,
  SourceMediaPropertiesTransportResponse,
  SourceMediaUploadTransportResponse,
  SourceRepresentationType,
  SourceWaveformTransportResponse,
} from "../../contracts/transport/media";
import type { SharedRestApiClient } from "../shared-rest-api-client";

type MediaReadRequest = {
  method: "GET" | "DELETE" | "POST";
  path: string;
  pathParams?: Readonly<Record<string, string>>;
  queryParams?: URLSearchParams;
  body?: FormData;
  responseType: "json" | "blob";
  onUploadProgress?: (loaded: number, total: number) => void;
  onUploadComplete?: () => void;
};

export interface MediaUploadProgressCallbacks {
  onProgress?(progressPercent: number): void;
  onProcessing?(): void;
}

export class MediaAssetInterface {
  constructor(private readonly restClient: SharedRestApiClient) {}

  // The upload result is a server-confirmed ready row; the caller associates it with the original File.
  async upload(
    file: File,
    progressCallbacks: MediaUploadProgressCallbacks = {},
  ): Promise<SourceMediaUploadTransportResponse> {
    const body = new FormData();
    body.append(SOURCE_MEDIA_UPLOAD_FILE_PART_NAME, file, file.name);

    return this.request<SourceMediaUploadTransportResponse, FormData>({
      method: "POST",
      path: "/api/media/sources",
      body,
      responseType: "json",
      ...(progressCallbacks.onProgress === undefined
        ? {}
        : {
            onUploadProgress: (loaded: number, total: number) => {
              if (total > 0) {
                progressCallbacks.onProgress?.(
                  Math.min(100, Math.floor((loaded / total) * 100)),
                );
              }
            },
          }),
      ...(progressCallbacks.onProcessing === undefined
        ? {}
        : { onUploadComplete: progressCallbacks.onProcessing }),
    });
  }

  // 
  sourceCollection(): Promise<SourceMediaCollectionTransportResponse> {
    return this.request<SourceMediaCollectionTransportResponse>({
      method: "GET",
      path: "/api/media/sources",
      responseType: "json",
    });
  }

  // Called only after explicit confirmation; collection reconciliation remains with the caller.
  // 
  async deleteSource(
    sourceId: string,
  ): Promise<SourceMediaDeletionTransportResponse> {
    const response = await this.request<SourceMediaDeletionTransportResponse>({
      method: "DELETE",
      path: "/api/media/sources/{source_id}",
      pathParams: { source_id: sourceId },
      responseType: "json",
    });

    this.assertMatchingSourceId(sourceId, response.source_id);
    return response;
  }

  // Source inspection is a protected read and does not change composition or readiness.
  // 
  sourcePreview(sourceId: string, options?: { playback?: boolean }): Promise<Blob> {
    return this.request<Blob>({
      method: "GET",
      path: "/api/media/sources/{source_id}/preview",
      pathParams: { source_id: sourceId },
      ...(options?.playback ? { queryParams: new URLSearchParams({ playback: "1" }) } : {}),
      responseType: "blob",
    });
  }

  // 
  async sourceProperties(
    sourceId: string,
  ): Promise<SourceMediaPropertiesTransportResponse> {
    const response =
      await this.request<SourceMediaPropertiesTransportResponse>({
        method: "GET",
        path: "/api/media/sources/{source_id}/properties",
        pathParams: { source_id: sourceId },
        responseType: "json",
      });

    this.assertMatchingSourceId(sourceId, response.source_id);

    if (response.media_type !== response.metadata.kind) {
      throw new TypeError(
        "Source properties media_type does not match metadata.kind.",
      );
    }

    return response;
  }

  // 
  async sourceThumbnailOrWaveform(
    sourceId: string,
    representationType: SourceRepresentationType,
  ): Promise<{
    sourceId: string;
    representationType: SourceRepresentationType;
    content: Blob;
  }> {
    const content = await this.readRepresentation(
      sourceId,
      representationType,
    );

    return {
      sourceId,
      representationType,
      content,
    };
  }

  // The returned Blob is associated with the request identity, not an identity encoded in its body.
  readRepresentation(
    sourceId: string,
    representationType: SourceRepresentationType,
  ): Promise<Blob> {
    if (
      representationType !== "thumbnail" &&
      representationType !== "waveform"
    ) {
      throw new TypeError("Unsupported source representation type.");
    }

    return this.request<Blob>({
      method: "GET",
      path: "/api/media/sources/{source_id}/representations/{representation_type}",
      pathParams: {
        source_id: sourceId,
        representation_type: representationType,
      },
      responseType: "blob",
    });
  }

  // The returned Blob is associated with the requested source by this request context.
  // 
  async privateAudioSource(
    sourceId: string,
  ): Promise<{ sourceId: string; content: Blob }> {
    const content = await this.request<Blob>({
      method: "GET",
      path: "/api/media/sources/{source_id}/audio-preview",
      pathParams: { source_id: sourceId },
      responseType: "blob",
    });

    return { sourceId, content };
  }

  // 
  async sourceWaveform(
    sourceId: string,
  ): Promise<SourceWaveformTransportResponse> {
    const response = await this.request<SourceWaveformTransportResponse>({
      method: "GET",
      path: "/api/media/sources/{source_id}/waveform",
      pathParams: { source_id: sourceId },
      responseType: "json",
    });

    this.assertMatchingSourceId(sourceId, response.source_id);

    if (response.representation_type !== "waveform") {
      throw new TypeError(
        'Source waveform response must have representation_type "waveform".',
      );
    }

    return response;
  }

  // Preserve body correlationId separately from the transport requestId header.
  // 
  handleMediaErrorResponse(issue: BrowserRuntimeIssue): BrowserRuntimeIssue {
    let message: string;

    switch (issue.httpStatus) {
      case 401:
        message = "Your session has expired. Sign in and try again.";
        break;
      case 403:
      case 404:
        message =
          "This source is unavailable or you do not have permission to access it.";
        break;
      case 409:
        message = "This source cannot be deleted while it is still referenced.";
        break;
      case 413:
        message = "This file exceeds the 50 MiB upload limit.";
        break;
      case 422:
        message = "This file is invalid, corrupt, or unsupported.";
        break;
      case 429:
        message =
          "Your account has reached the committed source-storage quota.";
        break;
      default:
        message =
          issue.httpStatus !== undefined && issue.httpStatus >= 500
            ? "The media service is temporarily unavailable. Try again."
            : "The media request could not be completed.";
    }

    return {
      code: issue.code,
      message,
      ...(issue.correlationId === undefined
        ? {}
        : { correlationId: issue.correlationId }),
      ...(issue.requestId === undefined ? {} : { requestId: issue.requestId }),
      ...(issue.httpStatus === undefined
        ? {}
        : { httpStatus: issue.httpStatus }),
    };
  }

  private async request<TResponse, TRequestBody = void>(
    request: Omit<MediaReadRequest, "body"> & { body?: TRequestBody },
  ): Promise<TResponse> {
    const outcome = await this.restClient.send<TRequestBody, TResponse>(request);

    if (!outcome.ok) {
      const transportIssue = outcome.issue;
      if (transportIssue === undefined) {
        throw new TypeError(
          "SharedRestApiClient returned a failed media request without an issue.",
        );
      }

      const issue: BrowserRuntimeIssue =
        outcome.requestId === undefined
          ? transportIssue
          : { ...transportIssue, requestId: outcome.requestId };

      throw this.handleMediaErrorResponse(issue);
    }

    const response = outcome.body;
    if (response === undefined) {
      throw new TypeError(
        "SharedRestApiClient returned a successful media request without a response body.",
      );
    }

    return response;
  }

  private assertMatchingSourceId(
    requestedSourceId: string,
    responseSourceId: string,
  ): void {
    if (responseSourceId !== requestedSourceId) {
      throw new TypeError(
        "Media response source_id does not match the requested source.",
      );
    }
  }
}

// 
