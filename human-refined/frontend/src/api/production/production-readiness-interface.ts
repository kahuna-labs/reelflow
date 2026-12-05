import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { SharedRestApiClient } from "../shared-rest-api-client";

function isEmptyObject(value: unknown): value is Record<string, never> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

export class ProductionReadinessInterface {
  constructor(private readonly restClient: SharedRestApiClient) {}

  async read(): Promise<Record<string, never>> {
    const outcome = await this.restClient.request<void, Record<string, never>>({
      method: "GET",
      path: "/api/production/readiness",
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        const fallbackIssue: BrowserRuntimeIssue = {
          code: "production_readiness_request_failed",
          message: "The production-readiness request could not be completed.",
          ...(outcome.requestId === undefined
            ? {}
            : { requestId: outcome.requestId }),
        };
        throw fallbackIssue;
      }

      if (issue.requestId === undefined && outcome.requestId !== undefined) {
        throw { ...issue, requestId: outcome.requestId } satisfies BrowserRuntimeIssue;
      }

      throw issue;
    }

    const responseBody: unknown = outcome.body;
    if (responseBody === undefined) {
      // The readiness boundary declares an empty response object and no fields.
      return {};
    }

    if (!isEmptyObject(responseBody)) {
      throw new TypeError(
        "The production-readiness response must match the declared empty object.",
      );
    }

    // Return only the declared readiness response; do not infer eligibility or job acceptance.
    return responseBody;
  }
}
