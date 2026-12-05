import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";

import { startApplicationServer } from "../backend/src/api/application-server-runtime.ts";

// A temporary SQLite file and temporary private-storage roots are test fixtures only.
// The server, registered routes, session producer, and project data access are the real application implementations.
test("UC-6 project library lifecycle is owner scoped through the running API", async () => {
  const testRoot = mkdtempSync(join(tmpdir(), "reelflow-uc6-library-"));
  const config = {
    application: {
      origin: "http://reelflow.test",
      api_origin: "http://reelflow.test",
      listen_host: "127.0.0.1",
      listen_port: 0,
    },
    sqlite: { file: join(testRoot, "library.sqlite") },
    private_storage: {
      source_and_package_root: join(testRoot, "private"),
      production_artifact_root: join(testRoot, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  let server: Awaited<ReturnType<typeof startApplicationServer>> | undefined;

  try {
    server = await startApplicationServer(config);

    const register = async (email: string): Promise<string> => {
      const registration = await server!.inject({
        method: "POST",
        url: "/api/accounts",
        payload: { email, password: "correct horse battery staple" },
      });
      assert.equal(registration.statusCode, 201);

      const signIn = await server!.inject({
        method: "POST",
        url: "/api/sessions",
        payload: { email, password: "correct horse battery staple" },
      });
      assert.equal(signIn.statusCode, 200);
      const cookie = signIn.headers["set-cookie"];
      assert.equal(typeof cookie, "string");
      if (typeof cookie !== "string") {
        throw new Error("Sign-in did not set a session cookie.");
      }
      return cookie.split(";", 1)[0];
    };

    const ownerCookie = await register("owner@example.test");
    const otherCookie = await register("other@example.test");
    const origin = { origin: config.application.origin };

    const unauthenticatedCollection = await server.inject({
      method: "GET",
      url: "/api/projects",
    });
    assert.equal(unauthenticatedCollection.statusCode, 401);

    const otherCollectionBefore = await server.inject({
      method: "GET",
      url: "/api/projects",
      headers: { cookie: otherCookie },
    });
    assert.deepEqual(otherCollectionBefore.json(), { projects: [] });

    const creation = await server.inject({
      method: "POST",
      url: "/api/projects",
      headers: { cookie: ownerCookie, ...origin },
      payload: { name: "First Cut", frameRate: 25 },
    });
    assert.equal(creation.statusCode, 201, creation.body);
    const created = creation.json<{ project_id: string; revision_id: string }>();

    const collection = await server.inject({
      method: "GET",
      url: "/api/projects",
      headers: { cookie: ownerCookie },
    });
    assert.equal(collection.statusCode, 200);
    const listedProject = collection.json().projects[0];
    assert.equal(collection.json().projects.length, 1);
    assert.equal(listedProject.project_id, created.project_id);
    assert.equal(listedProject.name, "First Cut");
    assert.equal(typeof listedProject.modified_at_utc, "string");
    assert.equal(listedProject.duration_seconds, 0);
    assert.deepEqual(listedProject.resolution, { width: 1280, height: 720 });
    assert.equal(listedProject.frame_rate, 25);

    const opened = await server.inject({
      method: "GET",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(opened.statusCode, 200);
    assert.equal(opened.json().project_id, created.project_id);
    assert.equal(opened.json().revision_id, created.revision_id);
    assert.equal(opened.json().composition.frameRate, 25);
    assert.deepEqual(opened.json().source_ids, []);

    const hiddenOpen = await server.inject({
      method: "GET",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: otherCookie },
    });
    assert.equal(hiddenOpen.statusCode, 404);

    const rename = await server.inject({
      method: "PATCH",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: ownerCookie, ...origin },
      payload: { name: "Renamed Cut" },
    });
    assert.equal(rename.statusCode, 200);
    assert.deepEqual(rename.json(), {
      project_id: created.project_id,
      name: "Renamed Cut",
    });

    const deniedRename = await server.inject({
      method: "PATCH",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: otherCookie, ...origin },
      payload: { name: "Stolen Name" },
    });
    assert.equal(deniedRename.statusCode, 404);

    // This SQLite row and durable object are fixtures only; they let the test exercise the required owner check for a project with media.
    const sourceId = randomUUID();
    const storageObjectId = randomUUID();
    const storage = new DurableMediaStorage(config);
    await storage.stageAndFinalizeSource(
      storageObjectId,
      (async function* () {
        yield Buffer.from("uc6 source fixture");
      })(),
    );
    const fixtureDatabase = new Database(config.sqlite.file);
    fixtureDatabase.prepare(`
      INSERT INTO media_sources (
        source_id, owner_account_id, filename, byte_size, sha256_hex,
        metadata_json, storage_object_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      sourceId,
      (await server.inject({
        method: "GET",
        url: "/api/session/identity",
        headers: { cookie: ownerCookie },
      })).json().account_id,
      "fixture.png",
      18,
      "a".repeat(64),
      JSON.stringify({ kind: "image", width: 1280, height: 720 }),
      storageObjectId,
    );
    fixtureDatabase.close();
    const sourceCollection = await server.inject({
      method: "GET",
      url: "/api/media/sources",
      headers: { cookie: ownerCookie },
    });
    assert.equal(sourceCollection.statusCode, 200, sourceCollection.body);

    // Save a changed composition through the real route so open and duplication prove they retain the committed source association.
    const projectComposition = {
      ...opened.json().composition,
      frameRate: 30,
      tracks: [{
        trackId: "fixture-visual-track",
        kind: "visual",
        name: "Visual",
        locked: false,
        muted: false,
        visible: true,
      }],
      clips: [{
        clipId: "fixture-image-clip",
        trackId: "fixture-visual-track",
        interval: { startFrame: 0, durationFrames: 30 },
        kind: "image",
        sourceId,
        visual: {
          xPercent: 0,
          yPercent: 0,
          widthPercent: 100,
          heightPercent: 100,
          rotationDegrees: 0,
          flipHorizontal: false,
          flipVertical: false,
          opacityPercent: 100,
          fit: "contain",
          crop: { x: 0, y: 0, width: 1, height: 1 },
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      }],
    };
    const save = await server.inject({
      method: "POST",
      url: `/api/projects/${created.project_id}/revisions`,
      headers: { cookie: ownerCookie, ...origin },
      payload: {
        revision_id: created.revision_id,
        composition: projectComposition,
      },
    });
    assert.equal(save.statusCode, 200, save.body);
    const saved = save.json<{ project_id: string; revision_id: string }>();
    assert.notEqual(saved.revision_id, created.revision_id);

    const reopened = await server.inject({
      method: "GET",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(reopened.statusCode, 200);
    assert.equal(reopened.json().revision_id, saved.revision_id);
    assert.equal(reopened.json().composition.frameRate, 30);
    assert.deepEqual(reopened.json().source_ids, [sourceId]);

    const collectionAfterSave = await server.inject({
      method: "GET",
      url: "/api/projects",
      headers: { cookie: ownerCookie },
    });
    const updatedListItem = collectionAfterSave.json().projects[0];
    assert.equal(updatedListItem.name, "Renamed Cut");
    assert.equal(updatedListItem.duration_seconds, 1);
    assert.deepEqual(updatedListItem.resolution, { width: 1280, height: 720 });
    assert.equal(updatedListItem.frame_rate, 30);

    const ownerProjectsBeforeDeniedDuplicate = collectionAfterSave.json().projects;
    for (const originHeaders of [
      {},
      { origin: "https://foreign.example.test" },
    ]) {
      const deniedByOrigin = await server.inject({
        method: "POST",
        url: `/api/projects/${created.project_id}/duplicate`,
        headers: { cookie: ownerCookie, ...originHeaders },
        payload: { name: "Rejected origin copy" },
      });
      assert.equal(deniedByOrigin.statusCode, 403, deniedByOrigin.body);
      const ownerProjectsAfterDeniedDuplicate = await server.inject({
        method: "GET",
        url: "/api/projects",
        headers: { cookie: ownerCookie },
      });
      assert.deepEqual(
        ownerProjectsAfterDeniedDuplicate.json().projects,
        ownerProjectsBeforeDeniedDuplicate,
      );
    }

    const duplicate = await server.inject({
      method: "POST",
      url: `/api/projects/${created.project_id}/duplicate`,
      headers: { cookie: ownerCookie, ...origin },
      payload: { name: "Copy" },
    });
    assert.equal(duplicate.statusCode, 201);
    const copied = duplicate.json<{ project_id: string; revision_id: string }>();
    assert.notEqual(copied.project_id, created.project_id);
    assert.notEqual(copied.revision_id, saved.revision_id);

    const copiedOpen = await server.inject({
      method: "GET",
      url: `/api/projects/${copied.project_id}`,
      headers: { cookie: ownerCookie },
    });
    assert.equal(copiedOpen.statusCode, 200);
    assert.deepEqual(copiedOpen.json().composition, reopened.json().composition);
    assert.deepEqual(copiedOpen.json().source_ids, [sourceId]);

    const deniedDuplicate = await server.inject({
      method: "POST",
      url: `/api/projects/${created.project_id}/duplicate`,
      headers: { cookie: otherCookie, ...origin },
      payload: { name: "Unauthorized copy" },
    });
    assert.equal(deniedDuplicate.statusCode, 404);

    const deniedDelete = await server.inject({
      method: "DELETE",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: otherCookie, ...origin },
    });
    assert.equal(deniedDelete.statusCode, 404);

    const deletion = await server.inject({
      method: "DELETE",
      url: `/api/projects/${created.project_id}`,
      headers: { cookie: ownerCookie, ...origin },
    });
    assert.equal(deletion.statusCode, 200);

    const collectionAfterDelete = await server.inject({
      method: "GET",
      url: "/api/projects",
      headers: { cookie: ownerCookie },
    });
    assert.deepEqual(
      collectionAfterDelete.json().projects.map(
        (project: { project_id: string; name: string }) => [
          project.project_id,
          project.name,
        ],
      ),
      [[copied.project_id, "Copy"]],
    );

    const otherCollectionAfter = await server.inject({
      method: "GET",
      url: "/api/projects",
      headers: { cookie: otherCookie },
    });
    assert.deepEqual(otherCollectionAfter.json(), { projects: [] });
  } finally {
    await server?.close();
    rmSync(testRoot, { recursive: true, force: true });
  }
});
