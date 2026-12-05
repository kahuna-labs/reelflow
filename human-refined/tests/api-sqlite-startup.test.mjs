import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startApplicationServer } from "../backend/src/api/application-server-runtime.ts";

test("API SQLite startup initializes both connections and the complete schema", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reelflow-api-sqlite-startup-"));
  const config = {
    application: {
      origin: "http://127.0.0.1:5173",
      api_origin: "http://127.0.0.1:4174",
      listen_host: "127.0.0.1",
      listen_port: 0,
    },
    sqlite: { file: join(directory, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const configuredConnections = new Set();
  const originalPragma = Database.prototype.pragma;
  Database.prototype.pragma = function (...args) {
    const result = originalPragma.apply(this, args);
    if (args[0] === "foreign_keys = ON") configuredConnections.add(this);
    return result;
  };

  let server;
  try {
    server = await startApplicationServer(config);
    assert.equal(configuredConnections.size, 2);
    for (const connection of configuredConnections) {
      assert.equal(connection.pragma("foreign_keys", { simple: true }), 1);
    }

    const database = new Database(config.sqlite.file, { readonly: true });
    try {
      const tables = database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .pluck()
        .all();
      assert.deepEqual(tables, [
        "accounts",
        "media_sources",
        "personal_projects",
        "portable_project_packages",
        "production_artifact_deletions",
        "production_jobs",
        "project_revision_sources",
        "project_revisions",
        "project_templates",
        "sessions",
        "template_sources",
      ]);
    } finally {
      database.close();
    }
  } finally {
    if (server !== undefined) await server.close();
    Database.prototype.pragma = originalPragma;
    await rm(directory, { recursive: true, force: true });
  }
});
