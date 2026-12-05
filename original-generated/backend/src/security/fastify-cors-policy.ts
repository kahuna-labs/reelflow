import cors from "@fastify/cors";
import type { FastifyInstance } from "fastify";

import type { RuntimeConfig } from "../config/runtimeConfig";

const allowedRequestHeaders = ["Content-Type", "Idempotency-Key"];
const exposedResponseHeaders = ["Content-Disposition", "X-Request-ID"];

export class FastifyCorsPolicy {
  constructor(private readonly runtimeConfig: RuntimeConfig) {}

  async register(
    server: FastifyInstance,
    allowedMethods: readonly string[],
  ): Promise<void> {
    const applicationOrigin = this.runtimeConfig.application.origin;

    await server.register(cors, {
      origin: (requestOrigin, callback) => {
        callback(
          null,
          requestOrigin === applicationOrigin ? applicationOrigin : false,
        );
      },
      credentials: true,
      methods: [...allowedMethods],
      allowedHeaders: allowedRequestHeaders,
      exposedHeaders: exposedResponseHeaders,
    });
  }
}
