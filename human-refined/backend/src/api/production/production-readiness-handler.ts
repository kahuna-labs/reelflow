import type { FastifyReply, FastifyRequest } from 'fastify';

export class ProductionReadinessHandler {
  async readiness(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
    reply.send({});
  }
}
