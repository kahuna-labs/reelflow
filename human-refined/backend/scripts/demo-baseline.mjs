import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync,
  mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statSync, unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const baseline = fileURLToPath(new URL("../demo-baseline", import.meta.url));
const databaseName = "reelflow.sqlite";
const stateRoot = "/home/admin/apps_backends/reelflow/demo-state";
const databasePath = join(stateRoot, databaseName);
const privateRoot = join(stateRoot, "private");
const productionRoot = join(stateRoot, "production");
process.umask(0o077);

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function requiredFiles(database) {
  const objects = database.prepare(`
    SELECT storage_object_id FROM media_sources
    UNION SELECT storage_object_id FROM portable_project_packages
  `).all();
  const artifacts = database.prepare(`
    SELECT artifact_id FROM production_jobs WHERE state = 'succeeded'
  `).all();
  return {
    private: objects.map(({ storage_object_id }) => `${hash(storage_object_id)}.object`),
    production: artifacts.map(({ artifact_id }) => join(hash(artifact_id), "artifact.mp4")),
  };
}

function validateDatabase(database) {
  if (database.pragma("quick_check", { simple: true }) !== "ok" ||
      database.pragma("foreign_key_check").length !== 0) {
    throw new Error("The demo baseline failed SQLite integrity checks.");
  }
}

function sync(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function copyAtomically(source, destination) {
  const directory = dirname(destination);
  mkdirSync(directory, { recursive: true });
  const staged = join(directory, `.demo-${randomUUID()}`);
  try {
    copyFileSync(source, staged, constants.COPYFILE_EXCL);
    chmodSync(staged, 0o600);
    sync(staged);
    renameSync(staged, destination);
    sync(directory);
  } finally {
    rmSync(staged, { force: true });
  }
}

async function capture(sourceDatabase, privateRoot, productionRoot) {
  if (existsSync(baseline)) throw new Error("A demo baseline already exists. Move it aside before capturing a new one.");
  const staged = mkdtempSync(`${baseline}.`);
  try {
    const stagedDatabase = join(staged, databaseName);
    const source = new Database(sourceDatabase, { readonly: true, fileMustExist: true });
    try { await source.backup(stagedDatabase); } finally { source.close(); }

    const snapshot = new Database(stagedDatabase, { fileMustExist: true });
    let files;
    try {
      if (snapshot.prepare("SELECT 1 FROM production_jobs WHERE state IN ('queued', 'processing') LIMIT 1").get()) {
        throw new Error("Wait for queued and active renders to finish before capturing the demo.");
      }
      snapshot.pragma("journal_mode = DELETE");
      snapshot.pragma("secure_delete = ON");
      snapshot.exec("DELETE FROM sessions; VACUUM");
      validateDatabase(snapshot);
      files = requiredFiles(snapshot);
    } finally {
      snapshot.close();
    }

    for (const [kind, root] of [["private", privateRoot], ["production", productionRoot]]) {
      for (const file of files[kind]) copyAtomically(join(root, file), join(staged, kind, file));
    }
    chmodSync(stagedDatabase, 0o600);
    sync(stagedDatabase);
    renameSync(staged, baseline);
    sync(dirname(baseline));
    console.log(`Saved demo baseline with ${files.private.length} media/package objects and ${files.production.length} rendered files.`);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

function checkDemoPaths() {
  const expected = {
    SQLITE_FILE: databasePath,
    PRIVATE_STORAGE_SOURCE_AND_PACKAGE_ROOT: privateRoot,
    PRIVATE_STORAGE_PRODUCTION_ARTIFACT_ROOT: productionRoot,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (process.env[key] !== value) throw new Error(`Set ${key} to the dedicated demo path ${value}.`);
  }
}

function checkBaseline() {
  const snapshotPath = join(baseline, databaseName);
  const snapshot = new Database(snapshotPath, { readonly: true, fileMustExist: true });
  let files;
  try {
    validateDatabase(snapshot);
    files = requiredFiles(snapshot);
  } finally {
    snapshot.close();
  }
  for (const [kind, names] of Object.entries(files)) {
    for (const file of names) {
      const source = join(baseline, kind, file);
      if (!statSync(source, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`Missing baseline object: ${kind}/${file}`);
      }
    }
  }
  return { snapshotPath, files };
}

function restore() {
  const requestPath = join(stateRoot, "reset-requested");
  try { unlinkSync(requestPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
  checkDemoPaths();

  const { snapshotPath, files } = checkBaseline();
  for (const [kind, root] of [["private", privateRoot], ["production", productionRoot]]) {
    for (const file of files[kind]) {
      const source = join(baseline, kind, file);
      const destination = join(root, file);
      if (!existsSync(destination)) copyAtomically(source, destination);
    }
  }

  // Both demo services must be stopped. Recover any prior SQLite journal and
  // checkpoint WAL before publishing a new database at the same filename.
  if (existsSync(databasePath)) {
    const live = new Database(databasePath, { fileMustExist: true, timeout: 0 });
    try {
      if (live.pragma("journal_mode = DELETE", { simple: true }) !== "delete") {
        throw new Error("Could not close the demo database journal.");
      }
    } finally {
      live.close();
    }
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (existsSync(`${databasePath}${suffix}`)) throw new Error("The demo database has an active SQLite sidecar.");
  }
  copyAtomically(snapshotPath, databasePath);
  console.log("Demo database restored.");
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "capture" && args.length === 3) {
    await capture(...args.map((path) => resolve(path)));
  } else if (command === "restore" && args.length === 0) {
    restore();
  } else if (command === "check-baseline" && args.length === 0) {
    const { files } = checkBaseline();
    console.log(`Demo baseline is valid: ${files.private.length} media/package objects and ${files.production.length} rendered files.`);
  } else if (command === "check-live" && args.length === 0) {
    checkDemoPaths();
    if (!statSync(databasePath, { throwIfNoEntry: false })?.size) {
      throw new Error("Restore the demo baseline before starting the API or worker.");
    }
  } else {
    throw new Error("Use capture <database> <private-storage> <production-storage>, check-baseline, or restore via the demo reset service.");
  }
} catch (error) {
  console.error(`Demo baseline: ${error.message}`);
  process.exitCode = 1;
}
