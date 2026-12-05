export interface AccountRegistrationTransportRequest {
  email: string;
  password: string;
}

export interface AccountRegistrationTransportResponse {
  account_id: string;
}

export interface AccountSignInTransportRequest {
  email: string;
  password: string;
}

export interface AuthenticatedAccountTransportResponse {
  account_id: string;
  email: string;
}

export type AccountIdentityReadTransportResponse =
  | {
      state: "authenticated";
      account_id: string;
      email: string;
    }
  | {
      state: "unauthenticated";
    };
