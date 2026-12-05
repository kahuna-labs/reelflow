import type { IAccountAccessInterface } from "../../contracts/account";
import type {
  AccountIdentityReadTransportResponse,
  AccountRegistrationTransportRequest,
  AccountRegistrationTransportResponse,
  AccountSignInTransportRequest,
  AuthenticatedAccountTransportResponse,
} from "../../contracts/transport/account";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import { SharedRestApiClient } from "../shared-rest-api-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAccountRegistrationResponse(
  value: unknown,
): value is AccountRegistrationTransportResponse {
  return isRecord(value) && typeof value.account_id === "string";
}

function isAuthenticatedAccountResponse(
  value: unknown,
): value is AuthenticatedAccountTransportResponse {
  return (
    isRecord(value) &&
    typeof value.account_id === "string" &&
    typeof value.email === "string"
  );
}

function isAccountIdentityReadResponse(
  value: unknown,
): value is AccountIdentityReadTransportResponse {
  if (!isRecord(value)) {
    return false;
  }

  if (value.state === "unauthenticated") {
    return true;
  }

  return (
    value.state === "authenticated" &&
    typeof value.account_id === "string" &&
    typeof value.email === "string"
  );
}

function isEmptyObject(value: unknown): value is Record<string, never> {
  return isRecord(value) && Object.keys(value).length === 0;
}

export class AccountAccessInterface implements IAccountAccessInterface {
  constructor(private readonly restClient: SharedRestApiClient) {}

  // 
  async register(
    email: string,
    password: string,
  ): Promise<AccountRegistrationTransportResponse> {
    const request: AccountRegistrationTransportRequest = { email, password };
    const outcome = await this.restClient.request<
      AccountRegistrationTransportRequest,
      AccountRegistrationTransportResponse
    >({
      method: "POST",
      path: "/api/accounts",
      body: request,
      responseType: "json",
    });

    return this.requireConfirmedResponse(
      outcome,
      isAccountRegistrationResponse,
      "Account registration",
    );
  }

  // 
  async signIn(
    email: string,
    password: string,
  ): Promise<AuthenticatedAccountTransportResponse> {
    const request: AccountSignInTransportRequest = { email, password };
    const outcome = await this.restClient.request<
      AccountSignInTransportRequest,
      AuthenticatedAccountTransportResponse
    >({
      method: "POST",
      path: "/api/sessions",
      body: request,
      responseType: "json",
    });

    return this.requireConfirmedResponse(
      outcome,
      isAuthenticatedAccountResponse,
      "Sign-in",
    );
  }

  // 
  async signOut(): Promise<Record<string, never>> {
    const outcome = await this.restClient.request<void, Record<string, never>>({
      method: "POST",
      path: "/api/session/logout",
      responseType: "json",
    });

    return this.requireConfirmedResponse(
      outcome,
      isEmptyObject,
      "Sign-out",
    );
  }

  // 
  async readIdentity(): Promise<AccountIdentityReadTransportResponse> {
    const outcome = await this.restClient.request<
      void,
      AccountIdentityReadTransportResponse
    >({
      method: "GET",
      path: "/api/session/identity",
      responseType: "json",
    });

    return this.requireConfirmedResponse(
      outcome,
      isAccountIdentityReadResponse,
      "Identity read",
    );
  }

  private requireConfirmedResponse<T>(
    outcome: {
      ok: boolean;
      body?: T;
      issue?: BrowserRuntimeIssue;
      requestId?: string;
    },
    isResponse: (value: unknown) => value is T,
    operation: string,
  ): T {
    if (!outcome.ok) {
      const issue = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(`${operation} failed without a transport issue.`);
      }

      // Keep the server request ID as transport metadata, separate from body correlationId.
      if (outcome.requestId !== undefined) {
        throw { ...issue, requestId: outcome.requestId } satisfies BrowserRuntimeIssue;
      }

      throw issue;
    }

    if (outcome.issue !== undefined) {
      throw new TypeError(`${operation} returned both success and a transport issue.`);
    }

    const body: unknown = outcome.body;
    if (body === undefined) {
      throw new TypeError(`${operation} succeeded without a response body.`);
    }

    if (!isResponse(body)) {
      throw new TypeError(`${operation} returned an invalid response body.`);
    }

    return body;
  }
}

// 
