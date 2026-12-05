import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import Fastify from "fastify";
import archiver from "archiver";
import test from "node:test";

import { AuthenticationProducer } from "../backend/src/authentication/authentication-producer.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { PortableProjectPackageController } from "../backend/src/api/packages/portable-project-package-controller.ts";
import { AccountOwnedContentRetrievalController } from "../backend/src/api/protected/account-owned-content-retrieval-controller.ts";
import { ProtectedOperationExecutionController } from "../backend/src/api/protected-operation-execution-controller.ts";
import { MediaAssetValidationController } from "../backend/src/api/media/media-asset-validation-controller.ts";
import { IdentityAndAuthenticationStateDataAccessManager } from "../backend/src/data-access/identity-and-authentication-state-data-access-manager.ts";
import { ImmutableSourceMediaStorageDataAccessManager } from "../backend/src/data-access/immutable-source-media-storage-data-access-manager.ts";
import { PortableProjectPackageLifecycleDataAccessManager } from "../backend/src/data-access/portable-project-package-lifecycle-data-access-manager.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { SQLiteDatastore, SQLitePortableProjectPackageMetadataRepository } from "../backend/src/persistence/sqlite-datastore.ts";
import { SqliteOwnedSourceMediaMetadataRepository } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(name, data) {
  const type = Buffer.from(name, "ascii");
  const body = Buffer.concat([type, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function makeValidPng(width = 640, height = 360) {
  const scanlineSize = width * 4 + 1;
  const pixels = Buffer.alloc(scanlineSize * height);
  for (let y = 0; y < height; y += 1) {
    const offset = y * scanlineSize;
    pixels[offset] = 0;
    for (let x = 0; x < width; x += 1) {
      pixels[offset + 1 + x * 4 + 3] = 255;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeComposition() {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 0, green: 0, blue: 0 },
    },
    frameRate: 30,
    tracks: [
      {
        trackId: "visual-track",
        kind: "visual",
        name: "Video",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        clipId: "image-clip",
        trackId: "visual-track",
        kind: "image",
        sourceId: "source-1",
        interval: { startFrame: 0, durationFrames: 30 },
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
          crop: { x: 0, y: 0, width: 100, height: 100 },
          fadeInFrames: 0,
          fadeOutFrames: 0,
        },
        effects: [],
      },
    ],
    transitions: [],
  };
}

async function createPackage(imageBytes, { unsafePath = false } = {}) {
  const archive = archiver("zip", { zlib: { level: 0 } });
  const output = new PassThrough();
  const chunks = [];
  const completed = new Promise((resolve, reject) => {
    output.on("data", (chunk) => chunks.push(chunk));
    output.once("end", resolve);
    output.once("error", reject);
    archive.once("error", reject);
  });
  archive.pipe(output);

  archive.append(
    JSON.stringify({
      format: "reelflow-portable-project",
      version: 1,
      projectName: "Imported frame",
      compositionEntry: "composition.json",
      sources: [
        {
          reference: "source-1",
          filename: "frame.png",
          entry: "media/source-1.bin",
        },
      ],
    }),
    { name: "manifest.json" },
  );
  archive.append(JSON.stringify(makeComposition()), { name: "composition.json" });
  archive.append(imageBytes, { name: "media/source-1.bin" });
  if (unsafePath) {
    archive.append("test-only extra entry", { name: "x/file.txt" });
  }

  await archive.finalize();
  await completed;
  const bytes = Buffer.concat(chunks);

  if (!unsafePath) {
    return bytes;
  }

  // The test-only path mutation preserves ZIP structure and entry-name length,
  // ensuring the application itself rejects traversal before package parsing.
  const unsafe = Buffer.from(bytes);
  const safeName = Buffer.from("x/file.txt", "ascii");
  const traversalName = Buffer.from("x/../a.txt", "ascii");
  assert.equal(safeName.length, traversalName.length);
  let offset = 0;
  let replacements = 0;
  while (true) {
    const index = unsafe.indexOf(safeName, offset);
    if (index === -1) break;
    traversalName.copy(unsafe, index);
    offset = index + safeName.length;
    replacements += 1;
  }
  assert.ok(replacements >= 2, "both ZIP entry names are rewritten");
  return unsafe;
}

function multipartPayload(packageBytes) {
  const boundary = `uc8-${randomBytes(12).toString("hex")}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="package"; filename="portable.zip"\r\nContent-Type: application/zip\r\n\r\n`,
      "utf8",
    ),
    packageBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);
  return {
    payload: body,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("UC-8 imports an authenticated portable project as independent editable data", async () => {
  // Test-only setup: create an isolated real SQLite database, session cookies,
  // a valid PNG fixture, and temporary private storage. The production import
  // path, ZIP parser, FFmpeg/FFprobe validation, quota check, SQLite transaction,
  // and durable-byte storage are all the application's actual implementations.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-uc8-import-"));
  const runtimeConfig = {
    application: {
      origin: "http://localhost:3000",
      api_origin: "http://localhost:4000",
      listen_host: "127.0.0.1",
      listen_port: 4000,
    },
    sqlite: { file: join(directory, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "source-and-package"),
      production_artifact_root: join(directory, "production-artifacts"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };

  const connectivity = new SqliteConnectivityProvider(runtimeConfig);
  let datastore;
  let server;

  try {
    connectivity.initialize();
    const database = connectivity.getConnection();
    database.exec(
      await readFile(
        new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url),
        "utf8",
      ),
    );

    datastore = new SQLiteDatastore(runtimeConfig);
    const transactionScope = new SqliteTransactionScope(connectivity);
    const identityState = new IdentityAndAuthenticationStateDataAccessManager(
      datastore,
      connectivity,
      transactionScope,
    );
    const sourceRepository = new SqliteOwnedSourceMediaMetadataRepository(
      connectivity,
      transactionScope,
    );
    const packageRepository = new SQLitePortableProjectPackageMetadataRepository(connectivity);
    const durableStorage = new DurableMediaStorage(runtimeConfig);
    const sourceData = new ImmutableSourceMediaStorageDataAccessManager(
      sourceRepository,
      transactionScope,
      durableStorage,
    );
    const projectData = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(
      connectivity,
      transactionScope,
      sourceData,
    );
    const packageData = new PortableProjectPackageLifecycleDataAccessManager(
      packageRepository,
      transactionScope,
      durableStorage,
    );
    const authentication = new AuthenticationProducer(identityState);
    // These unrelated authorization participants are never invoked by import_project_package.
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projectData,
      {},
      sourceData,
      packageData,
      {},
    );
    const protectedExecution = new ProtectedOperationExecutionController(
      authentication,
      ownerAuthorization,
    );
    const mediaValidation = new MediaAssetValidationController(
      protectedExecution,
      authentication,
      sourceData,
      durableStorage,
      runtimeConfig,
    );
    const unusedRetrievalBoundary = new AccountOwnedContentRetrievalController(
      ownerAuthorization,
      projectData,
      {},
      {},
      {},
      durableStorage,
      runtimeConfig,
    );
    const packageController = new PortableProjectPackageController(
      authentication,
      protectedExecution,
      new FastifyRequestCorrelationHook(),
      projectData,
      mediaValidation,
      sourceData,
      unusedRetrievalBoundary,
      packageData,
      durableStorage,
    );

    const ownerAccountId = "uc8-owner";
    const quotaAccountId = "uc8-at-quota";
    const ownerToken = randomBytes(32).toString("base64url");
    const quotaToken = randomBytes(32).toString("base64url");
    for (const [accountId, email, token] of [
      [ownerAccountId, "uc8-owner@example.test", ownerToken],
      [quotaAccountId, "uc8-quota@example.test", quotaToken],
    ]) {
      await identityState.insertAccount({
        accountId,
        email,
        emailKey: email,
        passwordVerifier: "test-only-session-fixture",
      });
      await identityState.insertSession({
        accountId,
        sessionTokenHash: createHash("sha256").update(token).digest("hex"),
      });
    }

    server = Fastify();
    const requestCorrelationHook = new FastifyRequestCorrelationHook();
    const apiHost = new FastifyApiRegistrationHost(
      authentication,
      {},
      {},
      {},
      {},
      packageController,
      mediaValidation,
      {},
      {},
      {},
      unusedRetrievalBoundary,
      protectedExecution,
      requestCorrelationHook,
      new FastifyHttpOutcomeMapper(),
      runtimeConfig,
      new FastifyCorsPolicy(runtimeConfig),
      {},
    );
    await apiHost.register_backend_routes(server);

    const imageBytes = makeValidPng();
    const validPackage = await createPackage(imageBytes);
    const importPackage = async (bytes, token) => {
      const request = multipartPayload(bytes);
      return server.inject({
        method: "POST",
        url: "/api/project-packages/import",
        headers: {
          origin: runtimeConfig.application.origin,
          ...(token === undefined
            ? {}
            : { cookie: `reelflow_session=${token}` }),
          ...request.headers,
        },
        payload: request.payload,
      });
    };

    const anonymousResponse = await importPackage(validPackage);
    assert.equal(anonymousResponse.statusCode, 401);
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM personal_projects").get().count,
      0,
      "unauthenticated import creates no private project",
    );

    const unsafePackage = await createPackage(imageBytes, { unsafePath: true });
    const unsafeResponse = await importPackage(unsafePackage, ownerToken);
    assert.equal(unsafeResponse.statusCode, 422);
    assert.deepEqual(
      database
        .prepare("SELECT COUNT(*) AS count FROM media_sources WHERE owner_account_id = ?")
        .get(ownerAccountId),
      { count: 0 },
      "unsafe archive paths create no accepted source records",
    );

    const invalidMediaPackage = await createPackage(
      Buffer.from("not a supported image", "utf8"),
    );
    const invalidMediaResponse = await importPackage(
      invalidMediaPackage,
      ownerToken,
    );
    assert.equal(invalidMediaResponse.statusCode, 422);
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM personal_projects WHERE owner_account_id = ?")
        .get(ownerAccountId).count,
      0,
      "invalid embedded media creates no project",
    );
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM media_sources WHERE owner_account_id = ?")
        .get(ownerAccountId).count,
      0,
      "invalid embedded media creates no accepted source record",
    );

    const importedResponse = await importPackage(validPackage, ownerToken);
    assert.equal(importedResponse.statusCode, 201, importedResponse.body);
    const imported = importedResponse.json();
    assert.equal(typeof imported.project_id, "string");
    assert.equal(typeof imported.revision_id, "string");
    assert.equal(imported.source_ids.length, 1);
    assert.notEqual(imported.source_ids[0], "source-1");

    const openResponse = await server.inject({
      method: "GET",
      url: `/api/projects/${imported.project_id}`,
      headers: {
        cookie: `reelflow_session=${ownerToken}`,
        origin: runtimeConfig.application.origin,
      },
    });
    assert.equal(openResponse.statusCode, 200, openResponse.body);
    const opened = openResponse.json();
    assert.equal(opened.project_id, imported.project_id);
    assert.equal(opened.revision_id, imported.revision_id);
    assert.deepEqual(opened.source_ids, imported.source_ids);

    const importedData = await datastore.readProjectRevisionData(
      imported.project_id,
    );
    assert.equal(importedData.project.ownerAccountId, ownerAccountId);
    assert.equal(importedData.project.name, "Imported frame");
    assert.equal(importedData.project.currentRevisionId, imported.revision_id);
    assert.equal(importedData.revision.revisionNumber, 1);
    assert.deepEqual(importedData.revision.sourceIds, imported.source_ids);
    assert.equal(
      importedData.revision.composition.clips[0].sourceId,
      imported.source_ids[0],
      "the saved composition points at its newly assigned source identity",
    );

    const importedSource = await sourceRepository.findReadySourceByOwner(
      ownerAccountId,
      imported.source_ids[0],
    );
    assert.ok(importedSource);
    assert.equal(importedSource.filename, "frame.png");
    assert.deepEqual(importedSource.metadata, {
      kind: "image",
      width: 640,
      height: 360,
    });
    assert.deepEqual(
      await readStream(await durableStorage.readObject(importedSource.storageObjectId)),
      imageBytes,
      "the committed source record references the unchanged durable media bytes",
    );

    // Test-only quota fixture: six persisted 50 MiB source rows represent an
    // already committed owner at the documented 300 MiB limit. They are seeded
    // only in the isolated test DB; import itself validates a real package and
    // consults the normal repository/quota path before staging or committing.
    const insertQuotaSource = database.prepare(`
      INSERT INTO media_sources (
        source_id, owner_account_id, filename, byte_size, sha256_hex,
        metadata_json, storage_object_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (let index = 0; index < 6; index += 1) {
      insertQuotaSource.run(
        `uc8-quota-source-${index}`,
        quotaAccountId,
        `source-${index}.png`,
        50 * 1024 * 1024,
        "a".repeat(64),
        JSON.stringify({ kind: "image", width: 640, height: 360 }),
        `uc8-quota-object-${index}`,
      );
    }
    const quotaResponse = await importPackage(validPackage, quotaToken);
    assert.equal(quotaResponse.statusCode, 429, quotaResponse.body);
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM personal_projects WHERE owner_account_id = ?")
        .get(quotaAccountId).count,
      0,
      "quota rejection creates no project or revision",
    );
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS count FROM media_sources WHERE owner_account_id = ?")
        .get(quotaAccountId).count,
      6,
      "quota rejection leaves the owner’s committed sources unchanged",
    );
  } finally {
    if (server !== undefined) await server.close();
    if (datastore !== undefined) {
      await datastore.execute((database) => database.close());
    }
    if (connectivity.isInitialized()) connectivity.getConnection().close();
    await rm(directory, { recursive: true, force: true });
  }
});
