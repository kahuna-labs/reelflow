import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import Database from "better-sqlite3";
import { startApplicationServer } from "../backend/src/api/application-server-runtime.ts";
import { AccountAccessInterface } from "../frontend/src/api/account/account-access-interface.ts";
import { SharedRestApiClient } from "../frontend/src/api/shared-rest-api-client.ts";

test("UC-4 account-interface registration validates input and stores a verifier without a session", async () => {
  const testRoot = mkdtempSync(join(tmpdir(), "reelflow-uc4-account-"));
  const config = {
    application: {
      origin: "http://reelflow.test",
      api_origin: "http://reelflow.test",
      listen_host: "127.0.0.1",
      listen_port: 0,
    },
    sqlite: { file: join(testRoot, "accounts.sqlite") },
    private_storage: {
      source_and_package_root: join(testRoot, "private"),
      production_artifact_root: join(testRoot, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  let server;

  try {
    // The temporary SQLite file and private-storage roots are test fixtures only.
    // Registration routes, hashing, transactions, and account records use the real application implementation.
    server = await startApplicationServer(config);
    const address = server.server.address();
    assert.ok(address && typeof address !== "string");
    const accountAccess = new AccountAccessInterface(
      new SharedRestApiClient({
        application: { api_origin: `http://127.0.0.1:${address.port}` },
      }),
    );

    await assert.rejects(
      accountAccess.register(" \t ", "password-for-test"),
      (error) =>
        error.code === "validation_error" &&
        /invalid registration input/i.test(error.message),
    );

    const registration = await accountAccess.register(
      "  Creator@Example.TEST  ",
      "correct horse battery staple",
    );
    const { account_id: accountId } = registration;
    assert.equal(typeof accountId, "string");

    const database = new Database(config.sqlite.file, { readonly: true });
    try {
      const account = database
        .prepare(
          "SELECT email, email_key, password_verifier FROM accounts WHERE account_id = ?",
        )
        .get(accountId);
      assert.equal(account.email, "creator@example.test");
      assert.equal(account.email_key, "creator@example.test");
      assert.notEqual(account.password_verifier, "correct horse battery staple");
      const [scheme, salt, derivedKey] = account.password_verifier.split("$");
      assert.equal(scheme, "scrypt");
      assert.equal(Buffer.from(salt, "base64url").length, 16);
      assert.equal(Buffer.from(derivedKey, "base64url").length, 64);
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM sessions").get().count,
        0,
      );
    } finally {
      database.close();
    }

    await assert.rejects(
      accountAccess.register("creator@EXAMPLE.test", "another password"),
      (error) =>
        error.code === "email_already_registered" &&
        /already exists/i.test(error.message),
    );

    const verifyDatabase = new Database(config.sqlite.file, { readonly: true });
    try {
      assert.equal(
        verifyDatabase.prepare("SELECT COUNT(*) AS count FROM accounts").get().count,
        1,
      );
      assert.equal(
        verifyDatabase.prepare("SELECT COUNT(*) AS count FROM sessions").get().count,
        0,
      );
    } finally {
      verifyDatabase.close();
    }

    const signIn = await accountAccess.signIn(
      " CREATOR@example.test ",
      "correct horse battery staple",
    );
    assert.equal(signIn.account_id, accountId);
  } finally {
    if (server !== undefined) {
      await server.close();
    }
    rmSync(testRoot, { recursive: true, force: true });
  }
});
