import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook";
import { PersonalAccountRegistrationController } from "../backend/src/api/accounts/personal-account-registration-controller";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager";
import type { RuntimeConfig } from "../backend/src/config/runtimeConfig";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard";

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

test("UC-5 registers, signs in, resolves identity and durably signs out", async (t) => {
  // SQLite and Fastify below are real application components. A temporary database
  // keeps this verification isolated; unrelated API route partners are placeholders
  // because the requests in this test only exercise the four account endpoints.
  const temporaryRoot = mkdtempSync(join(tmpdir(), "reelflow-uc5-"));
  const config: RuntimeConfig = {
    application: {
      origin: "http://127.0.0.1:4173",
      api_origin: "http://127.0.0.1:4174",
      listen_host: "127.0.0.1",
      listen_port: 4174,
    },
    sqlite: { file: join(temporaryRoot, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(temporaryRoot, "private"),
      production_artifact_root: join(temporaryRoot, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const server = Fastify({ logger: false });
  const connectivity = new SqliteConnectivityProvider(config);
  let datastore: SQLiteDatastore | undefined;
  t.after(async () => {
    await server.close();
    if (datastore !== undefined) {
      (datastore as unknown as { database: { close(): void } }).database.close();
    }
    if (connectivity.isInitialized()) {
      connectivity.close();
    }
    rmSync(temporaryRoot, { recursive: true, force: true });
  });

  connectivity.initialize();
  connectivity
    .getConnection()
    .exec(
      readFileSync(
        fileURLToPath(
          new URL(
            "../backend/src/persistence/sqlite_application_store.sql",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    );
  const sqliteDatastore = new SQLiteDatastore(config);
  datastore = sqliteDatastore;
  const transactionScope = new SqliteTransactionScope(connectivity);
  const identityState = new IdentityAndAuthenticationStateDataAccessManager(
    sqliteDatastore,
    connectivity,
    transactionScope,
  );
  const authentication = new AuthenticationProducer(identityState);
  const host = new FastifyApiRegistrationHost(
    authentication,
    new PersonalAccountRegistrationController(identityState, authentication),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    new FastifyRequestCorrelationHook(),
    new FastifyHttpOutcomeMapper(),
    config,
    new FastifyCorsPolicy(config),
    new FastifyCsrfOriginGuard({ validateUnsafeOrigin() {} } as never, config),
  );
  await host.register_backend_routes(server);

  const email = "creator@example.test";
  const password = "correct horse battery staple";
  const registration = await server.inject({
    method: "POST",
    url: "/api/accounts",
    payload: { email, password },
  });
  assert.equal(registration.statusCode, 201);
  const accountId = registration.json<{ account_id: string }>().account_id;
  assert.ok(accountId.length > 0);
  assert.deepEqual(registration.json(), { account_id: accountId });
  assert.deepEqual(
    connectivity.getConnection().prepare("SELECT * FROM sessions").all(),
    [],
    "registration creates an account but does not sign it in",
  );
  const storedAccount = connectivity
    .getConnection()
    .prepare("SELECT email, password_verifier FROM accounts WHERE account_id = ?")
    .get(accountId) as { email: string; password_verifier: string };
  assert.equal(storedAccount.email, email);
  assert.notEqual(storedAccount.password_verifier, password);

  const duplicateRegistration = await server.inject({
    method: "POST",
    url: "/api/accounts",
    payload: { email: " Creator@Example.Test ", password },
  });
  assert.equal(duplicateRegistration.statusCode, 409);
  const accountCount = connectivity
    .getConnection()
    .prepare("SELECT COUNT(*) AS count FROM accounts")
    .get() as { count: number };
  assert.equal(accountCount.count, 1);

  const invalidSignIn = await server.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { email, password: "incorrect password" },
  });
  assert.equal(invalidSignIn.statusCode, 401);
  assert.equal(invalidSignIn.headers["set-cookie"], undefined);
  assert.deepEqual(
    connectivity.getConnection().prepare("SELECT * FROM sessions").all(),
    [],
    "invalid credentials do not establish a session",
  );
  const identityAfterInvalidSignIn = await server.inject({
    method: "GET",
    url: "/api/session/identity",
  });
  assert.equal(identityAfterInvalidSignIn.statusCode, 200);
  assert.deepEqual(identityAfterInvalidSignIn.json(), {
    state: "unauthenticated",
  });

  const signIn = await server.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { email, password },
  });
  assert.equal(signIn.statusCode, 200);
  assert.deepEqual(signIn.json(), { account_id: accountId, email });
  const sessionCookie = signIn.headers["set-cookie"];
  assert.equal(typeof sessionCookie, "string");
  assert.match(sessionCookie as string, /; HttpOnly; SameSite=Lax/);
  const sessionToken = (sessionCookie as string).match(/reelflow_session=([^;]+)/)?.[1];
  assert.ok(sessionToken);
  assert.match(sessionToken, /^[A-Za-z0-9_-]{43}$/);
  const storedSessions = connectivity
    .getConnection()
    .prepare("SELECT session_token_hash FROM sessions")
    .all() as { session_token_hash: string }[];
  assert.deepEqual(storedSessions, [
    { session_token_hash: hashSessionToken(sessionToken) },
  ]);

  const identity = await server.inject({
    method: "GET",
    url: "/api/session/identity",
    headers: { cookie: `reelflow_session=${sessionToken}` },
  });
  assert.equal(identity.statusCode, 200);
  assert.equal(typeof identity.headers["x-request-id"], "string");
  assert.deepEqual(identity.json(), {
    state: "authenticated",
    account_id: accountId,
    email,
  });

  const signOut = await server.inject({
    method: "POST",
    url: "/api/session/logout",
    headers: { cookie: `reelflow_session=${sessionToken}` },
  });
  assert.equal(signOut.statusCode, 200);
  assert.deepEqual(signOut.json(), {});
  assert.match(signOut.headers["set-cookie"] as string, /Max-Age=0/);
  assert.deepEqual(
    connectivity.getConnection().prepare("SELECT * FROM sessions").all(),
    [],
    "logout commits session invalidation before clearing cookie evidence",
  );

  const identityAfterSignOut = await server.inject({
    method: "GET",
    url: "/api/session/identity",
    headers: { cookie: `reelflow_session=${sessionToken}` },
  });
  assert.equal(identityAfterSignOut.statusCode, 200);
  assert.deepEqual(identityAfterSignOut.json(), { state: "unauthenticated" });
});
