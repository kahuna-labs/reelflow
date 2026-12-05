import type {
  BrowserRuntimeIssue,
  HttpErrorTransportBody,
} from "../contracts/httpTransport";

export class SharedRestResponseInterpreter {
  private readonly requestIdsByResponse = new WeakMap<Response, string>();

  async interpretResponseOutcome(
    response: Response,
  ): Promise<{ response: Response; issue?: BrowserRuntimeIssue }> {
    this.captureRequestCorrelation(response);

    if (response.ok) {
      return { response };
    }

    const requestId = this.requestIdsByResponse.get(response);
    let errorBody: unknown;
    try {
      errorBody = await response.clone().json();
    } catch {
      return {
        response,
        issue: this.invalidErrorBodyIssue(response, undefined, requestId),
      };
    }

    try {
      const normalizedBody = this.requireHttpErrorTransportBody(errorBody);
      const issue: BrowserRuntimeIssue = {
        code: normalizedBody.code,
        message: normalizedBody.message,
        correlationId: normalizedBody.correlationId,
        httpStatus: response.status,
      };

      if (requestId !== undefined) {
        issue.requestId = requestId;
      }

      return { response, issue };
    } catch {
      return {
        response,
        issue: this.invalidErrorBodyIssue(response, errorBody, requestId),
      };
    }
  }

  private invalidErrorBodyIssue(
    response: Response,
    value: unknown,
    requestId: string | undefined,
  ): BrowserRuntimeIssue {
    const body =
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;

    return {
      code:
        typeof body?.code === "string"
          ? body.code
          : "invalid_http_error_response",
      message:
        typeof body?.message === "string"
          ? body.message
          : "The server returned an invalid error response.",
      ...(typeof body?.correlationId === "string"
        ? { correlationId: body.correlationId }
        : {}),
      httpStatus: response.status,
      ...(requestId === undefined ? {} : { requestId }),
    };
  }

  captureRequestCorrelation(response: Response): void {
    // 
    const requestId = response.headers.get("X-Request-ID");

    if (requestId === null) {
      this.requestIdsByResponse.delete(response);
      return;
    }

    // Response-scoped storage keeps concurrent requests' correlation IDs separate.
    this.requestIdsByResponse.set(response, requestId);
  }

  private requireHttpErrorTransportBody(
    value: unknown,
  ): HttpErrorTransportBody {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new TypeError("HTTP error response body must be an object.");
    }

    const body = value as Record<string, unknown>;
    const code = body.code;
    const message = body.message;
    const correlationId = body.correlationId;

    if (
      typeof code !== "string" ||
      typeof message !== "string" ||
      typeof correlationId !== "string"
    ) {
      throw new TypeError(
        "HTTP error response body must contain string code, message, and correlationId fields.",
      );
    }

    return { code, message, correlationId };
  }
}
