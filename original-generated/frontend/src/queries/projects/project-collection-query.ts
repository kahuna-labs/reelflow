import {
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  IProjectCollectionQuery,
} from "../../contracts/library";
import type {
  PersonalProjectCollectionTransportResponse,
  PersonalProjectTransportRow,
} from "../../contracts/transport/projects";
import type {
  PersonalProjectCollectionRuntimeProjection,
  PersonalProjectLibraryItemProjection,
} from "../../state/browserState";
import type { ProjectFrameRate } from "../../types/domain";
import { ProjectLibraryInterface } from "../../api/projects/project-library-interface";

export class ProjectCollectionQuery implements IProjectCollectionQuery {
  constructor(
    private readonly queryClient: QueryClient,
    private readonly projectLibraryInterface: ProjectLibraryInterface,
  ) {}

  subscribe(
    accountId: string,
    observer: (projection: PersonalProjectCollectionRuntimeProjection) => void,
  ): () => void {
    // 
    const queryObserver = this.createObserver(accountId);
    const notify = (
      result: ReturnType<typeof queryObserver.getCurrentResult>,
    ): void => {
      observer(this.toProjection(accountId, result));
    };

    const unsubscribe = queryObserver.subscribe(notify);
    notify(queryObserver.getCurrentResult());
    return unsubscribe;
  }

  async refetch(
    accountId: string,
  ): Promise<PersonalProjectCollectionTransportResponse> {
    // 
    const result = await this.createObserver(accountId).refetch({
      throwOnError: true,
    });

    if (result.status === "error") {
      throw result.error;
    }

    if (result.status !== "success" || result.data === undefined) {
      throw new TypeError(
        "A successful project collection refetch must include its response body.",
      );
    }

    return result.data;
  }

  private createObserver(
    accountId: string,
  ): QueryObserver<PersonalProjectCollectionTransportResponse, BrowserRuntimeIssue> {
    return new QueryObserver<
      PersonalProjectCollectionTransportResponse,
      BrowserRuntimeIssue,
      PersonalProjectCollectionTransportResponse,
      PersonalProjectCollectionTransportResponse,
      QueryKey
    >(this.queryClient, {
      queryKey: ["project-collection", accountId],
      queryFn: () => this.projectLibraryInterface.projectCollection(),
    });
  }

  private toProjection(
    accountId: string,
    result: ReturnType<
      QueryObserver<PersonalProjectCollectionTransportResponse, BrowserRuntimeIssue>["getCurrentResult"]
    >,
  ): PersonalProjectCollectionRuntimeProjection {
    // 
    if (result.isError) {
      return {
        accountId,
        state: result.data === undefined ? "unavailable" : "last_known",
        projects:
          result.data === undefined
            ? []
            : result.data.projects.map((row) => this.toLibraryItem(row)),
      };
    }

    if (result.data !== undefined) {
      return {
        accountId,
        state: result.isFetching ? "refreshing" : "confirmed",
        projects: result.data.projects.map((row) => this.toLibraryItem(row)),
      };
    }

    return {
      accountId,
      state: result.isFetching
        ? "loading"
        : result.isPending
          ? "unresolved"
          : "unavailable",
      projects: [],
    };
  }

  private toLibraryItem(
    row: PersonalProjectTransportRow,
  ): PersonalProjectLibraryItemProjection {
    const frameRate: ProjectFrameRate = row.frame_rate;

    return {
      projectId: row.project_id,
      name: row.name,
      modifiedAtUtc: row.modified_at_utc,
      durationSeconds: row.duration_seconds,
      resolution: row.resolution,
      frameRate,
      ...(row.preview_thumbnail_url === undefined
        ? {}
        : { previewThumbnailUrl: row.preview_thumbnail_url }),
    };
  }
}

// 
