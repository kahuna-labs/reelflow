import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";

import Fastify from "fastify";
import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { PersonalAccountRegistrationController } from "../backend/src/api/accounts/personal-account-registration-controller.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { MediaAssetValidationController } from "../backend/src/api/media/media-asset-validation-controller.ts";
import { MediaLibraryController } from "../backend/src/api/media/media-library-controller.ts";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { ProductionReadinessHandler } from "../backend/src/api/production/production-readiness-handler.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";
import { FastifyCsrfOriginGuard } from "../backend/src/security/fastify-csrf-origin-guard.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SQLiteDatastore } from "../backend/src/persistence/sqlite-datastore.ts";
import { SQLiteOwnedSourceMediaRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";

test("UC-10 source media upload, protected reads, and reference-safe deletion", async () => {
  const portProbe = createServer();
  await new Promise((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", resolve);
  });
  const portAddress = portProbe.address();
  assert.ok(portAddress && typeof portAddress !== "string");
  const testPort = portAddress.port;
  await new Promise((resolve, reject) => {
    portProbe.close((error) => (error ? reject(error) : resolve()));
  });
  const applicationOrigin = `http://127.0.0.1:${testPort}`;
  const testRoot = await mkdtemp(join(tmpdir(), "reelflow-uc10-"));
  const runtimeConfig = {
    application: {
      origin: applicationOrigin,
      api_origin: applicationOrigin,
      listen_host: "127.0.0.1",
      listen_port: testPort,
    },
    sqlite: { file: join(testRoot, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(testRoot, "private"),
      production_artifact_root: join(testRoot, "artifacts"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const sqliteConnectivityProvider = new SqliteConnectivityProvider(runtimeConfig);
  let sqliteDatastore;
  let server;
  let listening = false;

  try {
    sqliteConnectivityProvider.initialize();
    const schema = await readFile(
      new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
      "utf8",
    );
    sqliteConnectivityProvider.getConnection().exec(schema);

    const transactionScope = new SqliteTransactionScope(sqliteConnectivityProvider);
    sqliteDatastore = new SQLiteDatastore(runtimeConfig);
    const identityState = new IdentityAndAuthenticationStateDataAccessManager(
      sqliteDatastore,
      sqliteConnectivityProvider,
      transactionScope,
    );
    const authenticationProducer = new AuthenticationProducer(identityState);
    const sourceRepository = new SQLiteOwnedSourceMediaRepository(
      sqliteConnectivityProvider,
      transactionScope,
    );
    const durableMediaStorage = new DurableMediaStorage(runtimeConfig);
    const sourceManager = new ImmutableSourceMediaStorageDataAccessManager(
      sourceRepository,
      transactionScope,
      durableMediaStorage,
    );

    // These identities, sessions, media rows, bytes, authorization decisions, and route handlers use the real application classes and temporary SQLite/filesystem state. Only unrelated controllers required to register the complete route set are inert; this test never dispatches their routes.
    const unrelatedManagers = {};
    const ownerAuthorizationProducer = new OwnerAuthorizationProducer(
      unrelatedManagers,
      unrelatedManagers,
      sourceManager,
      unrelatedManagers,
      unrelatedManagers,
    );
    const protectedOperationExecutionController =
      new ProtectedOperationExecutionController(
        authenticationProducer,
        ownerAuthorizationProducer,
      );
    const accountOwnedContentRetrievalController =
      new AccountOwnedContentRetrievalController(
        ownerAuthorizationProducer,
        unrelatedManagers,
        unrelatedManagers,
        sourceManager,
        unrelatedManagers,
        durableMediaStorage,
        runtimeConfig,
      );
    const mediaValidationController = new MediaAssetValidationController(
      protectedOperationExecutionController,
      authenticationProducer,
      sourceManager,
      durableMediaStorage,
      runtimeConfig,
    );
    const mediaLibraryController = new MediaLibraryController(sourceManager);

    server = Fastify();
    const registrationHost = new FastifyApiRegistrationHost(
      authenticationProducer,
      new PersonalAccountRegistrationController(identityState, authenticationProducer),
      unrelatedManagers,
      unrelatedManagers,
      unrelatedManagers,
      unrelatedManagers,
      mediaValidationController,
      mediaLibraryController,
      new ProductionReadinessHandler(),
      unrelatedManagers,
      accountOwnedContentRetrievalController,
      protectedOperationExecutionController,
      new FastifyRequestCorrelationHook(),
      new FastifyHttpOutcomeMapper(),
      runtimeConfig,
      new FastifyCorsPolicy(runtimeConfig),
      new FastifyCsrfOriginGuard(unrelatedManagers, runtimeConfig),
    );
    await registrationHost.register_backend_routes(server);
    const baseUrl = await server.listen({ host: "127.0.0.1", port: 0 });
    listening = true;

    const createAccountSession = async (email) => {
      const accountId = randomBytes(16).toString("hex");
      const token = randomBytes(32).toString("base64url");
      await identityState.insertAccount({
        accountId,
        email,
        emailKey: email.toLowerCase(),
        passwordVerifier: "test-only-session-fixture",
      });
      await identityState.insertSession({
        sessionTokenHash: createHash("sha256").update(token).digest("hex"),
        accountId,
      });
      return { accountId, cookie: `reelflow_session=${token}` };
    };

    const owner = await createAccountSession("owner@example.test");
    const otherAccount = await createAccountSession("other@example.test");

    assert.equal((await fetch(`${baseUrl}/api/media/sources`)).status, 401);

    const invalidUpload = new FormData();
    invalidUpload.append(
      "file",
      new Blob([Buffer.from("not an image")], { type: "image/png" }),
      "fake.png",
    );
    const invalidResponse = await fetch(`${baseUrl}/api/media/sources`, {
      method: "POST",
      headers: { Cookie: owner.cookie },
      body: invalidUpload,
    });
    assert.equal(invalidResponse.status, 422);
    assert.equal(
      sqliteConnectivityProvider
        .getConnection()
        .prepare("SELECT COUNT(*) AS count FROM media_sources")
        .get().count,
      0,
    );

    const imagePath = join(testRoot, "still.png");
    const generatedImage = spawnSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=640x360:d=1",
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-y",
        imagePath,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(generatedImage.status, 0, generatedImage.stderr);
    const imageBytes = await readFile(imagePath);
    async function* imageChunks() {
      yield imageBytes;
    }
    assert.deepEqual(
      await mediaValidationController.probeAndValidateMedia({
        filename: "still.png",
        byteSize: imageBytes.byteLength,
        bytes: imageChunks(),
      }),
      { kind: "image", width: 640, height: 360 },
    );
    const upload = new FormData();
    upload.append("file", new Blob([imageBytes], { type: "image/png" }), "still.png");
    const uploadResponse = await fetch(`${baseUrl}/api/media/sources`, {
      method: "POST",
      headers: { Cookie: owner.cookie },
      body: upload,
    });
    const uploadBody = await uploadResponse.text();
    assert.equal(
      uploadResponse.status,
      201,
      `Expected a valid PNG upload to be accepted, received ${uploadResponse.status}: ${uploadBody}`,
    );
    const uploadedSource = JSON.parse(uploadBody);
    assert.equal(uploadedSource.filename, "still.png");
    assert.equal(uploadedSource.kind, "image");
    assert.equal(uploadedSource.state, "ready");
    assert.deepEqual(uploadedSource.metadata, {
      kind: "image",
      width: 640,
      height: 360,
    });

    const collectionResponse = await fetch(`${baseUrl}/api/media/sources`, {
      headers: { Cookie: owner.cookie },
    });
    assert.equal(collectionResponse.status, 200);
    assert.deepEqual((await collectionResponse.json()).sources, [uploadedSource]);

    const propertiesResponse = await fetch(
      `${baseUrl}/api/media/sources/${uploadedSource.source_id}/properties`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(propertiesResponse.status, 200);
    const properties = await propertiesResponse.json();
    assert.equal(properties.source_id, uploadedSource.source_id);
    assert.equal(
      properties.sha256Hex,
      createHash("sha256").update(imageBytes).digest("hex"),
    );

    const previewProjection = await accountOwnedContentRetrievalController.readSourcePreview(
      owner.accountId,
      uploadedSource.source_id,
    );
    const directPreviewChunks = [];
    for await (const chunk of previewProjection.body) {
      directPreviewChunks.push(Buffer.from(chunk));
    }
    assert.equal(Buffer.concat(directPreviewChunks).compare(imageBytes), 0);

    const injectedPreview = await fetch(
      `${baseUrl}/api/media/sources/${uploadedSource.source_id}/preview`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(injectedPreview.status, 200);
    const injectedPreviewBytes = Buffer.from(await injectedPreview.arrayBuffer());
    assert.equal(
      injectedPreviewBytes.byteLength,
      imageBytes.byteLength,
      "Fastify's registered preview route must send the complete media body",
    );
    assert.equal(
      injectedPreviewBytes.compare(imageBytes),
      0,
      "Fastify's registered preview route must send the controller's media bytes",
    );

    for (const path of [
      `/api/media/sources/${uploadedSource.source_id}/preview`,
      `/api/media/sources/${uploadedSource.source_id}/representations/thumbnail`,
    ]) {
      const protectedRead = await fetch(`${baseUrl}${path}`, {
        headers: { Cookie: owner.cookie },
      });
      assert.equal(protectedRead.status, 200);
      assert.equal(protectedRead.headers.get("content-type"), "image/png");
      const protectedReadBytes = Buffer.from(await protectedRead.arrayBuffer());
      assert.equal(
        protectedReadBytes.compare(imageBytes),
        0,
        `${path} must return the original source bytes`,
      );
    }

    const otherAccountRead = await fetch(
      `${baseUrl}/api/media/sources/${uploadedSource.source_id}/properties`,
      { headers: { Cookie: otherAccount.cookie } },
    );
    assert.equal(otherAccountRead.status, 404);
    const otherAccountCollection = await fetch(`${baseUrl}/api/media/sources`, {
      headers: { Cookie: otherAccount.cookie },
    });
    assert.equal(otherAccountCollection.status, 200);
    assert.deepEqual((await otherAccountCollection.json()).sources, []);

    async function uploadMedia(filename, contentType, bytes) {
      const body = new FormData();
      body.append("file", new Blob([bytes], { type: contentType }), filename);
      const response = await fetch(`${baseUrl}/api/media/sources`, {
        method: "POST",
        headers: { Cookie: owner.cookie },
        body,
      });
      const responseBody = await response.text();
      assert.equal(
        response.status,
        201,
        `Expected ${filename} to be accepted, received ${response.status}: ${responseBody}`,
      );
      return JSON.parse(responseBody);
    }

    const audioPath = join(testRoot, "tone.wav");
    const generatedAudio = spawnSync(
      "ffmpeg",
      [
        "-v", "error",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=44100:duration=2",
        "-ac", "1",
        "-c:a", "pcm_s16le",
        "-threads", "1",
        "-y", audioPath,
      ],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(generatedAudio.status, 0, generatedAudio.stderr);
    const audioBytes = await readFile(audioPath);
    const uploadedAudio = await uploadMedia("tone.wav", "audio/wav", audioBytes);
    assert.equal(uploadedAudio.kind, "audio");
    assert.equal(uploadedAudio.state, "ready");
    assert.deepEqual(uploadedAudio.metadata, {
      kind: "audio",
      durationSeconds: 2,
      channels: 1,
      sampleRate: 44100,
    });

    const videoPath = join(testRoot, "clip.mp4");
    const generatedVideo = spawnSync(
      "ffmpeg",
      [
        "-v", "error",
        "-f", "lavfi",
        "-i", "color=c=blue:s=640x360:r=24:d=2",
        "-f", "lavfi",
        "-i", "sine=frequency=880:sample_rate=44100:duration=2",
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-r", "24",
        "-g", "48",
        "-sc_threshold", "0",
        "-c:a", "aac",
        "-b:a", "64k",
        "-t", "2",
        "-threads", "1",
        "-movflags", "+faststart",
        "-y", videoPath,
      ],
      { encoding: "utf8", timeout: 20000 },
    );
    assert.equal(generatedVideo.status, 0, generatedVideo.stderr);
    const videoBytes = await readFile(videoPath);
    const uploadedVideo = await uploadMedia("clip.mp4", "video/mp4", videoBytes);
    assert.equal(uploadedVideo.kind, "video");
    assert.equal(uploadedVideo.state, "ready");
    assert.deepEqual(uploadedVideo.metadata, {
      kind: "video",
      durationSeconds: 2,
      width: 640,
      height: 360,
      frameRate: 24,
      hasAudio: true,
    });

    const expandedCollection = await fetch(`${baseUrl}/api/media/sources`, {
      headers: { Cookie: owner.cookie },
    });
    assert.deepEqual(
      (await expandedCollection.json()).sources.map((source) => source.filename),
      ["clip.mp4", "still.png", "tone.wav"],
    );

    const videoPreview = await fetch(
      `${baseUrl}/api/media/sources/${uploadedVideo.source_id}/preview`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(videoPreview.status, 200);
    assert.equal(videoPreview.headers.get("content-type"), "image/png");
    assert.ok((await videoPreview.arrayBuffer()).byteLength > 0);
    const videoThumbnail = await fetch(
      `${baseUrl}/api/media/sources/${uploadedVideo.source_id}/representations/thumbnail`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(videoThumbnail.status, 200);
    assert.equal(videoThumbnail.headers.get("content-type"), "image/png");
    assert.ok((await videoThumbnail.arrayBuffer()).byteLength > 0);
    const videoWaveform = await fetch(
      `${baseUrl}/api/media/sources/${uploadedVideo.source_id}/waveform`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(videoWaveform.status, 200);
    assert.ok((await videoWaveform.json()).samples.length > 0);

    const audioPreview = await fetch(
      `${baseUrl}/api/media/sources/${uploadedAudio.source_id}/audio-preview`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(audioPreview.status, 200);
    assert.ok(audioPreview.headers.get("content-type").startsWith("audio/"));
    assert.deepEqual(
      Buffer.from(await audioPreview.arrayBuffer()),
      audioBytes,
    );
    const audioWaveform = await fetch(
      `${baseUrl}/api/media/sources/${uploadedAudio.source_id}/waveform`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(audioWaveform.status, 200);
    const audioWaveformBody = await audioWaveform.json();
    assert.equal(audioWaveformBody.source_id, uploadedAudio.source_id);
    assert.ok(audioWaveformBody.samples.length > 0);
    const audioWaveformImage = await fetch(
      `${baseUrl}/api/media/sources/${uploadedAudio.source_id}/representations/waveform`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(audioWaveformImage.status, 200);
    assert.equal(audioWaveformImage.headers.get("content-type"), "image/svg+xml");
    assert.match(await audioWaveformImage.text(), /<svg/);

    const connection = sqliteConnectivityProvider.getConnection();
    connection.exec("BEGIN IMMEDIATE");
    try {
      connection
        .prepare(`
          INSERT INTO project_revisions (
            revision_id, project_id, owner_account_id, revision_number,
            created_at_utc, composition_json
          ) VALUES (?, ?, ?, ?, ?, ?)
        `)
        .run("retained-revision", "retained-project", owner.accountId, 1, "2026-01-01T00:00:00.000Z", "{}");
      connection
        .prepare(`
          INSERT INTO personal_projects (
            project_id, owner_account_id, name, current_revision_id, modified_at_utc
          ) VALUES (?, ?, ?, ?, ?)
        `)
        .run("retained-project", owner.accountId, "Retained", "retained-revision", "2026-01-01T00:00:00.000Z");
      connection
        .prepare(`
          INSERT INTO project_revision_sources (
            revision_id, project_id, owner_account_id, source_id
          ) VALUES (?, ?, ?, ?)
        `)
        .run("retained-revision", "retained-project", owner.accountId, uploadedSource.source_id);
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }

    const deleteUrl = `${baseUrl}/api/media/sources/${uploadedSource.source_id}`;
    const audioDeleteUrl = `${baseUrl}/api/media/sources/${uploadedAudio.source_id}`;
    const audioPropertiesBeforeDeniedDelete = await fetch(
      `${baseUrl}/api/media/sources/${uploadedAudio.source_id}/properties`,
      { headers: { Cookie: owner.cookie } },
    );
    assert.equal(audioPropertiesBeforeDeniedDelete.status, 200);
    const audioPropertiesSnapshot = await audioPropertiesBeforeDeniedDelete.json();
    for (const originHeaders of [
      {},
      { Origin: "https://foreign.example.test" },
    ]) {
      const deniedByOrigin = await fetch(audioDeleteUrl, {
        method: "DELETE",
        headers: { Cookie: owner.cookie, ...originHeaders },
      });
      assert.equal(deniedByOrigin.status, 403);
      const retainedProperties = await fetch(
        `${baseUrl}/api/media/sources/${uploadedAudio.source_id}/properties`,
        { headers: { Cookie: owner.cookie } },
      );
      assert.equal(retainedProperties.status, 200);
      assert.deepEqual(await retainedProperties.json(), audioPropertiesSnapshot);
    }
    const nonOwnerDelete = await fetch(audioDeleteUrl, {
      method: "DELETE",
      headers: { Cookie: otherAccount.cookie, Origin: applicationOrigin },
    });
    assert.equal(nonOwnerDelete.status, 404);
    assert.equal(
      (await fetch(`${baseUrl}/api/media/sources/${uploadedAudio.source_id}/properties`, {
        headers: { Cookie: owner.cookie },
      })).status,
      200,
    );

    const referencedDelete = await fetch(deleteUrl, {
      method: "DELETE",
      headers: { Cookie: owner.cookie, Origin: applicationOrigin },
    });
    assert.equal(referencedDelete.status, 409);
    assert.equal(
      (await (await fetch(`${baseUrl}/api/media/sources`, {
        headers: { Cookie: owner.cookie },
      })).json()).sources.length,
      3,
    );

    connection.exec("BEGIN IMMEDIATE");
    try {
      connection
        .prepare(`
          INSERT INTO project_templates (
            template_id, owner_account_id, name, composition_json
          ) VALUES (?, ?, ?, ?)
        `)
        .run("retained-template", owner.accountId, "Retained", "{}");
      connection
        .prepare(`
          INSERT INTO template_sources (template_id, owner_account_id, source_id)
          VALUES (?, ?, ?)
        `)
        .run("retained-template", owner.accountId, uploadedSource.source_id);
      connection.exec("COMMIT");
    } catch (error) {
      connection.exec("ROLLBACK");
      throw error;
    }

    connection
      .prepare("DELETE FROM project_revision_sources WHERE source_id = ?")
      .run(uploadedSource.source_id);
    const templateReferencedDelete = await fetch(deleteUrl, {
      method: "DELETE",
      headers: { Cookie: owner.cookie, Origin: applicationOrigin },
    });
    assert.equal(templateReferencedDelete.status, 409);
    connection
      .prepare("DELETE FROM project_templates WHERE template_id = ?")
      .run("retained-template");
    const deleted = await fetch(deleteUrl, {
      method: "DELETE",
      headers: { Cookie: owner.cookie, Origin: applicationOrigin },
    });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { source_id: uploadedSource.source_id });
    for (const source of [uploadedAudio, uploadedVideo]) {
      const deletedOtherSource = await fetch(
        `${baseUrl}/api/media/sources/${source.source_id}`,
        {
          method: "DELETE",
          headers: { Cookie: owner.cookie, Origin: applicationOrigin },
        },
      );
      assert.equal(deletedOtherSource.status, 200);
    }
    assert.deepEqual(
      (await (await fetch(`${baseUrl}/api/media/sources`, {
        headers: { Cookie: owner.cookie },
      })).json()).sources,
      [],
    );

    const webmPath = join(testRoot, "widescreen.webm");
    const generatedWebm = spawnSync("ffmpeg", [
      "-v", "error", "-f", "lavfi",
      "-i", "color=c=blue:s=854x480:r=30000/1001:d=1",
      "-c:v", "libvpx", "-threads", "1", "-y", webmPath,
    ], { encoding: "utf8" });
    assert.equal(generatedWebm.status, 0, generatedWebm.stderr);
    const originalWebm = await readFile(webmPath);
    const uploadedWebm = await uploadMedia("widescreen.webm", "video/webm", originalWebm);
    assert.equal(uploadedWebm.kind, "video");
    assert.equal(uploadedWebm.metadata.width, 854);
    assert.equal(uploadedWebm.metadata.height, 480);
    assert.ok(uploadedWebm.metadata.durationSeconds < 2);
    assert.ok(Math.abs(uploadedWebm.metadata.frameRate - 30000 / 1001) < 0.01);

    const webmSourceUrl = `${baseUrl}/api/media/sources/${uploadedWebm.source_id}`;
    const webmProperties = await fetch(`${webmSourceUrl}/properties`, {
      headers: { Cookie: owner.cookie },
    });
    assert.equal(webmProperties.status, 200);
    assert.equal(
      (await webmProperties.json()).sha256Hex,
      createHash("sha256").update(originalWebm).digest("hex"),
    );
    const webmPlayback = await fetch(`${webmSourceUrl}/preview?playback=1`, {
      headers: { Cookie: owner.cookie },
    });
    assert.equal(webmPlayback.status, 200);
    assert.equal(webmPlayback.headers.get("content-type"), "video/mp4");
    const playbackBytes = Buffer.from(await webmPlayback.arrayBuffer());
    assert.equal(playbackBytes.toString("ascii", 4, 8), "ftyp");
  } finally {
    if (listening && server !== undefined) {
      await server.close();
    }
    sqliteDatastore?.close();
    sqliteConnectivityProvider.close();
    await rm(testRoot, { recursive: true, force: true });
  }
});
