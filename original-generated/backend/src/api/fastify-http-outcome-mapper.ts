type HttpOutcomeClassification =
  | "success"
  | "validation"
  | "conflict"
  | "authentication"
  | "authorization"
  | "rate_limited"
  | "payload_too_large"
  | "service_failure"
  | "other";

export class FastifyHttpOutcomeMapper {
  // 
  mapStatus(status: number): HttpOutcomeClassification {
    if (status >= 200 && status < 300) {
      // This describes the HTTP response only, not a domain-level commit or acceptance.
      return "success";
    }

    if (status >= 500 && status < 600) {
      return "service_failure";
    }

    switch (status) {
      case 400:
      case 422:
        return "validation";
      case 401:
        return "authentication";
      case 403:
        return "authorization";
      case 409:
        return "conflict";
      case 413:
        return "payload_too_large";
      case 429:
        return "rate_limited";
      default:
        return "other";
    }
  }
}
