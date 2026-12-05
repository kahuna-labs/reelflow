import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import Database from "better-sqlite3";

import { ProductionJobLifecycleDataAccessManager_A } from "../backend/src/worker/data-access/production-job-lifecycle-data-access-manager.ts";
import { SqliteConnectivityProvider_A } from "../backend/src/worker/persistence/sqlite-connectivity-provider.ts";
import { SqliteTransactionScope_A } from "../backend/src/worker/persistence/sqlite-transaction-scope.ts";

const execFileAsync = promisify(execFile);
const repoRoot = new URL("../", import.meta.url).pathname;
const imageWidth = 640;
const imageHeight = 360;
const apiOriginBase = "http://127.0.0.1";

function projectComposition(sourceId) {
  return {
    canvas: {
      width: 1280,
      height: 720,
      backgroundColor: { red: 12, green: 18, blue: 32 },
    },
    frameRate: 24,
    tracks: [
      {
        trackId: "picture-track",
        kind: "visual",
        name: "Picture",
        locked: false,
        muted: false,
        visible: true,
      },
    ],
    clips: [
      {
        kind: "image",
        clipId: "picture-clip",
        trackId: "picture-track",
        interval: { startFrame: 0, durationFrames: 48 },
        sourceId,
        visual: {
          xPercent: 50,
          yPercent: 50,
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
      },
    ],
    transitions: [],
  };
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function startNpm(args, env) {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const child = spawn(npmCommand, args, {
    cwd: repoRoot,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.outputText = () => output;
  return child;
}

async function terminateProcess(child, graceMs = 8000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {}
  const exited = once(child, "close").then(() => true);
  if (await Promise.race([exited, new Promise((resolve) => setTimeout(() => resolve(false), graceMs))])) return;
  try {
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch {}
  await exited;
}

async function waitForApi(apiOrigin, processRef) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (processRef.exitCode !== null) {
      throw new Error(`API process exited early: ${processRef.outputText()}`);
    }
    try {
      const response = await fetch(`${apiOrigin}/api/production/readiness`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`API process did not become ready: ${processRef.outputText()}`);
}

async function apiJson(apiOrigin, path, options = {}, cookie) {
  const headers = new Headers(options.headers ?? {});
  if (cookie !== undefined) headers.set("cookie", cookie);
  if (["POST", "PATCH", "DELETE"].includes(options.method ?? "GET")) {
    headers.set("origin", options.origin);
  }
  let body = options.body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(body);
  }
  const response = await fetch(`${apiOrigin}${path}`, {
    method: options.method,
    headers,
    body,
  });
  const text = await response.text();
  let parsed;
  try { parsed = text.length === 0 ? null : JSON.parse(text); }
  catch { parsed = text; }
  return { response, data: parsed };
}

async function createSignedInAccount(apiOrigin, origin, email) {
  const registered = await apiJson(apiOrigin, "/api/accounts", {
    method: "POST",
    origin,
    body: { email, password: "render-worker-acceptance-password" },
  });
  assert.equal(registered.response.status, 201, JSON.stringify(registered.data));
  const signedIn = await apiJson(apiOrigin, "/api/sessions", {
    method: "POST",
    origin,
    body: { email, password: "render-worker-acceptance-password" },
  });
  assert.equal(signedIn.response.status, 200, JSON.stringify(signedIn.data));
  const cookie = signedIn.response.headers.get("set-cookie")?.match(/reelflow_session=[^;]+/)?.[0];
  assert.ok(cookie, "Sign-in did not establish its session cookie.");
  return { accountId: signedIn.data.account_id, cookie };
}

async function createProjectAndRevision(apiOrigin, origin, cookie, imagePath) {
  const created = await apiJson(apiOrigin, "/api/projects", {
    method: "POST",
    origin,
    body: { name: "Render worker project", frameRate: 24 },
  }, cookie);
  assert.equal(created.response.status, 201, JSON.stringify(created.data));

  const form = new FormData();
  form.append("file", new Blob([await readFile(imagePath)], { type: "image/png" }), "worker-fixture.png");
  const uploaded = await apiJson(apiOrigin, "/api/media/sources", {
    method: "POST",
    origin,
    body: form,
  }, cookie);
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  assert.equal(uploaded.data.kind, "image");
  assert.equal(uploaded.data.metadata.width, imageWidth);
  assert.equal(uploaded.data.metadata.height, imageHeight);

  const composition = projectComposition(uploaded.data.source_id);
  const saved = await apiJson(apiOrigin, `/api/projects/${created.data.project_id}/revisions`, {
    method: "POST",
    origin,
    body: {
      revision_id: created.data.revision_id,
      composition,
    },
  }, cookie);
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  return {
    projectId: created.data.project_id,
    revisionId: saved.data.revision_id,
    sourceId: uploaded.data.source_id,
  };
}

async function submitProduction(apiOrigin, origin, cookie, projectId, revisionId, outputFilename) {
  const settings = {
    outputFilename,
    resolution: { width: 1280, height: 720 },
    frameRate: 24,
    quality: "draft",
  };
  const submitted = await apiJson(apiOrigin, "/api/production-jobs", {
    method: "POST",
    origin,
    headers: { "idempotency-key": `worker-${outputFilename}` },
    body: {
      project_id: projectId,
      revision_id: revisionId,
      settings,
    },
  }, cookie);
  assert.equal(submitted.response.status, 202, JSON.stringify(submitted.data));
  assert.equal(submitted.data.revision_id, revisionId);
  assert.equal(submitted.data.state, "queued");
  assert.deepEqual(submitted.data.settings, settings);
  return submitted.data;
}

async function waitForTerminalJob(apiOrigin, jobId, cookie, worker) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    if (worker.exitCode !== null) {
      throw new Error(`Worker exited before job completion: ${worker.outputText()}`);
    }
    const status = await apiJson(apiOrigin, `/api/production-jobs/${jobId}`, {}, cookie);
    assert.equal(status.response.status, 200, JSON.stringify(status.data));
    if (["succeeded", "failed", "canceled"].includes(status.data.state)) {
      return status.data;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Worker did not finish ${jobId}. ${worker.outputText()}`);
}

function lifecycleManager(config) {
  const connectivity = new SqliteConnectivityProvider_A(config);
  const transactionScope = new SqliteTransactionScope_A(connectivity);
  return {
    connectivity,
    lifecycle: new ProductionJobLifecycleDataAccessManager_A(connectivity, transactionScope),
  };
}

async function verifyArtifact(apiOrigin, job, ownerCookie, otherCookie, directory) {
  const artifactPath = `/api/production-jobs/${job.job_id}/artifact`;
  const ownerDownload = await fetch(`${apiOrigin}${artifactPath}`, {
    headers: { cookie: ownerCookie },
  });
  assert.equal(ownerDownload.status, 200);
  assert.match(ownerDownload.headers.get("content-type") ?? "", /video\/mp4/i);
  const outputPath = join(directory, job.output_filename);
  const bytes = Buffer.from(await ownerDownload.arrayBuffer());
  assert.ok(bytes.length > 1000, "The finalized MP4 is unexpectedly small.");
  await writeFile(outputPath, bytes);

  const foreignDownload = await fetch(`${apiOrigin}${artifactPath}`, {
    headers: { cookie: otherCookie },
  });
  assert.equal(foreignDownload.status, 404);

  const probe = await execFileAsync("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=codec_name,width,height,pix_fmt,r_frame_rate",
    "-of", "json", outputPath,
  ], { timeout: 30000, maxBuffer: 1000000 });
  const video = JSON.parse(probe.stdout).streams[0];
  assert.deepEqual(
    { codec_name: video.codec_name, width: video.width, height: video.height, pix_fmt: video.pix_fmt, r_frame_rate: video.r_frame_rate },
    { codec_name: "h264", width: 1280, height: 720, pix_fmt: "yuv420p", r_frame_rate: "24/1" },
  );
  const fullProbe = await execFileAsync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", outputPath], {
    timeout: 30000,
    maxBuffer: 1000000,
  });
  const streams = JSON.parse(fullProbe.stdout).streams;
  assert.equal(streams.some((stream) => stream.codec_type === "audio"), false, "Silent image fixture must not add an audio track.");
  await execFileAsync("ffmpeg", ["-v", "error", "-i", outputPath, "-f", "null", "-"], {
    timeout: 30000,
    maxBuffer: 1000000,
  });
  return outputPath;
}

test("the render-worker entrypoint processes queued and recovered durable jobs", { timeout: 240000 }, async () => {
  assert.ok(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe"));
  const directory = await mkdtemp(join(tmpdir(), "reelflow-worker-entrypoint-"));
  const sqliteFile = join(directory, "worker.sqlite");
  const sourceRoot = join(directory, "source-package");
  const artifactRoot = join(directory, "production");
  const imagePath = join(directory, "fixture.png");
  const apiPort = await freePort();
  const apiOrigin = `${apiOriginBase}:${apiPort}`;
  const appOrigin = "http://127.0.0.1:5173";
  const env = {
    ...process.env,
    APP_ORIGIN: appOrigin,
    API_ORIGIN: apiOrigin,
    APP_LISTEN_PORT: String(apiPort),
    SQLITE_FILE: sqliteFile,
    PRIVATE_STORAGE_SOURCE_AND_PACKAGE_ROOT: sourceRoot,
    PRIVATE_STORAGE_PRODUCTION_ARTIFACT_ROOT: artifactRoot,
    FFMPEG_PATH: "/usr/bin/ffmpeg",
    FFPROBE_PATH: "/usr/bin/ffprobe",
  };
  let api;
  const workers = [];
  try {
    await execFileAsync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", `color=c=navy:s=${imageWidth}x${imageHeight}`,
      "-frames:v", "1", "-y", imagePath,
    ], { timeout: 30000 });

    api = startNpm(["run", "start:api"], env);
    await waitForApi(apiOrigin, api);
    const owner = await createSignedInAccount(apiOrigin, appOrigin, "worker-owner@example.test");
    const other = await createSignedInAccount(apiOrigin, appOrigin, "worker-other@example.test");
    const project = await createProjectAndRevision(apiOrigin, appOrigin, owner.cookie, imagePath);

    const queuedJob = await submitProduction(
      apiOrigin, appOrigin, owner.cookie, project.projectId, project.revisionId, "worker-queued.mp4",
    );
    const workerA = startNpm(["run", "start:worker", "--workspace", "@reelflow/server"], env);
    workers.push(workerA);
    const queuedResult = await waitForTerminalJob(apiOrigin, queuedJob.job_id, owner.cookie, workerA);
    assert.equal(queuedResult.state, "succeeded", JSON.stringify(queuedResult));
    assert.equal(queuedResult.job_id, queuedJob.job_id);
    assert.equal(queuedResult.revision_id, project.revisionId);
    await verifyArtifact(apiOrigin, queuedResult, owner.cookie, other.cookie, directory);
    await terminateProcess(workerA);

    const recoveredJob = await submitProduction(
      apiOrigin, appOrigin, owner.cookie, project.projectId, project.revisionId, "worker-recovered.mp4",
    );
    const workerConfig = {
      application: { origin: appOrigin, api_origin: apiOrigin, listen_host: "127.0.0.1", listen_port: apiPort },
      sqlite: { file: sqliteFile },
      private_storage: { source_and_package_root: sourceRoot, production_artifact_root: artifactRoot },
      render_tools: { ffmpeg: "/usr/bin/ffmpeg", ffprobe: "/usr/bin/ffprobe" },
    };
    const interruptedWorker = lifecycleManager(workerConfig);
    const interrupted = await interruptedWorker.lifecycle.claimNextEligibleJob(3);
    assert.equal(interrupted?.jobId, recoveredJob.job_id);
    assert.equal(interrupted?.state, "processing");
    assert.equal(await interruptedWorker.lifecycle.recordAttemptStart(interrupted.jobId, interrupted.attemptCount + 1), true);
    const capturedBeforeRecovery = await interruptedWorker.lifecycle.loadCapturedInputs(recoveredJob.job_id);
    assert.equal(capturedBeforeRecovery?.job.capturedRevisionId, project.revisionId);
    assert.deepEqual(capturedBeforeRecovery?.job.settings, recoveredJob.settings);
    assert.deepEqual(capturedBeforeRecovery?.revision.sourceIds, [project.sourceId]);
    interruptedWorker.connectivity.getConnection().close();

    const lock = new Database(sqliteFile);
    lock.exec("BEGIN IMMEDIATE");
    const workerB = startNpm(["run", "start:worker", "--workspace", "@reelflow/server"], env);
    workers.push(workerB);
    await new Promise((resolve) => setTimeout(resolve, 6200));
    const rowWhileRecoveryBlocked = new Database(sqliteFile, { readonly: true });
    const blockedState = rowWhileRecoveryBlocked.prepare(
      "SELECT job_id, captured_revision_id, state, attempt_count FROM production_jobs WHERE job_id = ?",
    ).get(recoveredJob.job_id);
    rowWhileRecoveryBlocked.close();
    assert.deepEqual(blockedState, {
      job_id: recoveredJob.job_id,
      captured_revision_id: project.revisionId,
      state: "processing",
      attempt_count: 1,
    }, "A blocked startup recovery must retain the original row without dispatching it.");
    lock.exec("ROLLBACK");
    lock.close();

    const recoveredResult = await waitForTerminalJob(apiOrigin, recoveredJob.job_id, owner.cookie, workerB);
    assert.equal(recoveredResult.state, "succeeded", JSON.stringify(recoveredResult));
    assert.equal(recoveredResult.job_id, recoveredJob.job_id);
    assert.equal(recoveredResult.revision_id, project.revisionId);
    assert.equal(recoveredResult.attempts, 2, "Recovery must continue the existing logical job attempt history.");
    const afterRecoveryManager = lifecycleManager(workerConfig);
    const capturedAfterRecovery = await afterRecoveryManager.lifecycle.loadCapturedInputs(recoveredJob.job_id);
    assert.equal(capturedAfterRecovery?.job.jobId, recoveredJob.job_id);
    assert.equal(capturedAfterRecovery?.job.capturedRevisionId, project.revisionId);
    assert.deepEqual(capturedAfterRecovery?.job.settings, recoveredJob.settings);
    assert.deepEqual(capturedAfterRecovery?.revision.sourceIds, [project.sourceId]);
    afterRecoveryManager.connectivity.getConnection().close();
    await verifyArtifact(apiOrigin, recoveredResult, owner.cookie, other.cookie, directory);
    await terminateProcess(workerB);

    const missingDbFile = join(directory, "missing.sqlite");
    const missingDbWorker = startNpm(["run", "start:worker", "--workspace", "@reelflow/server"], {
      ...env,
      SQLITE_FILE: missingDbFile,
    });
    const [missingDbExit] = await once(missingDbWorker, "close");
    assert.notEqual(missingDbExit, 0, missingDbWorker.outputText());
    assert.equal(existsSync(missingDbFile), false, "Worker must not create an unavailable shared database.");

    const finalDb = new Database(sqliteFile, { readonly: true });
    const finalRows = finalDb.prepare(
      "SELECT job_id, captured_revision_id, state FROM production_jobs WHERE project_id = ? ORDER BY submitted_at_utc, job_id",
    ).all(project.projectId);
    finalDb.close();
    assert.equal(finalRows.length, 2, "Worker recovery must not replace or duplicate accepted jobs.");
    assert.deepEqual(finalRows.map((row) => row.job_id), [queuedJob.job_id, recoveredJob.job_id]);
    assert.deepEqual(finalRows.map((row) => row.captured_revision_id), [project.revisionId, project.revisionId]);
    assert.deepEqual(finalRows.map((row) => row.state), ["succeeded", "succeeded"]);
    console.log(JSON.stringify({
      queued: { jobId: queuedResult.job_id, revisionId: queuedResult.revision_id, state: queuedResult.state },
      recovered: { jobId: recoveredResult.job_id, revisionId: recoveredResult.revision_id, attempts: recoveredResult.attempts },
      ffmpeg: "/usr/bin/ffmpeg",
      ffprobe: "/usr/bin/ffprobe",
      ownerOnlyArtifacts: true,
      recoverableRowsRetainedWhileInitializationRetried: true,
      missingDatabaseRejectedBeforeWork: true,
    }));
  } finally {
    for (const worker of workers.reverse()) await terminateProcess(worker);
    if (api !== undefined) await terminateProcess(api);
    await rm(directory, { recursive: true, force: true });
  }
});
