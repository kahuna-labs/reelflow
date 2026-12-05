import { open } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import type { RuntimeConfig } from "../config/runtimeConfig";

const demoStateRoot = "/home/admin/apps_backends/reelflow/demo-state";

export function registerDemoResetRoute(server: FastifyInstance, config: RuntimeConfig): void {
  if (process.env.DEMO_RESET_ENABLED !== "true") return;
  if (config.sqlite.file !== join(demoStateRoot, "reelflow.sqlite")) {
    throw new Error("Manual reset requires the dedicated demo database.");
  }

  server.post("/api/demo-reset", { bodyLimit: 1024 }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (request.headers.origin !== config.application.origin) {
      return reply.code(403).send({ message: "Demo reset access denied." });
    }

    // systemd watches this fixed path. The API does not run privileged commands.
    try {
      const marker = await open(join(demoStateRoot, "reset-requested"), "wx", 0o600);
      await marker.close();
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        request.log.error(error, "Could not queue the demo reset");
        return reply.code(503).send({ message: "Could not queue the demo reset." });
      }
    }
    return reply.code(202).send({ message: "Demo reset requested." });
  });
}
