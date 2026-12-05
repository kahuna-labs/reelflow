import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { SourceWaveformTransportResponse } from "../../contracts/transport/media";
import type { MediaAssetInterface } from "../../api/media/media-asset-interface";

export class SourceWaveformQuery {
  constructor(private readonly mediaAssetInterface: MediaAssetInterface) {}

  subscribe(
    sourceId: string,
  ): UseQueryResult<SourceWaveformTransportResponse, BrowserRuntimeIssue> {
    return useQuery<SourceWaveformTransportResponse, BrowserRuntimeIssue>({
      queryKey: ["source-waveform", sourceId],
      queryFn: () => this.mediaAssetInterface.sourceWaveform(sourceId),
    });
  }

  handleObservedResult(
    sourceId: string,
    result: UseQueryResult<SourceWaveformTransportResponse, BrowserRuntimeIssue>,
  ): void {
    // 
    // Surfaces render the same query result returned by subscribe; only a fresh,
    // successful observation matching this source is eligible as current data.
    if (!result.isSuccess || !result.isFetchedAfterMount || result.isStale) {
      return;
    }

    if (result.data.source_id !== sourceId) {
      throw new TypeError(
        "Waveform response does not match the requested source.",
      );
    }
  }
}

/*  */
