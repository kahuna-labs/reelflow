import type { FastifyReply, FastifyRequest } from "fastify";
import type { HttpErrorTransportBody } from "../../contracts/transport/common";
import type {
  AccountRegistrationTransportRequest,
  AccountRegistrationTransportResponse,
} from "../../contracts/transport/accounts";
import type { AuthenticationProducer } from "../../authentication/authentication-producer";
import type { IdentityAndAuthenticationStateDataAccessManager } from "../../data-access/identity-and-authentication-state-data-access-manager";

function parseRegistrationRequest(
  value: unknown,
): AccountRegistrationTransportRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }

  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.email !== "string" ||
    typeof candidate.password !== "string"
  ) {
    return null;
  }

  return {
    email: candidate.email,
    password: candidate.password,
  };
}

function normalizeEmailKey(email: string): string {
  return email.trim().replace(/[A-Z]/g, (letter) =>
    String.fromCharCode(letter.charCodeAt(0) + 32),
  );
}

export class PersonalAccountRegistrationController {
  constructor(
    private readonly identityStateDataAccessManager: IdentityAndAuthenticationStateDataAccessManager,
    private readonly authenticationProducer: AuthenticationProducer,
  ) {}

  async registerAccount(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    const registration = parseRegistrationRequest(request.body);
    if (registration === null || registration.email.trim().length === 0) {
      this.sendError(reply, 422, "validation_error", "Invalid registration input.");
      return;
    }

    const emailKey = normalizeEmailKey(registration.email);

    let existingAccount: Awaited<
      ReturnType<
        IdentityAndAuthenticationStateDataAccessManager["findAccountByEmailKey"]
      >
    >;
    try {
      existingAccount =
        await this.identityStateDataAccessManager.findAccountByEmailKey(emailKey);
    } catch {
      this.sendError(
        reply,
        500,
        "registration_failed",
        "Registration could not be completed.",
      );
      return;
    }

    if (existingAccount !== null) {
      this.sendError(
        reply,
        409,
        "email_already_registered",
        "An account with this email already exists.",
      );
      return;
    }

    let passwordVerifier: string;
    try {
      passwordVerifier = await this.authenticationProducer.createPasswordVerifier(
        registration.password,
      );
    } catch {
      this.sendError(
        reply,
        500,
        "registration_failed",
        "Registration could not be completed.",
      );
      return;
    }

    let accountId: string;
    try {
      accountId = await this.identityStateDataAccessManager.createAccount(
        emailKey,
        passwordVerifier,
      );
    } catch {
      let accountAfterFailure: Awaited<
        ReturnType<
          IdentityAndAuthenticationStateDataAccessManager["findAccountByEmailKey"]
        >
      >;
      try {
        accountAfterFailure =
          await this.identityStateDataAccessManager.findAccountByEmailKey(
            emailKey,
          );
      } catch {
        this.sendError(
          reply,
          500,
          "registration_failed",
          "Registration could not be completed.",
        );
        return;
      }

      if (accountAfterFailure !== null) {
        this.sendError(
          reply,
          409,
          "email_already_registered",
          "An account with this email already exists.",
        );
        return;
      }

      this.sendError(
        reply,
        500,
        "registration_failed",
        "Registration could not be completed.",
      );
      return;
    }

    const response: AccountRegistrationTransportResponse = {
      account_id: accountId,
    };
    reply.code(201).send(response);
  }

  private sendError(
    reply: FastifyReply,
    statusCode: 409 | 422 | 500,
    code: string,
    message: string,
  ): void {
    const correlationId = reply.getHeader("X-Request-ID");
    if (typeof correlationId !== "string") {
      throw new Error("The request correlation hook did not set X-Request-ID");
    }

    const body: HttpErrorTransportBody = {
      code,
      message,
      correlationId,
    };
    reply.code(statusCode).send(body);
  }
}
