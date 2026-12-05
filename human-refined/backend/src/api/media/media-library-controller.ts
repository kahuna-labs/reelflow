import type { FastifyReply, FastifyRequest } from "fastify";

import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type { SourceMediaDeletionTransportResponse } from "../../contracts/transport/media";
import type { AuthenticatedRequestPrincipal } from "../../security/accessControl";
import type { ImmutableSourceMediaStorageDataAccessManager } from "../../data-access/immutable-source-media-storage-data-access-manager";

type ProtectedSourceDeleteRequest = FastifyRequest<{
  Params: { source_id: string };
}> & {
  authenticatedRequestPrincipal?: unknown;
};

function isAuthenticatedRequestPrincipal(
  value: unknown,
): value is AuthenticatedRequestPrincipal {
  return (
    typeof value === "object" &&
    value !== null &&
    "accountId" in value &&
    typeof value.accountId === "string" &&
    value.accountId.trim().length > 0
  );
}

export class MediaLibraryController {
  constructor(
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
  ) {}

  async deleteSource(
    request: FastifyRequest<{ Params: { source_id: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const sourceId = request.params.source_id;

    if (typeof sourceId !== "string" || sourceId.trim().length === 0) {
      this.sendError(request, reply, 422, "validation_error", "A source identity is required.");
      return;
    }

    const principal = (
      request as ProtectedSourceDeleteRequest
    ).authenticatedRequestPrincipal;

    // ProtectedOperationExecutionController attaches this request-scoped identity
    // only after resolving the session and obtaining a fresh owner permit.
    if (!isAuthenticatedRequestPrincipal(principal)) {
      this.sendError(request, reply, 401, "unauthenticated", "Authentication required");
      return;
    }

    try {
      const deletion =
        await this.immutableSourceMediaStorageDataAccessManager.deleteUnreferencedSourceWithOutcome(
          principal.accountId,
          sourceId,
        );

      if (deletion.outcome === "referenced") {
        this.sendError(
          request,
          reply,
          409,
          "source_referenced",
          "This source is still in use and cannot be deleted.",
        );
        return;
      }

      if (deletion.outcome === "not_found") {
        this.sendError(
          request,
          reply,
          404,
          "resource_unavailable",
          "Source is unavailable",
        );
        return;
      }

      const response: SourceMediaDeletionTransportResponse = {
        source_id: sourceId,
      };
      reply.code(200).send(response);
    } catch {
      // Storage and persistence details are private. The data-access manager
      // compensates failed byte/metadata coordination before control returns.
      this.sendError(
        request,
        reply,
        500,
        "source_deletion_failed",
        "The source could not be deleted.",
      );
    }
  }

  private sendError(
    request: FastifyRequest,
    reply: FastifyReply,
    statusCode: 401 | 404 | 409 | 422 | 500,
    code: string,
    message: string,
  ): void {
    const errorBody: HttpErrorTransportBody = {
      code,
      message,
      correlationId: request.id,
    };

    reply.code(statusCode).send(errorBody);
  }
}
