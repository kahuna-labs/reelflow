import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import test from "node:test";

import type { RuntimeConfig } from "../backend/src/config/runtimeConfig.ts";
import { FastifyApiRegistrationHost } from "../backend/src/api/fastify-api-registration-host.ts";
import { FastifyHttpOutcomeMapper } from "../backend/src/api/fastify-http-outcome-mapper.ts";
import { FastifyRequestCorrelationHook } from "../backend/src/api/fastify-request-correlation-hook.ts";
import { ProductionReadinessHandler } from "../backend/src/api/production/production-readiness-handler.ts";
import { startApplicationServer } from "../backend/src/api/application-server-runtime.ts";
import { FastifyCorsPolicy } from "../backend/src/security/fastify-cors-policy.ts";

const documentedRoutes = [
  ["GET", "/api/projects"],
  ["GET", "/api/projects/:project_id"],
  ["POST", "/api/accounts"],
  ["POST", "/api/sessions"],
  ["POST", "/api/session/logout"],
  ["POST", "/api/projects"],
  ["POST", "/api/projects/from-template"],
  ["POST", "/api/projects/:project_id/duplicate"],
  ["PATCH", "/api/projects/:project_id"],
  ["DELETE", "/api/projects/:project_id"],
  ["POST", "/api/projects/:project_id/revisions"],
  ["POST", "/api/projects/:project_id/packages"],
  ["GET", "/api/projects/:project_id/revision-identity"],
  ["GET", "/api/session/identity"],
  ["GET", "/api/templates"],
  ["GET", "/api/templates/:template_id"],
  ["POST", "/api/templates"],
  ["PATCH", "/api/templates/:template_id"],
  ["DELETE", "/api/templates/:template_id"],
  ["GET", "/api/media/sources"],
  ["POST", "/api/media/sources"],
  ["DELETE", "/api/media/sources/:source_id"],
  ["GET", "/api/media/sources/:source_id/preview"],
  ["GET", "/api/media/sources/:source_id/properties"],
  ["GET", "/api/media/sources/:source_id/representations/:representation_type"],
  ["GET", "/api/media/sources/:source_id/audio-preview"],
  ["GET", "/api/media/sources/:source_id/waveform"],
  ["POST", "/api/project-packages/import"],
  ["GET", "/api/project-packages/:package_id"],
  ["GET", "/api/production/readiness"],
  ["POST", "/api/production-jobs"],
  ["POST", "/api/production-jobs/:job_id/cancel"],
  ["GET", "/api/projects/:project_id/production-jobs"],
  ["GET", "/api/production-jobs/:job_id"],
  ["GET", "/api/production-jobs/:job_id/artifact"],
] as const;

function runtimeConfig(directory: string, port = 4174): RuntimeConfig {
  return {
    application: {
      origin: "http://127.0.0.1:5173",
      api_origin: "http://127.0.0.1:4174",
      listen_host: "127.0.0.1",
      listen_port: port,
    },
    sqlite: { file: join(directory, "application.sqlite") },
    private_storage: {
      source_and_package_root: join(directory, "private"),
      production_artifact_root: join(directory, "production"),
    },
    render_tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
  };
}

function createRegistrationHost(config: RuntimeConfig): FastifyApiRegistrationHost {
  const unused = {} as never;
  return new FastifyApiRegistrationHost(
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    new ProductionReadinessHandler(),
    unused,
    unused,
    unused,
    new FastifyRequestCorrelationHook(),
    new FastifyHttpOutcomeMapper(),
    config,
    new FastifyCorsPolicy(config),
    unused,
  );
}

test("Fastify registration binds the complete route set once and only before listen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reelflow-route-table-"));
  const config = runtimeConfig(directory);
  const routes = Fastify();
  const host = createRegistrationHost(config);
  try {
    assert.equal(
      new Set(documentedRoutes.map(([method, url]) => `${method} ${url}`)).size,
      documentedRoutes.length,
    );
    await host.register_backend_routes(routes);
    await routes.ready();
    for (const [method, url] of documentedRoutes) {
      assert.equal(routes.hasRoute({ method, url }), true, `missing ${method} ${url}`);
    }
    await assert.rejects(host.register_backend_routes(routes), /already been registered/);

    const duplicateRouteServer = Fastify();
    duplicateRouteServer.get("/api/projects", async () => ({}));
    try {
      await assert.rejects(
        createRegistrationHost(config).register_backend_routes(duplicateRouteServer),
        /Duplicate API route registration: GET \/api\/projects/,
      );
      await duplicateRouteServer.ready();
      assert.equal(
        duplicateRouteServer.hasRoute({ method: "GET", url: "/api/production/readiness" }),
        false,
      );
    } finally {
      await duplicateRouteServer.close();
    }

    const lateRouteServer = Fastify();
    try {
      await lateRouteServer.listen({ host: "127.0.0.1", port: 0 });
      await assert.rejects(
        createRegistrationHost(config).register_backend_routes(lateRouteServer),
        /cannot be registered after the server starts/,
      );
      assert.equal(
        lateRouteServer.hasRoute({ method: "GET", url: "/api/projects" }),
        false,
      );
    } finally {
      await lateRouteServer.close();
    }
  } finally {
    await routes.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("application startup serves readiness and correlated protected failures", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reelflow-api-runtime-"));
  const config = runtimeConfig(directory, 0);
  let server;
  try {
    server = await startApplicationServer(config);
    for (const [method, url] of documentedRoutes) {
      assert.equal(server.hasRoute({ method, url }), true, `missing ${method} ${url}`);
    }

    const readiness = await server.inject({
      method: "GET",
      url: "/api/production/readiness",
    });
    assert.equal(readiness.statusCode, 200);
    assert.deepEqual(readiness.json(), {});
    assert.ok(readiness.headers["x-request-id"]);

    const preflight = await server.inject({
      method: "OPTIONS",
      url: "/api/production-jobs/test-job/cancel",
      headers: {
        origin: config.application.origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "Content-Type, Idempotency-Key",
      },
    });
    assert.equal(preflight.statusCode, 204);
    assert.equal(
      preflight.headers["access-control-allow-origin"],
      config.application.origin,
    );
    assert.equal(preflight.headers["access-control-allow-credentials"], "true");
    const allowedMethods = preflight.headers["access-control-allow-methods"]
      ?.split(",")
      .map((method) => method.trim());
    assert.ok(allowedMethods?.includes("GET"));
    assert.ok(allowedMethods?.includes("HEAD"));
    assert.ok(allowedMethods?.includes("POST"));
    assert.ok(allowedMethods?.includes("PATCH"));
    assert.ok(allowedMethods?.includes("DELETE"));
    const allowedHeaders = preflight.headers["access-control-allow-headers"]
      ?.toLowerCase()
      .split(",")
      .map((header) => header.trim());
    assert.ok(allowedHeaders?.includes("content-type"));
    assert.ok(allowedHeaders?.includes("idempotency-key"));
    assert.match(
      preflight.headers["access-control-expose-headers"] ?? "",
      /Content-Disposition/i,
    );
    assert.match(
      preflight.headers["access-control-expose-headers"] ?? "",
      /X-Request-ID/i,
    );

    const foreignPreflight = await server.inject({
      method: "OPTIONS",
      url: "/api/production-jobs/test-job/cancel",
      headers: {
        origin: "https://foreign.example.test",
        "access-control-request-method": "POST",
        "access-control-request-headers": "Content-Type",
      },
    });
    assert.equal(foreignPreflight.statusCode, 404);
    assert.equal(foreignPreflight.headers["access-control-allow-origin"], undefined);

    const projects = await server.inject({ method: "GET", url: "/api/projects" });
    assert.equal(projects.statusCode, 401);
    assert.equal(projects.headers["x-request-id"], projects.json().correlationId);
    assert.equal(projects.json().code, "unauthenticated");
  } finally {
    if (server !== undefined) await server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
