import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { createStore } from "zustand/vanilla";

import { AccountAccessInterface } from "../frontend/src/api/account/account-access-interface.ts";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client.ts";
import type { RuntimeConfig } from "../frontend/src/config/runtimeConfig.ts";
import type { BrowserRuntimeIssue } from "../frontend/src/contracts/httpTransport.ts";
import type { AccountIdentityReadTransportResponse } from "../frontend/src/contracts/transport/account.ts";
import {
  AuthenticationIdentityProjectionBoundary,
} from "../frontend/src/state/authentication/authentication-identity-projection-boundary.ts";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../frontend/src/state/browserState.ts";

test("failed identity and logout requests preserve only confirmed browser identity", async () => {
  const closedPortProbe = createServer();
  await new Promise<void>((resolve, reject) => {
    closedPortProbe.once("error", reject);
    closedPortProbe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = closedPortProbe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((resolve, reject) => {
    closedPortProbe.close((error) => (error ? reject(error) : resolve()));
  });

  const config: RuntimeConfig = {
    application: {
      origin: "http://127.0.0.1:5173",
      api_origin: `http://127.0.0.1:${address.port}`,
      listen_host: "127.0.0.1",
      listen_port: 4174,
    },
    sqlite: { file: "/unused/account-projection-test.sqlite" },
    private_storage: {
      source_and_package_root: "/unused/private",
      production_artifact_root: "/unused/production",
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  const accountAccess = new AccountAccessInterface(new SharedRestApiClient(config));
  const authSessionState = createStore<AuthenticatedAccountIdentityProjection>(
    () => ({ state: AccountIdentityProjectionState.Unresolved }),
  );
  const boundary = new AuthenticationIdentityProjectionBoundary(
    accountAccess,
    authSessionState,
  );
  const confirmedIdentity = {
    accountId: "account-confirmed",
    email: "creator@example.test",
  };

  boundary.applyConfirmedIdentityResult({
    account_id: confirmedIdentity.accountId,
    email: confirmedIdentity.email,
  });
  await assert.rejects(
    boundary.ResolveIdentityForAccountProjection(),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "transport_request_failed",
  );
  assert.deepEqual(boundary.getSnapshot(), {
    state: AccountIdentityProjectionState.Unresolved,
    lastKnownIdentity: confirmedIdentity,
  });

  boundary.applyConfirmedIdentityResult({
    account_id: confirmedIdentity.accountId,
    email: confirmedIdentity.email,
  });
  let logoutIssue: BrowserRuntimeIssue | undefined;
  await assert.rejects(accountAccess.signOut(), (error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      "message" in error &&
      error.code === "transport_request_failed" &&
      typeof error.message === "string"
    ) {
      logoutIssue = error as BrowserRuntimeIssue;
      return true;
    }
    return false;
  });
  assert.ok(logoutIssue);
  boundary.applyConfirmedLogoutResult(logoutIssue);
  assert.deepEqual(boundary.getSnapshot(), {
    state: AccountIdentityProjectionState.Authenticated,
    identity: confirmedIdentity,
    lastKnownIdentity: confirmedIdentity,
  });
});

test("late identity reads cannot replace newer confirmed sign-in or sign-out results", async () => {
  let settleIdentityRead!: (result: AccountIdentityReadTransportResponse) => void;
  const accountAccess = {
    readIdentity: () =>
      new Promise<AccountIdentityReadTransportResponse>((resolve) => {
        settleIdentityRead = resolve;
      }),
  } as unknown as AccountAccessInterface;
  const authSessionState = createStore<AuthenticatedAccountIdentityProjection>(
    () => ({ state: AccountIdentityProjectionState.Unresolved }),
  );
  const boundary = new AuthenticationIdentityProjectionBoundary(
    accountAccess,
    authSessionState,
  );

  const pendingReadBeforeSignIn = boundary.ResolveIdentityForAccountProjection();
  boundary.applyConfirmedIdentityResult({
    account_id: "newer-sign-in-account",
    email: "newer@example.test",
  });
  settleIdentityRead({ state: "unauthenticated" });
  await pendingReadBeforeSignIn;
  assert.deepEqual(boundary.getSnapshot(), {
    state: AccountIdentityProjectionState.Authenticated,
    identity: { accountId: "newer-sign-in-account", email: "newer@example.test" },
    lastKnownIdentity: { accountId: "newer-sign-in-account", email: "newer@example.test" },
  });

  const pendingReadBeforeSignOut = boundary.ResolveIdentityForAccountProjection();
  boundary.applyConfirmedLogoutResult({});
  settleIdentityRead({
    state: "authenticated",
    account_id: "newer-sign-in-account",
    email: "newer@example.test",
  });
  await pendingReadBeforeSignOut;
  assert.deepEqual(boundary.getSnapshot(), {
    state: AccountIdentityProjectionState.Unauthenticated,
    lastKnownIdentity: { accountId: "newer-sign-in-account", email: "newer@example.test" },
  });
});
