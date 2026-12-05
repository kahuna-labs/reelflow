import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient } from "@tanstack/react-query";
import { sanitizeDownloadFilename, productionDownloadFilename } from "../shared/download-filename.ts";
import { CompositionAuthoringController } from "../frontend/src/controllers/editor/composition-authoring-controller.ts";
import { CaptionEditingController } from "../frontend/src/controllers/editor/caption-editing-controller.ts";
import { resolveCaptionFontFamily } from "../frontend/src/contracts/caption-font-catalog.ts";
import { EditorCompositionState } from "../frontend/src/state/editor/editor-composition-state.ts";
import { EditorUiState } from "../frontend/src/state/editor/editor-ui-state.ts";
import { InspectorDraftState } from "../frontend/src/state/editor/inspector-draft-state.ts";
import { ProductionPanel } from "../frontend/src/components/editor/production/production-panel.tsx";
import { BrowserRuntimeProductionPanel } from "../frontend/src/components/editor/production/browser-runtime-production-panel.tsx";
import { ProductionStatusQuery } from "../frontend/src/queries/production/production-status-query.ts";
import { ProductionArtifactDownloadService } from "../frontend/src/services/production/production-artifact-download-service.ts";
import { ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager } from "../backend/src/data-access/project-ownership-and-immutable-revision-history-data-access-manager.ts";
import { ProductionJobLifecycleDataAccessManager } from "../backend/src/data-access/production-job-lifecycle-data-access-manager.ts";
import { SqliteProductionJobLifecycleRepository } from "../backend/src/persistence/sqlite-production-job-lifecycle-repository.ts";
import { ProductionLifecycleController } from "../backend/src/api/production/production-lifecycle-controller.ts";
import { SqliteConnectivityProvider } from "../backend/src/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope } from "../backend/src/persistence/sqlite-transaction-scope.ts";
import { DurableMediaStorage } from "../backend/src/storage/durable-media-storage.ts";
import { ProductionRenderWorker } from "../backend/src/worker/production-render-worker.ts";
import { CompositionOutputEffectRenderer } from "../backend/src/worker/rendering/composition-output-effect-renderer.ts";

const settings = { outputFilename: "Old:cut?.mp4", resolution: { width: 1280, height: 720 }, frameRate: 25, quality: "balanced" };
const succeededJob = {
  job_id: "finished-job", project_id: "project", revision_id: "revision",
  output_filename: settings.outputFilename, settings, submitted_at_utc: "2026-11-29T15:00:00.000Z",
  state: "succeeded", attempts: 1, progress: 1, artifact_id: "artifact",
};
const historyJob = {
  jobId: succeededJob.job_id, projectId: "project", revisionId: "revision",
  outputFilename: settings.outputFilename, settings, submittedAtUtc: succeededJob.submitted_at_utc,
  state: "succeeded", attemptCount: 1, progress: 1, artifactId: "artifact", confirmation: "last_known",
};

test("download filenames are portable, preserve extensions and bound UTF-8 length", () => {
  assert.equal(productionDownloadFilename(' My:cut/scene\\take*?"<>|.mp4 '), "My_cut_scene_take_.mp4");
  assert.equal(productionDownloadFilename("CON"), "_CON.mp4");
  assert.equal(productionDownloadFilename(".mp4"), "video.mp4");
  assert.equal(sanitizeDownloadFilename("NUL.zip"), "_NUL.zip");
  assert.equal(sanitizeDownloadFilename("AUX .mp4"), "_AUX.mp4");
  assert.equal(sanitizeDownloadFilename("clip\u0000\r\n.mp4"), "clip_.mp4");
  assert.equal(sanitizeDownloadFilename("... "), "download");
  assert.equal(sanitizeDownloadFilename("été.mp4"), "été.mp4");
  const longFilename = productionDownloadFilename("🎬".repeat(200));
  assert.ok(Buffer.byteLength(longFilename, "utf8") <= 240);
  assert.ok(longFilename.endsWith(".mp4"));
});

function createEditingSession() {
  const projectId = randomUUID();
  const state = new EditorCompositionState();
  const ui = new EditorUiState();
  const composition = {
    canvas: { width: 1280, height: 720, backgroundColor: { red: 0, green: 0, blue: 0 } },
    frameRate: 25,
    tracks: [{ trackId: "picture", kind: "visual", name: "Picture", locked: false, muted: false, visible: true }],
    clips: [], transitions: [],
  };
  assert.equal(state.initializeFromProjectOpen(projectId, {
    project_id: projectId, revision_id: randomUUID(), name: "Long film", composition, source_ids: [],
  }), true);
  ui.initializeProjectView(projectId);
  ui.setSelectionCompositionReader((identity) => state.getProjectProjection(identity)?.workingComposition ?? null);
  const authoring = new CompositionAuthoringController(state, ui);
  authoring.setCaptionFontFamilyResolver(resolveCaptionFontFamily);
  return { projectId, state, ui, authoring, dispose() { state.clearProjectContext(projectId); ui.clearProjectView(projectId); } };
}

test("long media extends the composition and can be pasted beyond sixty seconds", () => {
  const session = createEditingSession();
  try {
    const inserted = session.authoring.insertReadySource({
      projectId: session.projectId, sourceId: "long-video", trackId: "picture", startFrame: 0,
      sourceCollection: { accountId: "owner", state: "confirmed", sources: [{
        sourceId: "long-video", filename: "Long film.mp4", kind: "video",
        metadata: { kind: "video", durationSeconds: 90, width: 1280, height: 720, frameRate: 25, hasAudio: false },
      }] },
    });
    assert.equal(inserted.accepted, true, JSON.stringify(inserted));
    assert.equal(session.authoring.getCompositionExtent(session.projectId).endFrame, 2250);
    const clip = session.state.getProjectProjection(session.projectId).workingComposition.clips[0];
    assert.equal(session.authoring.copySelectedClips({ projectId: session.projectId, clipIds: [clip.clipId] }).copied, true);
    assert.equal(session.authoring.canPasteAtPlayhead(session.projectId, 2250), true);
    const pasted = session.authoring.pasteAtPlayhead({ projectId: session.projectId, playheadFrame: 2250 });
    assert.equal(pasted.accepted, true, JSON.stringify(pasted));
    assert.equal(session.authoring.getCompositionExtent(session.projectId).endFrame, 4500);
    assert.equal(session.authoring.undo(session.projectId).accepted, true);
    assert.equal(session.authoring.getCompositionExtent(session.projectId).endFrame, 2250);
    assert.equal(session.authoring.redo(session.projectId).accepted, true);
    assert.equal(session.authoring.getCompositionExtent(session.projectId).endFrame, 4500);
  } finally { session.dispose(); }
});

test("caption import extends an empty project past sixty seconds", async () => {
  const session = createEditingSession();
  try {
    const captions = new CaptionEditingController(session.authoring, session.state, session.ui, new InspectorDraftState(), {
      getCompositionVersion: () => 1, resolveCaptionFontFamily, sampleAt: async () => {}, handlePresentationFailure: () => {},
    });
    const result = await captions.importSrt({ projectId: session.projectId, values: {
      content: "1\n00:01:10,000 --> 00:01:15,000\nA longer film\n",
    } });
    assert.equal(result.accepted, true, JSON.stringify(result));
    assert.equal(session.authoring.getCompositionExtent(session.projectId).endFrame, 1875);
  } finally { session.dispose(); }
});

test("restored successful productions remain downloadable without a status refresh", () => {
  const panel = new ProductionPanel();
  panel.reassessComposition("project");
  panel.restoreActiveJobs("project", { jobs: [succeededJob] });
  panel.handleStatusReadFailure(succeededJob.job_id, { code: "offline", message: "Temporary network issue" });
  assert.equal(panel.canDownload(succeededJob.job_id), true);
  assert.equal(panel.canDownload("another-project-job"), false);
});

test("history renders a download link for a last-known successful production", () => {
  const projection = { projectId: "project", open: true, historyState: "confirmed", jobs: [historyJob], cancellationByJobId: {} };
  const snapshot = { projection, projectName: "Project", produceDialogOpen: false,
    historyFeedback: null, statusFeedback: null, cancellationFeedback: null, submissionFeedback: null,
    submissionOperation: { state: "idle" },
  };
  const markup = renderToStaticMarkup(React.createElement(BrowserRuntimeProductionPanel, {
    projectId: "project", accountId: "owner", editorView: { projectId: "project", productionPanelOpen: true },
    runtimeProjection: projection, productionPanel: { useSnapshot: () => snapshot },
    compositionState: { useProjectProjection: () => ({ projectId: "project" }) },
    productionPreflightSaveMutation: {}, productionHistoryQuery: {}, productionStatusQuery: {},
    productionArtifactDownloadService: {}, progressTarget: null, onProductionPanelOpenChange() {},
  }));
  assert.match(markup, /href="#download-finished-job"[^>]*>Download video<\/a>/);
  assert.doesNotMatch(markup, /Status: succeeded/);
  const actions = markup.match(/<div class="production-job-actions">(.*?)<\/div>/)?.[1];
  assert.ok(actions);
  assert.equal((actions.match(/<button/g) ?? []).length, 3);
});

async function withDownloadFixture(operation) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const events = [];
  let status = succeededJob;
  const api = {
    async send(request) { events.push(["status", request.pathParams.job_id]); return { ok: true, body: status }; },
    async get(identity) { events.push(["artifact", identity]); return {
      body: new Blob(["video"]), headers: { "Content-Type": "video/mp4", "Content-Disposition": "attachment; filename=old.mp4" },
    }; },
  };
  const service = new ProductionArtifactDownloadService(new ProductionStatusQuery(api, queryClient, {}), api);
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = { URL: { createObjectURL: () => "blob:fixture", revokeObjectURL() {} }, setTimeout: (callback) => callback() };
  globalThis.document = { body: { appendChild() {} }, createElement: () => ({ style: {}, click() { events.push(["download", this.download]); }, remove() {} }) };
  try { await operation({ service, events, setStatus(value) { status = value; } }); }
  finally { queryClient.clear(); globalThis.window = previousWindow; globalThis.document = previousDocument; }
}

test("one click verifies old production status and downloads with a sanitized filename", async () => {
  await withDownloadFixture(async ({ service, events }) => {
    await service.download(succeededJob.job_id, { accountId: "owner", projectId: "project", historyJob });
    assert.deepEqual(events, [["status", "finished-job"], ["artifact", "finished-job"], ["download", "Old_cut_.mp4"]]);
  });
});

test("downloads reject mismatched projects and freshly failed jobs", async () => {
  await withDownloadFixture(async ({ service, events, setStatus }) => {
    await assert.rejects(service.download(succeededJob.job_id, { accountId: "owner", projectId: "wrong", historyJob }),
      (error) => error.code === "production_download_context_mismatch");
    assert.deepEqual(events, []);
    setStatus({ ...succeededJob, state: "failed", artifact_id: undefined });
    await assert.rejects(service.download(succeededJob.job_id, { accountId: "owner", projectId: "project", historyJob }),
      (error) => error.code === "production_artifact_not_ready");
    assert.deepEqual(events, [["status", "finished-job"]]);
  });
});

test("switching projects during a download prevents artifact retrieval", async () => {
  await withDownloadFixture(async ({ service, events }) => {
    await service.download(succeededJob.job_id, { accountId: "owner", projectId: "project", historyJob, isCurrent: () => false });
    assert.deepEqual(events, [["status", "finished-job"]]);
  });
});

async function withProjectFixture(operation) {
  const root = await mkdtemp(join(tmpdir(), "reelflow-project-cleanup-"));
  const config = {
    application: { origin: "http://localhost", api_origin: "http://localhost", listen_host: "127.0.0.1", listen_port: 0 },
    sqlite: { file: join(root, "test.sqlite") },
    private_storage: { source_and_package_root: join(root, "media"), production_artifact_root: join(root, "videos") },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
  const connectivity = new SqliteConnectivityProvider(config);
  connectivity.initialize();
  const database = connectivity.getConnection();
  const scope = new SqliteTransactionScope(connectivity);
  const store = new DurableMediaStorage(config);
  try {
    database.exec(await readFile(new URL("../backend/src/persistence/sqlite_application_store.sql", import.meta.url), "utf8"));
    database.pragma("foreign_keys = ON");
    database.prepare("INSERT INTO accounts VALUES ('owner', 'owner@example.test', 'owner@example.test', 'fixture')").run();
    database.prepare("INSERT INTO media_sources VALUES ('source', 'owner', 'source.mp4', 1, ?, ?, 'source-object')")
      .run("a".repeat(64), JSON.stringify({ kind: "video", durationSeconds: 90, width: 1280, height: 720, frameRate: 25, hasAudio: false }));
    await store.stageObject("source-object", [Buffer.from("source bytes")]);
    await store.finalizeObject("source-object");
    database.prepare("INSERT INTO project_templates VALUES ('template', 'owner', 'Reusable', '{}')").run();
    database.prepare("INSERT INTO template_sources VALUES ('template', 'owner', 'source')").run();
    const artifactIds = new Map();
    for (const identity of ["project", "other-project"]) {
      database.prepare("INSERT INTO project_revisions VALUES (?, ?, 'owner', 1, '2026-11-29T15:00:00.000Z', '{}')")
        .run(`${identity}-revision`, identity);
      database.prepare("INSERT INTO personal_projects VALUES (?, 'owner', ?, ?, '2026-11-29T15:00:00.000Z')")
        .run(identity, identity, `${identity}-revision`);
      database.prepare("INSERT INTO project_revision_sources VALUES (?, ?, 'owner', 'source')")
        .run(`${identity}-revision`, identity);
      const output = await store.createAttemptOutput(identity, 1);
      await writeFile(output.privateOutputPath, "finished video");
      await store.finalizeAttemptOutput(output.storageObjectId);
      artifactIds.set(identity, output.storageObjectId);
      database.prepare(`INSERT INTO production_jobs (
        job_id, owner_account_id, project_id, captured_revision_id, settings_json, submitted_at_utc, state, attempt_count, artifact_id
      ) VALUES (?, 'owner', ?, ?, ?, '2026-11-29T15:00:00.000Z', 'succeeded', 1, ?)`)
        .run(`${identity}-job`, identity, `${identity}-revision`, JSON.stringify(settings), output.storageObjectId);
    }
    await operation({ config, connectivity, database, scope, store, artifactIds });
  } finally { connectivity.close(); await rm(root, { recursive: true, force: true }); }
}

test("project deletion removes its videos and history, preserving other projects and account media", async () => {
  await withProjectFixture(async ({ connectivity, database, scope, store, artifactIds }) => {
    database.prepare(`INSERT INTO production_jobs (
      job_id, owner_account_id, project_id, captured_revision_id, settings_json, submitted_at_utc, state, attempt_count
    ) VALUES ('running-job', 'owner', 'project', 'project-revision', ?, '2026-11-29T15:00:00.000Z', 'processing', 1)`)
      .run(JSON.stringify(settings));
    const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, scope, {}, store);
    assert.equal(await projects.deleteOwnedProject("other-owner", "project"), false);
    assert.equal(database.prepare("SELECT count(*) FROM production_jobs").pluck().get(), 3);
    assert.equal(await projects.deleteOwnedProject("owner", "project"), true);
    assert.equal(database.prepare("SELECT count(*) FROM production_jobs WHERE project_id = 'project'").pluck().get(), 0);
    assert.equal(database.prepare("SELECT count(*) FROM project_revisions WHERE project_id = 'project'").pluck().get(), 0);
    assert.equal(database.prepare("SELECT count(*) FROM media_sources").pluck().get(), 1);
    assert.equal(database.prepare("SELECT count(*) FROM project_templates").pluck().get(), 1);
    assert.equal(database.prepare("SELECT count(*) FROM production_artifact_deletions").pluck().get(), 0);
    await assert.rejects(store.readFinalizedArtifact(artifactIds.get("project")), { code: "ENOENT" });
    const otherVideo = await store.readFinalizedArtifact(artifactIds.get("other-project"));
    const otherBytes = [];
    for await (const chunk of otherVideo) otherBytes.push(chunk);
    assert.equal(Buffer.concat(otherBytes).toString(), "finished video");
    const source = await store.readObject("source-object");
    const sourceBytes = [];
    for await (const chunk of source) sourceBytes.push(chunk);
    assert.equal(Buffer.concat(sourceBytes).toString(), "source bytes");
    assert.deepEqual(database.pragma("foreign_key_check"), []);
  });
});

test("project deletion preserves revisions retained by portable packages", async () => {
  await withProjectFixture(async ({ connectivity, database, scope, store }) => {
    database.prepare("INSERT INTO portable_project_packages VALUES ('package', 'owner', 'project-revision', 'Project.zip', 'package-object')").run();
    const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, scope, {}, store);
    assert.equal(await projects.deleteOwnedProject("owner", "project"), true);
    assert.equal(database.prepare("SELECT count(*) FROM project_revisions WHERE revision_id = 'project-revision'").pluck().get(), 1);
    assert.equal(database.prepare("SELECT count(*) FROM portable_project_packages").pluck().get(), 1);
    assert.deepEqual(database.pragma("foreign_key_check"), []);
  });
});

test("failed artifact cleanup remains durable and can be resumed after restart", async () => {
  await withProjectFixture(async ({ connectivity, database, scope, store, artifactIds }) => {
    const unavailableStore = { removeArtifact: async () => { throw new Error("storage temporarily unavailable"); } };
    const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, scope, {}, unavailableStore);
    await assert.rejects(projects.deleteOwnedProject("owner", "project"), /storage temporarily unavailable/);
    assert.equal(database.prepare("SELECT count(*) FROM personal_projects WHERE project_id = 'project'").pluck().get(), 0);
    assert.equal(database.prepare("SELECT count(*) FROM production_artifact_deletions").pluck().get(), 1);
    const recovered = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, scope, {}, store);
    await recovered.flushProductionArtifactDeletions();
    await recovered.flushProductionArtifactDeletions();
    assert.equal(database.prepare("SELECT count(*) FROM production_artifact_deletions").pluck().get(), 0);
    await assert.rejects(store.readFinalizedArtifact(artifactIds.get("project")), { code: "ENOENT" });
  });
});

test("a ninety-second saved revision is accepted for production with a safe filename", async () => {
  await withProjectFixture(async ({ connectivity, database, scope, store }) => {
    const session = createEditingSession();
    try {
      const sourceRow = database.prepare("SELECT * FROM media_sources WHERE source_id = 'source'").get();
      const source = { sourceId: "source", ownerAccountId: "owner", filename: sourceRow.filename,
        metadata: JSON.parse(sourceRow.metadata_json), storageObjectId: sourceRow.storage_object_id };
      const inserted = session.authoring.insertReadySource({
        projectId: session.projectId, sourceId: "source", trackId: "picture", startFrame: 0,
        sourceCollection: { accountId: "owner", state: "confirmed", sources: [{ ...source, kind: "video" }] },
      });
      assert.equal(inserted.accepted, true);
      const projects = new ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager(connectivity, scope,
        { readReadyOwnedSource: async () => source }, store);
      const saved = await projects.appendRevision("owner", "project", "project-revision", inserted.composition);
      const principal = { accountId: "owner" };
      const lifecycle = new ProductionJobLifecycleDataAccessManager(new SqliteProductionJobLifecycleRepository(connectivity), scope);
      const controller = new ProductionLifecycleController({
        resolveAuthenticatedPrincipal: async () => principal,
        executeProtectedOperation: async (_request, _principal, _operation, _identity, handler) => handler(principal),
      }, lifecycle, {
        readProductionRevisionForSubmission: (owner, projectId, revisionId) => projects.readOwnedRevision(owner.accountId, projectId, revisionId),
      });
      let statusCode;
      let body;
      const reply = { code(value) { statusCode = value; return this; }, send(value) { body = value; } };
      await controller.submitProduction({ id: "test-request", headers: {}, body: {
        project_id: "project", revision_id: saved.revisionId, settings,
      } }, reply);
      assert.equal(statusCode, 202, JSON.stringify(body));
      assert.equal(body.state, "queued");
      assert.equal(body.output_filename, "Old_cut_.mp4");
      assert.equal(database.prepare("SELECT count(*) FROM production_jobs WHERE captured_revision_id = ?").pluck().get(saved.revisionId), 1);
    } finally { session.dispose(); }
  });
});

test("a deleted running job cannot retain a just-finalized orphan artifact", async () => {
  const session = createEditingSession();
  try {
    const job = { jobId: "running", ownerAccountId: "owner", projectId: session.projectId, capturedRevisionId: "revision",
      submittedAtUtc: succeededJob.submitted_at_utc, settings, state: "processing", attemptCount: 0, capturedSourceIds: [] };
    const revision = { revisionId: "revision", composition: session.state.getProjectProjection(session.projectId).workingComposition };
    const removed = [];
    const lifecycle = { loadCapturedInputs: async () => ({ job, revision, sources: [] }), readCurrentJob: async () => null };
    const store = { createAttemptOutput: async () => ({ storageObjectId: "orphan", privateOutputPath: "unused" }),
      finalizeAttemptOutput: async () => {}, removeArtifact: async (identity) => { removed.push(identity); },
      discardStagedAttemptOutput: async () => {},
    };
    const worker = new ProductionRenderWorker(lifecycle, new CompositionOutputEffectRenderer(), store, {
      render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    });
    worker.renderCapturedRevision = async () => [];
    worker.beginAttempt = async () => true;
    worker.invokeFFmpeg = () => new EventEmitter();
    worker.waitForChild = async () => 0;
    worker.finishProgressStream = async () => {};
    worker.verifyOutput = async () => true;
    worker.handleInterruptedAttempt = async () => {};
    let released = false;
    worker.releaseRenderSourceFiles = async () => { released = true; };
    await worker.processJobAttempt(job, 1);
    assert.deepEqual(removed, ["orphan"]);
    assert.equal(released, true);
    assert.equal(await worker.checkPersistedCancellation("running", 1), true);
  } finally { session.dispose(); }
});
