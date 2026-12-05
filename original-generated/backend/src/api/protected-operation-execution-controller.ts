import type { FastifyRequest } from "fastify";

import type { TemplateCreationTransportRequest } from "../contracts/transport/templates";
import type { HttpErrorTransportBody } from "../contracts/transport/common";
import { AuthenticationProducer } from "../authentication/authentication-producer";
import { OwnerAuthorizationProducer } from "../security/owner-authorization-producer";
import type {
  AuthenticatedRequestPrincipal,
  ProtectedOperation,
} from "../security/accessControl";

declare module "fastify" {
  interface FastifyRequest {
    authenticatedRequestPrincipal: AuthenticatedRequestPrincipal;
  }
}

type TemplateCreationAuthorizationInput = Pick<
  TemplateCreationTransportRequest,
  "project_id" | "revision_id"
>;

class ProtectedOperationHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly transportBody: HttpErrorTransportBody,
  ) {
    super(transportBody.message);
    this.name = "ProtectedOperationHttpError";
  }
}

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

function isUnauthenticatedRequestError(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "statusCode" in value &&
    value.statusCode === 401 &&
    "code" in value &&
    value.code === "unauthenticated"
  );
}

function readTemplateCreationAuthorizationInput(
  body: unknown,
): TemplateCreationAuthorizationInput | null {
  if (
    typeof body !== "object" ||
    body === null ||
    !("project_id" in body) ||
    !("revision_id" in body)
  ) {
    return null;
  }

  const projectId = body.project_id;
  const revisionId = body.revision_id;

  if (typeof projectId !== "string" || typeof revisionId !== "string") {
    return null;
  }

  return {
    project_id: projectId,
    revision_id: revisionId,
  };
}

function unauthenticatedError(request: FastifyRequest): ProtectedOperationHttpError {
  return new ProtectedOperationHttpError(401, {
    code: "unauthenticated",
    message: "Authentication required",
    correlationId: request.id,
  });
}

function unavailableResourceError(
  request: FastifyRequest,
): ProtectedOperationHttpError {
  return new ProtectedOperationHttpError(404, {
    code: "resource_unavailable",
    message: "Resource is unavailable",
    correlationId: request.id,
  });
}

export class ProtectedOperationExecutionController {
  constructor(
    private readonly authenticationProducer: AuthenticationProducer,
    private readonly ownerAuthorizationProducer: OwnerAuthorizationProducer,
  ) {}

  async executeProtectedOperation<T>(
    request: FastifyRequest,
    principal: AuthenticatedRequestPrincipal,
    operation: ProtectedOperation,
    resourceId: string,
    handler: (principal: AuthenticatedRequestPrincipal) => Promise<T>,
  ): Promise<T> {
    // Resolve this request from the persisted session-token hash and verify that the supplied principal is the same server-established identity.
    const authenticatedPrincipal =
      await this.resolveAuthenticatedPrincipal(request);

    if (
      !isAuthenticatedRequestPrincipal(principal) ||
      !isAuthenticatedRequestPrincipal(authenticatedPrincipal) ||
      principal.accountId !== authenticatedPrincipal.accountId
    ) {
      throw unauthenticatedError(request);
    }

    const authorizationDecision = await this.authorizeOperation(
      request,
      authenticatedPrincipal,
      operation,
      resourceId,
    );

    // Every invocation obtains a fresh decision; only a valid permit reaches the private handler.
    if (authorizationDecision !== "permit") {
      throw unavailableResourceError(request);
    }

    request.authenticatedRequestPrincipal = authenticatedPrincipal;
    return handler(authenticatedPrincipal);
  }

  async resolveAuthenticatedPrincipal(
    request: FastifyRequest,
  ): Promise<AuthenticatedRequestPrincipal> {
    try {
      return await this.authenticationProducer.resolveSession(request);
    } catch (error: unknown) {
      if (isUnauthenticatedRequestError(error)) {
        throw unauthenticatedError(request);
      }

      throw error;
    }
  }

  validateUnsafeRequestOrigin(
    request: FastifyRequest,
    configuredApplicationOrigin: string,
  ): void {
    const requestOrigin = request.headers.origin;

    if (
      typeof requestOrigin !== "string" ||
      requestOrigin !== configuredApplicationOrigin
    ) {
      throw new ProtectedOperationHttpError(403, {
        code: "origin_not_allowed",
        message: "Request origin is not allowed",
        correlationId: request.id,
      });
    }
  }

  private async authorizeTemplateCreation(
    request: FastifyRequest,
    principal: AuthenticatedRequestPrincipal,
    resourceId: string,
  ): Promise<"permit" | "deny"> {
    const input = readTemplateCreationAuthorizationInput(request.body);

    if (input === null || input.project_id !== resourceId) {
      return "deny";
    }

    return this.ownerAuthorizationProducer.authorizeTemplateCreation(
      principal,
      input.project_id,
      input.revision_id,
    );
  }

  private async authorizeOperation(
    request: FastifyRequest,
    principal: AuthenticatedRequestPrincipal,
    operation: ProtectedOperation,
    resourceId: string,
  ): Promise<"permit" | "deny"> {
    switch (operation) {
      case "create_template":
        return this.authorizeTemplateCreation(request, principal, resourceId);
      case "read_project_collection":
        return this.ownerAuthorizationProducer.authorizeProjectCollectionRead(
          principal,
          principal.accountId,
        );
      case "read_source_collection":
        return this.ownerAuthorizationProducer.authorizeSourceCollectionRead(
          principal,
          principal.accountId,
        );
      case "read_production_input":
        return this.ownerAuthorizationProducer.authorizeProductionInput(
          principal,
          resourceId,
        );
      case "download_project_package":
        return this.ownerAuthorizationProducer.authorizePackageDownload(
          principal,
          resourceId,
        );
      default:
        // Template reads also check each associated source through authorizeTemplateInput.
        return this.ownerAuthorizationProducer.authorizeOwnerOperation(
          principal,
          operation,
          resourceId,
        );
    }
  }
}

// 
