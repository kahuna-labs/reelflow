import type { FastifyReply, FastifyRequest } from "fastify";

export class FastifyRequestCorrelationHook {
  // 
  attachRequestCorrelation(
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    // Fastify's server-assigned request ID is stable for this request and is also
    // available to request-scoped error handling through request.id.
    reply.header("X-Request-ID", String(request.id));
  }

  // 
  // Worker-only events do not invoke this hook; it handles their associated HTTP exchanges.
  async onRequest(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    this.attachRequestCorrelation(request, reply);
  }

  // 
  assignRequestId(request: FastifyRequest, reply: FastifyReply): void {
    this.attachRequestCorrelation(request, reply);
  }
}
