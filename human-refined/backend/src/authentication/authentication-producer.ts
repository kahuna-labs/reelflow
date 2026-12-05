import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { verify as verifyArgon2 } from "argon2";
import type { FastifyReply, FastifyRequest } from "fastify";
import type {
  AccountIdentityReadTransportResponse,
  AccountSignInTransportRequest,
  AuthenticatedAccountTransportResponse,
} from "../contracts/transport/accounts";
import type { HttpErrorTransportBody } from "../contracts/transport/common";
import type { AuthenticatedRequestPrincipal } from "../security/accessControl";
import { IdentityAndAuthenticationStateDataAccessManager } from "../data-access/identity-and-authentication-state-data-access-manager";
import type { SqliteAccountAndSessionRepository } from "../persistence/repositories";

const defaultSessionCookie = { name: "reelflow_session", path: "/", secure: false };
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PASSWORD_VERIFIER_SCHEME = "scrypt";
const PASSWORD_SALT_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const PASSWORD_KEY_PATTERN = /^[A-Za-z0-9_-]{86}$/;
const PASSWORD_KEY_LENGTH = 64;

class UnauthenticatedRequestError extends Error {
  readonly statusCode = 401;
  readonly code = "unauthenticated";

  constructor() {
    super("Authentication required");
    this.name = "UnauthenticatedRequestError";
  }
}

function normalizeEmailKey(email: string): string {
  return email.trim().replace(/[A-Z]/g, (letter) =>
    String.fromCharCode(letter.charCodeAt(0) + 32),
  );
}

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, PASSWORD_KEY_LENGTH, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }

      resolve(derivedKey);
    });
  });
}

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class AuthenticationProducer {
  constructor(
    private readonly identityState: IdentityAndAuthenticationStateDataAccessManager &
      SqliteAccountAndSessionRepository,
    private readonly sessionCookie = defaultSessionCookie,
  ) {}

  private sessionCookieHeader(value: string, expire = false): string {
    const { name, path, secure } = this.sessionCookie;
    return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}${expire ? "; Max-Age=0" : ""}`;
  }

  // Registration persists this verifier format, and sign-in verifies it here.
  async createPasswordVerifier(password: string): Promise<string> {
    const salt = randomBytes(16);
    const derivedKey = await derivePasswordKey(password, salt);

    return [
      PASSWORD_VERIFIER_SCHEME,
      salt.toString("base64url"),
      derivedKey.toString("base64url"),
    ].join("$");
  }

  async signIn(
    request: FastifyRequest<{ Body: AccountSignInTransportRequest }>,
    reply: FastifyReply,
  ): Promise<void> {
    const account = await this.identityState.findAccountByEmailKey(
      normalizeEmailKey(request.body.email),
    );

    if (
      account === null ||
      !(await this.verifyPassword(request.body.password, account.passwordVerifier))
    ) {
      const errorBody: HttpErrorTransportBody = {
        code: "invalid_credentials",
        message: "Email or password is incorrect",
        correlationId: request.id,
      };

      reply.code(401).send(errorBody);
      return;
    }

    const sessionToken = randomBytes(32).toString("base64url");

    await this.identityState.insertSession({
      sessionTokenHash: hashSessionToken(sessionToken),
      accountId: account.accountId,
    });

    reply.header(
      "Set-Cookie",
      this.sessionCookieHeader(sessionToken),
    );
    reply.code(200).send({
      account_id: account.accountId,
      email: account.email,
    } satisfies AuthenticatedAccountTransportResponse);
  }

  async logout(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const sessionToken = this.readSessionToken(request);

    if (sessionToken !== null) {
      await this.identityState.deleteSessionByTokenHash(
        hashSessionToken(sessionToken),
      );
    }

    reply.header(
      "Set-Cookie",
      this.sessionCookieHeader("", true),
    );
    reply.code(200).send({});
  }

  async readIdentity(
    request: FastifyRequest,
  ): Promise<AccountIdentityReadTransportResponse> {
    const account = await this.findAuthenticatedAccount(request);

    if (account === null) {
      return { state: "unauthenticated" };
    }

    return {
      state: "authenticated",
      account_id: account.accountId,
      email: account.email,
    };
  }

  async resolveProtectedRequest(
    request: FastifyRequest,
  ): Promise<AuthenticatedRequestPrincipal> {
    return this.resolveSession(request);
  }

  async resolveRequestPrincipal(
    request: FastifyRequest,
  ): Promise<AuthenticatedRequestPrincipal> {
    return this.resolveSession(request);
  }

  async resolveSession(
    request: FastifyRequest,
  ): Promise<AuthenticatedRequestPrincipal> {
    return this.resolveSessionEvidence(request);
  }

  async resolvePrincipal(
    request: FastifyRequest | Request,
  ): Promise<AuthenticatedRequestPrincipal> {
    return this.resolveSessionEvidence(request);
  }

  private async resolveSessionEvidence(
    request: FastifyRequest | Request,
  ): Promise<AuthenticatedRequestPrincipal> {
    const account = await this.findAuthenticatedAccount(request);

    if (account === null) {
      throw new UnauthenticatedRequestError();
    }

    return { accountId: account.accountId };
  }

  private async findAuthenticatedAccount(
    request: FastifyRequest | Request,
  ): Promise<{ accountId: string; email: string } | null> {
    const sessionToken = this.readSessionToken(request);

    if (sessionToken === null) {
      return null;
    }

    const session = await this.identityState.findSessionByTokenHash(
      hashSessionToken(sessionToken),
    );

    if (session === null) {
      return null;
    }

    return this.identityState.findAccountById(session.accountId);
  }

  private readSessionToken(request: FastifyRequest | Request): string | null {
    const headers = request.headers;
    const cookieHeader =
      typeof (headers as Headers).get === "function"
        ? (headers as Headers).get("cookie") ?? undefined
        : (headers as FastifyRequest["headers"]).cookie;

    if (cookieHeader === undefined) {
      return null;
    }

    let sessionToken: string | undefined;

    for (const cookie of cookieHeader.split(";")) {
      const separatorIndex = cookie.indexOf("=");

      if (
        separatorIndex === -1 ||
        cookie.slice(0, separatorIndex).trim() !== this.sessionCookie.name
      ) {
        continue;
      }

      if (sessionToken !== undefined) {
        return null;
      }

      sessionToken = cookie.slice(separatorIndex + 1).trim();
    }

    if (
      sessionToken === undefined ||
      !SESSION_TOKEN_PATTERN.test(sessionToken)
    ) {
      return null;
    }

    return sessionToken;
  }

  private async verifyPassword(
    password: string,
    passwordVerifier: string,
  ): Promise<boolean> {
    if (passwordVerifier.startsWith("$argon2id$")) {
      return verifyArgon2(passwordVerifier, password);
    }

    const parts = passwordVerifier.split("$");
    const scheme = parts[0];
    const saltText = parts[1];
    const keyText = parts[2];

    if (
      parts.length !== 3 ||
      scheme !== PASSWORD_VERIFIER_SCHEME ||
      saltText === undefined ||
      keyText === undefined ||
      !PASSWORD_SALT_PATTERN.test(saltText) ||
      !PASSWORD_KEY_PATTERN.test(keyText)
    ) {
      throw new Error("Stored password verifier is malformed");
    }

    const salt = Buffer.from(saltText, "base64url");
    const expectedKey = Buffer.from(keyText, "base64url");

    if (
      salt.length !== 16 ||
      expectedKey.length !== PASSWORD_KEY_LENGTH
    ) {
      throw new Error("Stored password verifier is malformed");
    }

    const actualKey = await derivePasswordKey(password, salt);
    return timingSafeEqual(actualKey, expectedKey);
  }
}

// 
