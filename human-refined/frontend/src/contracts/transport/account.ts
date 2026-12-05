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
  | { state: "authenticated"; account_id: string; email: string }
  | { state: "unauthenticated" };

export interface POST_api_accounts_Registration {
  method: "POST";
  path: "/api/accounts";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: AccountRegistrationTransportRequest;
  responseBody: AccountRegistrationTransportResponse;
}

export interface POST_api_sessions_SignIn {
  method: "POST";
  path: "/api/sessions";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: AccountSignInTransportRequest;
  responseBody: AuthenticatedAccountTransportResponse;
}

export interface POST_api_session_logout {
  method: "POST";
  path: "/api/session/logout";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Record<string, never>;
}
