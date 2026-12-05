import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import Fastify from "fastify";
import yauzl from "yauzl";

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
import { SqliteOwnedSourceMediaRepositoryAdapter } from "../backend/src/persistence/sqlite-owned-source-media-repository.ts";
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

function makeValidPng(red) {
  const width = 640;
  const height = 360;
  const scanlineSize = width * 4 + 1;
  const pixels = Buffer.alloc(scanlineSize * height);
  for (let y = 0; y < height; y += 1) {
    const offset = y * scanlineSize;
    pixels[offset] = 0;
    for (let x = 0; x < width; x += 1) {
      pixels[offset + 1 + x * 4] = red;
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

function composition(sourceId) {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 7, green: 11, blue: 19 },
    },
    frameRate: 30,
    tracks: [
      {
        trackId: "visual-track",
        kind: "visual",
        name: "Picture",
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
        sourceId,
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

async function readZipEntries(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (openError, archive) => {
      if (openError !== null || archive === undefined) {
        reject(openError ?? new Error("ZIP archive was not opened"));
        return;
      }

      const entries = new Map();
      archive.once("error", reject);
      archive.once("end", () => resolve(entries));
      archive.on("entry", (entry) => {
        archive.openReadStream(entry, (streamError, stream) => {
          if (streamError !== null || stream === undefined) {
            archive.close();
            reject(streamError ?? new Error("ZIP entry was not opened"));
            return;
          }

          const chunks = [];
          stream.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
          stream.once("error", reject);
          stream.once("end", () => {
            entries.set(entry.fileName, Buffer.concat(chunks));
            archive.readEntry();
          });
        });
      });
      archive.readEntry();
    });
  });
}

async function readOwnedZip(server, packageId, token, origin) {
  const response = await server.inject({
    method: "GET",
    url: `/api/project-packages/${packageId}`,
    headers: {
      origin,
      ...(token === undefined ? {} : { cookie: `reelflow_session=${token}` }),
    },
  });
  return response;
}

test("UC-7 exports only the authenticated owner's complete saved project and downloads its durable package", async () => {
  // Test-only setup: isolated SQLite, real session hashes, valid image fixtures, and temporary private storage.
  // The tested route uses the application's real authentication, authorization,
  // revision/source readers, ZIP assembler, package lifecycle, and storage.
  const directory = await mkdtemp(join(tmpdir(), "reelflow-uc7-export-"));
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
    const sourceRepository = new SqliteOwnedSourceMediaRepositoryAdapter(
      connectivity,
      transactionScope,
    );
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
      new SQLitePortableProjectPackageMetadataRepository(connectivity),
      transactionScope,
      durableStorage,
    );
    const authentication = new AuthenticationProducer(identityState);
    // Export does not read templates or production jobs; its authorities below are real.
    const ownerAuthorization = new OwnerAuthorizationProducer(
      projectData,
      {},
      sourceData,
      packageData,
      {},
    );
    const authorizationDecisions = [];
    const authorizeOwnerOperation = ownerAuthorization.authorizeOwnerOperation.bind(
      ownerAuthorization,
    );
    ownerAuthorization.authorizeOwnerOperation = async (...args) => {
      authorizationDecisions.push({ operation: args[1], resourceId: args[2] });
      return authorizeOwnerOperation(...args);
    };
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
    const retrieval = new AccountOwnedContentRetrievalController(
      ownerAuthorization,
      projectData,
      {},
      sourceData,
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
      retrieval,
      packageData,
      durableStorage,
    );

    const ownerAccountId = randomUUID();
    const otherAccountId = randomUUID();
    const ownerToken = randomBytes(32).toString("base64url");
    const otherToken = randomBytes(32).toString("base64url");
    const ownerSourceId = randomUUID();
    const unrelatedSourceId = randomUUID();
    const otherSourceId = randomUUID();

    for (const [accountId, email, token] of [
      [ownerAccountId, "uc7-owner@example.test", ownerToken],
      [otherAccountId, "uc7-other@example.test", otherToken],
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

    async function addReadySource(ownerId, sourceId, filename, bytes) {
      const storageObjectId = randomUUID();
      await durableStorage.stageObject(storageObjectId, [bytes]);
      const source = {
        sourceId,
        ownerAccountId: ownerId,
        filename,
        byteSize: bytes.byteLength,
        sha256Hex: createHash("sha256").update(bytes).digest("hex"),
        metadata: { kind: "image", width: 640, height: 360 },
        storageObjectId,
      };
      await sourceData.reserveAndCommitSource(source);
    }

    const ownerImageBytes = makeValidPng(23);
    const unrelatedImageBytes = makeValidPng(91);
    const otherImageBytes = makeValidPng(173);
    await addReadySource(ownerAccountId, ownerSourceId, "owner-frame.png", ownerImageBytes);
    await addReadySource(ownerAccountId, unrelatedSourceId, "unrelated-frame.png", unrelatedImageBytes);
    await addReadySource(otherAccountId, otherSourceId, "other-frame.png", otherImageBytes);

    const saved = await projectData.createProjectFromSavedComposition(
      ownerAccountId,
      "Owner's saved edit",
      composition(ownerSourceId),
      [ownerSourceId],
    );
    await projectData.createProjectFromSavedComposition(
      ownerAccountId,
      "UNRELATED_PROJECT_SENTINEL",
      composition(unrelatedSourceId),
      [unrelatedSourceId],
    );
    const otherProject = await projectData.createProjectFromSavedComposition(
      otherAccountId,
      "Other owner's edit",
      composition(otherSourceId),
      [otherSourceId],
    );

    server = Fastify();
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
      retrieval,
      protectedExecution,
      new FastifyRequestCorrelationHook(),
      new FastifyHttpOutcomeMapper(),
      runtimeConfig,
      new FastifyCorsPolicy(runtimeConfig),
      {},
    );
    await apiHost.register_backend_routes(server);

    const exportProject = async (projectId, revisionId, token) =>
      server.inject({
        method: "POST",
        url: `/api/projects/${projectId}/packages`,
        headers: {
          origin: runtimeConfig.application.origin,
          ...(token === undefined ? {} : { cookie: `reelflow_session=${token}` }),
          "content-type": "application/json",
        },
        payload: JSON.stringify({ revision_id: revisionId }),
      });

    assert.equal(
      (await exportProject(saved.project.projectId, saved.revision.revisionId)).statusCode,
      401,
      "session evidence is required before private project access",
    );
    assert.equal(
      (await exportProject(saved.project.projectId, saved.revision.revisionId, otherToken)).statusCode,
      404,
      "another account cannot export the owner's project",
    );
    assert.equal(
      (await exportProject(otherProject.project.projectId, otherProject.revision.revisionId, ownerToken)).statusCode,
      404,
      "the owner cannot export another account's project",
    );
    assert.equal(
      (await exportProject(saved.project.projectId, "stale-revision", ownerToken)).statusCode,
      409,
      "export is bound to the current saved revision",
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM portable_project_packages").get().count,
      0,
      "rejected exports do not create package records",
    );

    const exportResponse = await exportProject(
      saved.project.projectId,
      saved.revision.revisionId,
      ownerToken,
    );
    assert.equal(exportResponse.statusCode, 201, exportResponse.body);
    const exportResult = exportResponse.json();
    assert.equal(exportResult.revision_id, saved.revision.revisionId);
    assert.equal(exportResult.suggested_filename, "Owner's saved edit.zip");
    assert.equal(exportResult.mime_type, "application/zip");
    assert.equal(typeof exportResult.package_id, "string");
    assert.ok(exportResult.package_id.length > 0);
    assert.ok(
      authorizationDecisions.some(
        (decision) => decision.operation === "read_export_input" && decision.resourceId === ownerSourceId,
      ),
      "the saved source receives its own owner decision before its bytes are read",
    );

    const packageRecord = await packageData.readCommittedPackage(
      ownerAccountId,
      exportResult.package_id,
    );
    assert.equal(packageRecord.ownerAccountId, ownerAccountId);
    assert.equal(packageRecord.revisionId, saved.revision.revisionId);
    assert.notEqual(packageRecord.packageId, packageRecord.suggestedFilename);

    const ownerDownload = await readOwnedZip(
      server,
      exportResult.package_id,
      ownerToken,
      runtimeConfig.application.origin,
    );
    assert.equal(ownerDownload.statusCode, 200, ownerDownload.body);
    assert.equal(ownerDownload.headers["content-type"], "application/zip");
    assert.match(ownerDownload.headers["content-disposition"], /filename\*=UTF-8''Owner/);
    assert.ok(ownerDownload.rawPayload.byteLength > 22, "the confirmed download contains archive bytes");
    assert.deepEqual(ownerDownload.rawPayload.subarray(0, 4), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const entries = await readZipEntries(ownerDownload.rawPayload);
    assert.deepEqual(
      [...entries.keys()].sort(),
      ["composition.json", "manifest.json", "media/source-1.bin"],
      "the archive contains only the format entries and sources used by the saved revision",
    );

    const manifest = JSON.parse(entries.get("manifest.json").toString("utf8"));
    assert.deepEqual(Object.keys(manifest).sort(), [
      "compositionEntry",
      "format",
      "projectName",
      "sources",
      "version",
    ]);
    assert.equal(manifest.format, "reelflow-portable-project");
    assert.equal(manifest.version, 1);
    assert.equal(manifest.projectName, "Owner's saved edit");
    assert.equal(manifest.compositionEntry, "composition.json");
    assert.deepEqual(manifest.sources, [
      {
        reference: "source-1",
        filename: "owner-frame.png",
        entry: "media/source-1.bin",
      },
    ]);

    const packagedComposition = JSON.parse(entries.get("composition.json").toString("utf8"));
    const expectedComposition = structuredClone(saved.revision.composition);
    expectedComposition.clips[0].sourceId = "source-1";
    assert.deepEqual(packagedComposition, expectedComposition);
    assert.deepEqual(entries.get("media/source-1.bin"), ownerImageBytes);
    assert.equal(entries.has("media/source-2.bin"), false);
    assert.equal(entries.has("UNRELATED_PROJECT_SENTINEL"), false);
    assert.equal(entries.has("media/unrelated-frame.png"), false);
    assert.equal(entries.has("media/other-frame.png"), false);

    assert.equal(
      (await readOwnedZip(server, exportResult.package_id, otherToken, runtimeConfig.application.origin)).statusCode,
      404,
      "another account cannot retrieve the owner's package by package identity",
    );
    assert.equal(
      (await readOwnedZip(server, exportResult.package_id, undefined, runtimeConfig.application.origin)).statusCode,
      401,
      "package identity does not replace session authentication",
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM portable_project_packages").get().count,
      1,
      "only the fully persisted owner export becomes an available package",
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
