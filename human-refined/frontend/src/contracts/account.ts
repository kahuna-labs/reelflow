import type {
  AccountIdentityReadTransportResponse,
  AccountRegistrationTransportResponse,
  AuthenticatedAccountTransportResponse,
} from "./transport/account";

export interface IAuthenticationIdentityProjectionBoundary {
  applyConfirmedResponse(
    response: AuthenticatedAccountTransportResponse,
  ): void;

  applyConfirmedIdentityResult(
    response: AuthenticatedAccountTransportResponse,
  ): void;

  applyConfirmedLogoutResult(result: Record<string, never>): void;
}

export interface IAccountAccessInterface {
  readIdentity(): Promise<AccountIdentityReadTransportResponse>;

  register(
    email: string,
    password: string,
  ): Promise<AccountRegistrationTransportResponse>;

  signIn(
    email: string,
    password: string,
  ): Promise<AuthenticatedAccountTransportResponse>;

  signOut(): Promise<Record<string, never>>;
}
