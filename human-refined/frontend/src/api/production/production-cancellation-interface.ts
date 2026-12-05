import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  POST_api_production_jobs_job_id_cancel,
  ProductionCancellationTransportResponse,
} from "../../contracts/transport/production";
import { ProductionJobState } from "../../types/domain";
import { SharedRestApiClient } from "../shared-rest-api-client";

type CancellationRoute = Pick<
  POST_api_production_jobs_job_id_cancel,
  "method" | "path" | "pathParams"
>;

function parseCancellationResponse(
  value: unknown,
): ProductionCancellationTransportResponse {
  if (
    typeof value !== "object" ||
    value === null ||
    !("job_id" in value) ||
    !("state" in value)
  ) {
    throw new TypeError("Cancellation response does not match its transport contract.");
  }

  const jobId = value.job_id;
  const state = Object.values(ProductionJobState).find(
    (candidate) => candidate === value.state,
  );

  if (typeof jobId !== "string" || state === undefined) {
    throw new TypeError("Cancellation response does not match its transport contract.");
  }

  return { job_id: jobId, state };
}

export class ProductionCancellationInterface {
  constructor(private readonly apiClient: SharedRestApiClient) {}

  async cancelProduction(
    jobId: string,
  ): Promise<ProductionCancellationTransportResponse> {
    const route: CancellationRoute = {
      method: "POST",
      path: "/api/production-jobs/{job_id}/cancel",
      pathParams: { job_id: jobId },
    };

    // Send a protected, bodyless cancellation request; the server remains the authority for eligibility and outcome.
    const outcome = await this.apiClient.send<
      void,
      ProductionCancellationTransportResponse
    >({
      method: route.method,
      path: route.path,
      pathParams: route.pathParams,
      responseType: "json",
    });

    if (!outcome.ok) {
      const issue: BrowserRuntimeIssue | undefined = outcome.issue;
      if (issue === undefined) {
        throw new TypeError("Failed cancellation response is missing its transport issue.");
      }
      throw issue;
    }

    const body: unknown = outcome.body;
    if (body === undefined) {
      throw new TypeError("Successful cancellation response is missing its body.");
    }

    const response = parseCancellationResponse(body);
    if (response.job_id !== jobId) {
      throw new TypeError("Cancellation response job_id does not match the request.");
    }

    return response;
  }
}

// 
