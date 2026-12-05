import type { BrowserRuntimeIssue } from "../contracts/httpTransport";
import type {
  ProductionJobSubmissionTransportRequest,
  ProductionJobTransportProjection,
} from "../contracts/transport/production";
import type {
  ProjectRevisionIdentityTransportResponse,
  ProjectRevisionSaveTransportRequest,
} from "../contracts/transport/projects";
import type { SourceMediaUploadTransportResponse } from "../contracts/transport/media";
import type { RuntimeConfig } from "../config/runtimeConfig";
import { SharedRestResponseInterpreter } from "./shared-rest-response-interpreter";

type DispatchOutcome =
  | { response: Response }
  | { issue: BrowserRuntimeIssue };

export class SharedRestApiClient {
  private readonly apiOrigin: string;
  private authenticationRequiredHandler: (() => void) | null = null;

  constructor(
    runtimeConfig: RuntimeConfig,
    private readonly responseInterpreter = new SharedRestResponseInterpreter(),
  ) {
    this.apiOrigin = runtimeConfig.application.api_origin;
  }

  setAuthenticationRequiredHandler(handler: (() => void) | null): void {
    this.authenticationRequiredHandler = handler;
  }

  // 
  send(request: {
    method: "POST";
    path: "/api/media/sources";
    body: FormData;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }): Promise<{
    ok: boolean;
    body?: SourceMediaUploadTransportResponse;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }>;

  // 
  send(request: {
    method: "POST";
    path: `/api/projects/${string}/revisions`;
    body: ProjectRevisionSaveTransportRequest;
  }): Promise<{
    ok: boolean;
    body?: ProjectRevisionIdentityTransportResponse;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }>;

  // 
  send(request: {
    method: "POST";
    path: "/api/production-jobs";
    body: ProductionJobSubmissionTransportRequest;
    headers?: Readonly<Record<"Idempotency-Key", string>>;
  }): Promise<{
    ok: boolean;
    body?: ProductionJobTransportProjection;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }>;

  send<TRequestBody = void, TResponse = unknown>(request: {
    method: string;
    path: string;
    pathParams?: Readonly<Record<string, string>>;
    queryParams?: URLSearchParams;
    headers?: Readonly<Record<string, string>>;
    body?: TRequestBody;
    responseType?: string;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }): Promise<{
    ok: boolean;
    body?: TResponse;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }>;

  send<TRequestBody = void, TResponse = unknown>(request: {
    method: string;
    path: string;
    pathParams?: Readonly<Record<string, string>>;
    queryParams?: URLSearchParams;
    headers?: Readonly<Record<string, string>>;
    body?: TRequestBody;
    responseType?: string;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }): Promise<{
    ok: boolean;
    body?: TResponse;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }> {
    return this.request<TRequestBody, TResponse>(request);
  }

  async request<TRequestBody = void, TResponse = unknown>(request: {
    method: string;
    path: string;
    pathParams?: Readonly<Record<string, string>>;
    queryParams?: URLSearchParams;
    headers?: Readonly<Record<string, string>>;
    body?: TRequestBody;
    responseType?: string;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }): Promise<{
    ok: boolean;
    body?: TResponse;
    issue?: BrowserRuntimeIssue;
    requestId?: string;
  }> {
    const dispatchOutcome = await this.dispatch(request);
    if ("issue" in dispatchOutcome) {
      return { ok: false, issue: dispatchOutcome.issue };
    }

    const response = dispatchOutcome.response;
    const requestId = response.headers.get("X-Request-ID");
    let outcome: Awaited<
      ReturnType<SharedRestResponseInterpreter["interpretResponseOutcome"]>
    >;
    try {
      outcome = await this.responseInterpreter.interpretResponseOutcome(response);
    } catch {
      return this.responseFailure(
        response,
        "response_interpretation_failed",
        "The server response could not be interpreted.",
        requestId,
      );
    }

    // 
    if (outcome.issue !== undefined) {
      this.observeSessionExpiry(request.method, request.path, outcome.issue);

      if (requestId === null) {
        return { ok: false, issue: outcome.issue };
      }

      return { ok: false, issue: outcome.issue, requestId };
    }

    // 
    // 
    // 
    let body: TResponse;
    try {
      body = await this.decodeResponse<TResponse>(
        outcome.response,
        request.responseType,
      );
    } catch {
      return this.responseFailure(
        response,
        "response_decoding_failed",
        "The server response body could not be read.",
        requestId,
      );
    }

    if (body === undefined) {
      return requestId === null
        ? { ok: true }
        : { ok: true, requestId };
    }

    return requestId === null
      ? { ok: true, body }
      : { ok: true, body, requestId };
  }

  private requiresFreshSession(method: string, path: string): boolean {
    const methodUpper = method.toUpperCase();
    return !(
      (methodUpper === "POST" &&
        (path === "/api/accounts" || path === "/api/sessions")) ||
      (methodUpper === "GET" &&
        (path === "/api/session/identity" ||
          path === "/api/production/readiness"))
    );
  }

  private observeSessionExpiry(
    method: string,
    path: string,
    issue: BrowserRuntimeIssue,
  ): void {
    if (
      issue.httpStatus === 401 &&
      this.authenticationRequiredHandler !== null &&
      this.requiresFreshSession(method, path)
    ) {
      this.authenticationRequiredHandler();
    }
  }

  async handleResponse<T>(response: Response): Promise<T> {
    const outcome =
      await this.responseInterpreter.interpretResponseOutcome(response);

    // 
    if (outcome.issue !== undefined) {
      throw outcome.issue;
    }

    return this.decodeResponse<T>(outcome.response);
  }

  interpretResponse<T>(response: Response): Promise<T> {
    return this.handleResponse<T>(response);
  }

  async getPortableProjectPackage(packageId: string): Promise<{
    body: Blob;
    headers: Headers;
  }> {
    const dispatchOutcome = await this.dispatch({
      method: "GET",
      path: "/api/project-packages/{package_id}",
      pathParams: { package_id: packageId },
    });

    if ("issue" in dispatchOutcome) {
      throw dispatchOutcome.issue;
    }

    const outcome =
      await this.responseInterpreter.interpretResponseOutcome(
        dispatchOutcome.response,
      );
    if (outcome.issue !== undefined) {
      this.observeSessionExpiry(
        "GET",
        "/api/project-packages/{package_id}",
        outcome.issue,
      );
      throw outcome.issue;
    }

    return {
      body: await outcome.response.blob(),
      headers: outcome.response.headers,
    };
  }

  // 
  async get(jobId: string): Promise<{
    body: Blob;
    headers: {
      "Content-Type": "video/mp4";
      "Content-Disposition": string;
    };
  }> {
    const dispatchOutcome = await this.dispatch({
      method: "GET",
      path: "/api/production-jobs/{job_id}/artifact",
      pathParams: { job_id: jobId },
    });
    if ("issue" in dispatchOutcome) {
      throw dispatchOutcome.issue;
    }

    const outcome =
      await this.responseInterpreter.interpretResponseOutcome(
        dispatchOutcome.response,
      );

    if (outcome.issue !== undefined) {
      this.observeSessionExpiry(
        "GET",
        "/api/production-jobs/{job_id}/artifact",
        outcome.issue,
      );
      throw outcome.issue;
    }

    const contentType = outcome.response.headers.get("Content-Type");
    if (contentType !== "video/mp4") {
      throw new TypeError(
        'Production artifact response must have Content-Type "video/mp4".',
      );
    }

    const contentDisposition =
      outcome.response.headers.get("Content-Disposition");
    if (contentDisposition === null) {
      throw new TypeError(
        "Production artifact response must include Content-Disposition.",
      );
    }

    const body = await outcome.response.blob();

    return {
      body,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Disposition": contentDisposition,
      },
    };
  }

  private async dispatch(request: {
    method: string;
    path: string;
    pathParams?: Readonly<Record<string, string>>;
    queryParams?: URLSearchParams;
    headers?: Readonly<Record<string, string>>;
    body?: unknown;
    onUploadProgress?: (loaded: number, total: number) => void;
    onUploadComplete?: () => void;
  }): Promise<DispatchOutcome> {
    const url = this.buildUrl(
      request.path,
      request.pathParams,
      request.queryParams,
    );
    const headers = new Headers(request.headers);
    const init: RequestInit = {
      method: request.method,
      credentials: "include",
      headers,
    };

    if (request.body !== undefined) {
      init.body = this.serializeBody(request.body, headers);
    }

    try {
      if (
        request.onUploadProgress !== undefined ||
        request.onUploadComplete !== undefined
      ) {
        if (!(init.body instanceof FormData)) {
          return {
            issue: {
              code: "transport_request_failed",
              message: "Upload progress requires a multipart form request.",
            },
          };
        }

        return await this.dispatchFormDataWithProgress(
          url,
          request.method,
          init.body,
          headers,
          request.onUploadProgress,
          request.onUploadComplete,
        );
      }

      return { response: await fetch(url, init) };
    } catch {
      return {
        issue: {
          code: "transport_request_failed",
          message: "The request could not be completed.",
        },
      };
    }
  }

  private dispatchFormDataWithProgress(
    url: URL,
    method: string,
    body: FormData,
    headers: Headers,
    onUploadProgress?: (loaded: number, total: number) => void,
    onUploadComplete?: () => void,
  ): Promise<DispatchOutcome> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      let uploadCompleted = false;
      const markUploadComplete = (): void => {
        if (uploadCompleted) return;
        uploadCompleted = true;
        onUploadComplete?.();
      };

      xhr.withCredentials = true;
      xhr.open(method, url.toString(), true);
      headers.forEach((value, name) => xhr.setRequestHeader(name, value));
      xhr.upload.onprogress = (event): void => {
        if (event.lengthComputable) {
          onUploadProgress?.(event.loaded, event.total);
        }
      };
      xhr.upload.onload = markUploadComplete;
      xhr.onload = (): void => {
        if (xhr.status < 200) {
          resolve({
            issue: {
              code: "transport_request_failed",
              message: "The request could not be completed.",
            },
          });
          return;
        }
        markUploadComplete();

        const responseHeaders = new Headers();
        for (const line of xhr.getAllResponseHeaders().split(/\r?\n/)) {
          const separator = line.indexOf(":");
          if (separator > 0) {
            responseHeaders.append(
              line.slice(0, separator).trim(),
              line.slice(separator + 1).trim(),
            );
          }
        }
        const emptyBodyStatus =
          xhr.status === 204 || xhr.status === 205 || xhr.status === 304;
        resolve({
          response: new Response(
            emptyBodyStatus ? null : xhr.responseText,
            {
              status: xhr.status,
              statusText: xhr.statusText,
              headers: responseHeaders,
            },
          ),
        });
      };
      xhr.onerror = xhr.ontimeout = xhr.onabort = (): void => {
        resolve({
          issue: {
            code: "transport_request_failed",
            message: "The request could not be completed.",
          },
        });
      };
      xhr.send(body);
    });
  }

  private buildUrl(
    pathTemplate: string,
    pathParams?: Readonly<Record<string, string>>,
    queryParams?: URLSearchParams,
  ): URL {
    const path = pathTemplate.replace(
      /\{([^}]+)\}|:([A-Za-z_][A-Za-z0-9_]*)/g,
      (_match: string, braceName: string | undefined, colonName: string | undefined) => {
        const parameterName = braceName ?? colonName;
        if (parameterName === undefined) {
          throw new TypeError(`Invalid route parameter in "${pathTemplate}".`);
        }
        const parameterValue = pathParams?.[parameterName];

        if (parameterValue === undefined) {
          throw new TypeError(
            `Missing route parameter "${parameterName}" for "${pathTemplate}".`,
          );
        }

        return encodeURIComponent(parameterValue);
      },
    );

    const url = new URL(path, this.apiOrigin);
    queryParams?.forEach((value, key) => {
      url.searchParams.append(key, value);
    });

    return url;
  }

  private serializeBody(body: unknown, headers: Headers): BodyInit {
    if (body instanceof FormData) {
      // Let the browser supply the multipart boundary.
      headers.delete("Content-Type");
      return body;
    }

    if (
      body instanceof Blob ||
      body instanceof URLSearchParams ||
      typeof body === "string"
    ) {
      return body;
    }

    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const serializedBody = JSON.stringify(body);
    if (serializedBody === undefined) {
      throw new TypeError("Request body cannot be serialized as JSON.");
    }

    return serializedBody;
  }

  private async decodeResponse<T>(
    response: Response,
    responseType?: string,
  ): Promise<T> {
    if (responseType === "void") {
      return undefined as T;
    }

    if (responseType === "blob") {
      return (await response.blob()) as T;
    }

    if (responseType === "text") {
      return (await response.text()) as T;
    }

    if (responseType === "arrayBuffer") {
      return (await response.arrayBuffer()) as T;
    }

    const contentType = response.headers.get("Content-Type") ?? "";
    if (responseType === "json" || contentType.includes("json")) {
      const text = await response.text();
      if (text.length === 0) {
        return undefined as T;
      }
      return JSON.parse(text) as T;
    }

    return (await response.blob()) as T;
  }

  private responseFailure(
    response: Response,
    code: string,
    message: string,
    requestId: string | null,
  ): {
    ok: false;
    issue: BrowserRuntimeIssue;
    requestId?: string;
  } {
    const issue: BrowserRuntimeIssue = {
      code,
      message,
      httpStatus: response.status,
      ...(requestId === null ? {} : { requestId }),
    };

    return requestId === null
      ? { ok: false, issue }
      : { ok: false, issue, requestId };
  }
}

// 
