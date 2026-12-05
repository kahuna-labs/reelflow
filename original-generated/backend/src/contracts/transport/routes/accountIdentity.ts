import type { AccountIdentityReadTransportResponse } from "../accounts";

export interface GET_api_session_identity {
  method: "GET";
  path: "/api/session/identity";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: AccountIdentityReadTransportResponse;
}
