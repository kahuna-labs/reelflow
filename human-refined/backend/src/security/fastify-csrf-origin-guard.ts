import type { FastifyRequest } from "fastify";
import type { RuntimeConfig } from "../config/runtimeConfig";
import type { AccessControlContract } from "./accessControl";

export class FastifyCsrfOriginGuard {
  constructor(
    private readonly accessControl: AccessControlContract,
    private readonly runtimeConfig: RuntimeConfig,
  ) {}

  validateUnsafeRequestOrigin(
    request: FastifyRequest,
    configuredApplicationOrigin: string,
  ): void {
    // 
    const headers = new Headers();

    for (const name of Object.keys(request.headers)) {
      const value = request.headers[name];

      if (typeof value === "string") {
        headers.append(name, value);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(name, item);
        }
      }
    }

    const webRequest = new Request(
      new URL(request.url, this.runtimeConfig.application.api_origin),
      {
        method: request.method,
        headers,
      },
    );

    // FastifyApiRegistrationHost invokes this guard before template-rename dispatch.
    this.accessControl.validateUnsafeOrigin(
      webRequest,
      configuredApplicationOrigin,
    );
  }
}
