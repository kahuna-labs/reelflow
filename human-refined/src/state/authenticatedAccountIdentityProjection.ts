export enum AccountIdentityProjectionState {
  Unresolved = "unresolved",
  Authenticated = "authenticated",
  Unauthenticated = "unauthenticated",
}

export interface AuthenticatedAccountIdentityProjection {
  state: AccountIdentityProjectionState;
  identity?: {
    accountId: string;
    email: string;
  };
  lastKnownIdentity?: {
    accountId: string;
    email: string;
  };
}
