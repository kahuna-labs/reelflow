import { useSyncExternalStore } from "react";
import type { AccountAccessInterface } from "../../api/account/account-access-interface";
import type { IAuthenticationIdentityProjectionBoundary } from "../../contracts/account";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  AccountIdentityReadTransportResponse,
  AuthenticatedAccountTransportResponse,
} from "../../contracts/transport/account";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../browserState";
import type { StoreApi } from "zustand/vanilla";

type DisplayIdentity = NonNullable<
  AuthenticatedAccountIdentityProjection["identity"]
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDisplayIdentity(value: unknown): value is DisplayIdentity {
  return (
    isRecord(value) &&
    typeof value.accountId === "string" &&
    typeof value.email === "string"
  );
}

function isIdentityProjection(
  value: unknown,
): value is AuthenticatedAccountIdentityProjection {
  return (
    isRecord(value) &&
    (value.state === AccountIdentityProjectionState.Unresolved ||
      value.state === AccountIdentityProjectionState.Authenticated ||
      value.state === AccountIdentityProjectionState.Unauthenticated) &&
    (value.identity === undefined || isDisplayIdentity(value.identity)) &&
    (value.lastKnownIdentity === undefined ||
      isDisplayIdentity(value.lastKnownIdentity))
  );
}

function isIdentityReadResponse(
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

function isAuthenticatedAccountResponse(
  value: unknown,
): value is AuthenticatedAccountTransportResponse {
  return (
    isRecord(value) &&
    typeof value.account_id === "string" &&
    typeof value.email === "string"
  );
}

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    typeof value.message === "string" &&
    (value.correlationId === undefined ||
      typeof value.correlationId === "string") &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.httpStatus === undefined || typeof value.httpStatus === "number")
  );
}

function sameIdentity(
  left: DisplayIdentity | undefined,
  right: DisplayIdentity | undefined,
): boolean {
  return (
    left === undefined
      ? right === undefined
      : right !== undefined &&
        left.accountId === right.accountId &&
        left.email === right.email
  );
}

function sameProjection(
  left: AuthenticatedAccountIdentityProjection,
  right: AuthenticatedAccountIdentityProjection,
): boolean {
  return (
    left.state === right.state &&
    sameIdentity(left.identity, right.identity) &&
    sameIdentity(left.lastKnownIdentity, right.lastKnownIdentity)
  );
}

export class AuthenticationIdentityProjectionBoundary
  implements IAuthenticationIdentityProjectionBoundary
{
  private identityReadSequence = 0;

  constructor(
    private readonly accountAccess: AccountAccessInterface,
    private readonly authSessionState: StoreApi<AuthenticatedAccountIdentityProjection>,
  ) {
    if (!isIdentityProjection(this.authSessionState.getState())) {
      throw new TypeError("The cached account identity projection is invalid.");
    }
  }

  getSnapshot = (): AuthenticatedAccountIdentityProjection => {
    const projection = this.authSessionState.getState();
    if (!isIdentityProjection(projection)) {
      throw new TypeError("The account identity projection is invalid.");
    }

    return projection;
  };

  subscribe = (onStoreChange: () => void): (() => void) =>
    this.authSessionState.subscribe(() => onStoreChange());

  useIdentityProjection(): AuthenticatedAccountIdentityProjection {
    return useSyncExternalStore(
      this.subscribe,
      this.getSnapshot,
      this.getSnapshot,
    );
  }

  // 
  async ResolveIdentityForAccountProjection(): Promise<AccountIdentityReadTransportResponse> {
    const requestSequence = ++this.identityReadSequence;
    this.markUnresolved();

    let result: AccountIdentityReadTransportResponse;
    try {
      result = await this.accountAccess.readIdentity();
    } catch (error: unknown) {
      if (requestSequence === this.identityReadSequence) {
        this.markUnresolved();
      }
      throw error;
    }

    if (requestSequence === this.identityReadSequence) {
      this.applyConfirmedIdentity(result);
    }
    return result;
  }

  applyConfirmedIdentity(result: AccountIdentityReadTransportResponse): void {
    if (!isIdentityReadResponse(result)) {
      throw new TypeError("The confirmed identity response is invalid.");
    }

    this.identityReadSequence += 1;
    if (result.state === "authenticated") {
      this.setAuthenticatedIdentity(result.account_id, result.email);
      return;
    }

    this.setUnauthenticated();
  }

  // 
  applyConfirmedResponse(response: AuthenticatedAccountTransportResponse): void {
    if (!isAuthenticatedAccountResponse(response)) {
      throw new TypeError("The confirmed sign-in response is invalid.");
    }

    this.identityReadSequence += 1;
    this.setAuthenticatedIdentity(response.account_id, response.email);
  }

  applyConfirmedIdentityResult(issue: BrowserRuntimeIssue): void;
  applyConfirmedIdentityResult(
    result: AuthenticatedAccountTransportResponse,
  ): void;
  applyConfirmedIdentityResult(
    result: AccountIdentityReadTransportResponse,
  ): void;
  // 
  applyConfirmedIdentityResult(
    result:
      | AccountIdentityReadTransportResponse
      | AuthenticatedAccountTransportResponse
      | BrowserRuntimeIssue,
  ): void {
    if (!isRecord(result)) {
      throw new TypeError("The identity projection result is invalid.");
    }

    if ("state" in result) {
      if (!isIdentityReadResponse(result)) {
        throw new TypeError("The confirmed identity response is invalid.");
      }

      this.applyConfirmedIdentity(result);
      return;
    }

    if ("account_id" in result || "email" in result) {
      if (!isAuthenticatedAccountResponse(result)) {
        throw new TypeError("The confirmed sign-in response is invalid.");
      }

      this.applyConfirmedResponse(result);
      return;
    }

    if (isBrowserRuntimeIssue(result)) {
      this.identityReadSequence += 1;
      this.markUnresolved();
      return;
    }

    throw new TypeError("The identity projection result is invalid.");
  }

  // 
  clearConfirmedIdentity(): void {
    this.identityReadSequence += 1;
    this.setUnauthenticated();
  }

  applyConfirmedLogoutResult(issue: BrowserRuntimeIssue): void;
  applyConfirmedLogoutResult(result: Record<string, never>): void;
  // 
  applyConfirmedLogoutResult(
    result: Record<string, never> | BrowserRuntimeIssue,
  ): void {
    if (isBrowserRuntimeIssue(result)) {
      return;
    }

    if (!isRecord(result) || Object.keys(result).length !== 0) {
      throw new TypeError("The confirmed logout response must be empty.");
    }

    this.identityReadSequence += 1;
    this.setUnauthenticated();
  }

  updateIdentityProjection(issue: BrowserRuntimeIssue): void;
  updateIdentityProjection(
    result: AccountIdentityReadTransportResponse,
  ): void;
  // 
  updateIdentityProjection(
    result: AccountIdentityReadTransportResponse | BrowserRuntimeIssue,
  ): void {
    if (isBrowserRuntimeIssue(result)) {
      this.identityReadSequence += 1;
      this.markUnresolved();
      return;
    }

    if (!isIdentityReadResponse(result)) {
      throw new TypeError("The identity projection result is invalid.");
    }

    this.applyConfirmedIdentity(result);
  }

  // 
  updateProjection(response: AccountIdentityReadTransportResponse): void {
    this.applyConfirmedIdentity(response);
  }

  private setAuthenticatedIdentity(accountId: string, email: string): void {
    const identity: DisplayIdentity = { accountId, email };
    this.commitProjection({
      state: AccountIdentityProjectionState.Authenticated,
      identity,
      lastKnownIdentity: identity,
    });
  }

  private setUnauthenticated(): void {
    const current = this.getSnapshot();
    const lastKnownIdentity = current.identity ?? current.lastKnownIdentity;

    this.commitProjection(
      lastKnownIdentity === undefined
        ? { state: AccountIdentityProjectionState.Unauthenticated }
        : {
            state: AccountIdentityProjectionState.Unauthenticated,
            lastKnownIdentity,
          },
    );
  }

  private markUnresolved(): void {
    const current = this.getSnapshot();
    const lastKnownIdentity = current.identity ?? current.lastKnownIdentity;

    this.commitProjection(
      lastKnownIdentity === undefined
        ? { state: AccountIdentityProjectionState.Unresolved }
        : {
            state: AccountIdentityProjectionState.Unresolved,
            lastKnownIdentity,
          },
    );
  }

  private commitProjection(
    next: AuthenticatedAccountIdentityProjection,
  ): void {
    const current = this.getSnapshot();
    if (sameProjection(current, next)) {
      return;
    }

    this.authSessionState.setState(next, true);
  }
}

// 
