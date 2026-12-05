import {
  QueryObserver,
  type QueryClient,
} from "@tanstack/react-query";

import type { MediaAssetInterface } from "../../api/media/media-asset-interface";
import type {
  SourceMediaCollectionTransportResponse,
  SourceMediaTransportRow,
} from "../../contracts/transport/media";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  SourceMediaCollectionRuntimeProjection,
  SourceMediaLibraryItemProjection,
} from "../../state/browserState";

type SourceCollectionData = SourceMediaLibraryItemProjection[];

function sourceCollectionQueryKey(accountId: string) {
  return ["media", "source-collection", accountId] as const;
}

function compareSources(
  left: SourceMediaLibraryItemProjection,
  right: SourceMediaLibraryItemProjection,
): number {
  if (left.filename < right.filename) {
    return -1;
  }
  if (left.filename > right.filename) {
    return 1;
  }
  if (left.sourceId < right.sourceId) {
    return -1;
  }
  if (left.sourceId > right.sourceId) {
    return 1;
  }
  return 0;
}

function mapSourceRow(
  row: SourceMediaTransportRow,
): SourceMediaLibraryItemProjection {
  return {
    sourceId: row.source_id,
    filename: row.filename,
    kind: row.kind,
    metadata: row.metadata,
  };
}

function mapCollectionResponse(
  response: SourceMediaCollectionTransportResponse,
): SourceCollectionData {
  return response.sources.map(mapSourceRow).sort(compareSources);
}

function issueFrom(error: unknown): BrowserRuntimeIssue {
  if (error instanceof Error) {
    return { code: error.name, message: error.message };
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      code: error.code,
      message: error.message,
      ...("correlationId" in error && typeof error.correlationId === "string"
        ? { correlationId: error.correlationId }
        : {}),
      ...("requestId" in error && typeof error.requestId === "string"
        ? { requestId: error.requestId }
        : {}),
      ...("httpStatus" in error && typeof error.httpStatus === "number"
        ? { httpStatus: error.httpStatus }
        : {}),
    };
  }

  return {
    code: "source_collection_read_failed",
    message: "The source collection could not be loaded.",
  };
}

export class SourceMediaCollectionQuery {
  private readonly observers = new Map<
    string,
    QueryObserver<SourceCollectionData, unknown>
  >();

  constructor(
    private readonly mediaAssetInterface: MediaAssetInterface,
    private readonly queryClient: QueryClient,
  ) {}

  private observerFor(
    accountId: string,
  ): QueryObserver<SourceCollectionData, unknown> {
    const existing = this.observers.get(accountId);
    if (existing !== undefined) {
      return existing;
    }

    const observer = new QueryObserver<SourceCollectionData, unknown>(
      this.queryClient,
      {
        queryKey: sourceCollectionQueryKey(accountId),
        queryFn: async () => {
          const response = await this.mediaAssetInterface.sourceCollection();
          return mapCollectionResponse(response);
        },
      },
    );

    this.observers.set(accountId, observer);
    return observer;
  }

  private projectionFor(
    accountId: string,
    result: {
      data: SourceCollectionData | undefined;
      error: unknown;
      isError: boolean;
      isFetching: boolean;
    },
  ): SourceMediaCollectionRuntimeProjection {
    const issue = result.isError ? issueFrom(result.error) : undefined;
    if (result.data === undefined) {
      if (result.isFetching) {
        return {
          accountId,
          state: "loading",
          sources: [],
          ...(issue === undefined ? {} : { issue }),
        };
      }
      if (result.isError) {
        return {
          accountId,
          state: "unavailable",
          sources: [],
          ...(issue === undefined ? {} : { issue }),
        };
      }
      return { accountId, state: "unresolved", sources: [] };
    }

    const state = result.isFetching
      ? "refreshing"
      : result.isError
        ? "last_known"
        : "confirmed";

    return {
      accountId,
      state,
      sources: result.data,
      ...(issue === undefined ? {} : { issue }),
    };
  }

  // 
  subscribe(
    accountId: string,
    observer: (projection: SourceMediaCollectionRuntimeProjection) => void,
  ): () => void {
    return this.observerFor(accountId).subscribe((result) => {
      observer(this.projectionFor(accountId, result));
    });
  }

  // 
  async refetch(
    accountId: string,
  ): Promise<SourceMediaCollectionRuntimeProjection> {
    const result = await this.observerFor(accountId).refetch();
    return this.projectionFor(accountId, result);
  }
}

// 
