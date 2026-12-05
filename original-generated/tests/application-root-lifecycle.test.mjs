import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const repoRoot = new URL("../", import.meta.url).pathname;
const vitePath = new URL("../node_modules/vite/bin/vite.js", import.meta.url).pathname;
const harnessUrl = "http://127.0.0.1:4189/tests/application-root-lifecycle-harness.html";
const chromiumCandidates = [
  process.env.CHROMIUM_BIN,
  "/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  "/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-linux/headless_shell",
].filter(Boolean);
const chromiumPath = chromiumCandidates.find((path) => existsSync(path));

test("ApplicationRoot reassessment and release lifecycle in Chromium", { timeout: 30000 }, async () => {
  assert.ok(chromiumPath, "Set CHROMIUM_BIN to a Chromium executable to run this browser lifecycle test.");

  const vite = spawn(process.execPath, [
    vitePath,
    "--config",
    "tests/application-root-lifecycle.vite.config.mjs",
    "--host",
    "127.0.0.1",
    "--port",
    "4189",
    "--strictPort",
  ], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  let viteOutput = "";
  vite.stdout.setEncoding("utf8").on("data", (chunk) => { viteOutput += chunk; });
  vite.stderr.setEncoding("utf8").on("data", (chunk) => { viteOutput += chunk; });

  let browser;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (vite.exitCode !== null) break;
      try {
        const response = await fetch(harnessUrl);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {}
      await delay(100);
    }
    assert.ok(ready, `Vite harness did not become ready. ${viteOutput}`);

    browser = spawn(chromiumPath, [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-extensions",
      "--no-first-run",
      "--dump-dom",
      "--virtual-time-budget=8000",
      harnessUrl,
    ], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let errors = "";
    browser.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    browser.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
    const exitCode = await new Promise((resolve, reject) => {
      browser.once("error", reject);
      browser.once("close", resolve);
    });
    assert.equal(exitCode, 0, `Chromium failed: ${errors}`);
    assert.match(output, /<pre id="result" data-status="passed">/);
    assert.doesNotMatch(output, /data-status="failed"/);
  } finally {
    browser?.kill("SIGTERM");
    vite.kill("SIGTERM");
    const close = (process) =>
      process.exitCode !== null || process.signalCode !== null
        ? Promise.resolve()
        : new Promise((resolve) => process.once("close", resolve));
    await Promise.all([
      close(vite),
      browser === undefined ? Promise.resolve() : close(browser),
    ]);
  }
});
