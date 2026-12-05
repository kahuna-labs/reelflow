import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const fixturePath = join(
  repositoryRoot,
  "tests/fixtures/composition-preview-layer-compositing.html",
);
const compositorPath = join(
  repositoryRoot,
  "frontend/src/controllers/editor/composition-preview-layer-compositor.mjs",
);

function findChromium() {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter((candidate) => candidate !== undefined);

  const playwrightCache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(playwrightCache)) {
    for (const directory of readdirSync(playwrightCache).sort().reverse()) {
      candidates.push(
        join(playwrightCache, directory, "chrome-linux64/chrome"),
        join(playwrightCache, directory, "chrome-linux/chrome"),
      );
    }
  }

  const executable = candidates.find((candidate) => existsSync(candidate));
  if (executable === undefined) {
    throw new Error(
      "Chromium is required for this browser-canvas test; set CHROME_BIN to its executable.",
    );
  }
  return executable;
}

function runChromium(executable, url) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "--headless",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-extensions",
        "--dump-dom",
        url,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    let output = "";
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 15000);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      if (timedOut) {
        reject(new Error("Chromium exceeded the 15 second test timeout."));
      } else if (code !== 0) {
        reject(new Error(`Chromium exited with ${signal ?? code}: ${output}`));
      } else {
        resolve(output);
      }
    });
  });
}

test(
  "composition preview layers preserve source-over transparency in Chromium",
  async () => {
    // The ephemeral server only lets Chromium import the production compositor as an ES module.
    // The fixture uses real browser Canvas APIs and synthetic pixels; it creates no project or media records.
    const server = createServer((request, response) => {
      if (request.url === "/") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(readFileSync(fixturePath));
        return;
      }
      if (
        request.url ===
        "/frontend/src/controllers/editor/composition-preview-layer-compositor.mjs"
      ) {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(readFileSync(compositorPath));
        return;
      }
      response.writeHead(404);
      response.end();
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });

    try {
      const address = server.address();
      assert.ok(address !== null && typeof address !== "string");
      const output = await runChromium(
        findChromium(),
        `http://127.0.0.1:${address.port}/`,
      );
      assert.match(output, /data-result="pass"/);
      assert.match(output, /PASS: visual layers composite bottom-to-top/);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  },
);
