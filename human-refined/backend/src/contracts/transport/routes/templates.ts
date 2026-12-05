import type {
  TemplateChoicePageTransportResponse,
  TemplateDetailTransportResponse,
} from "../templates";

export interface GET_api_templates_TemplateChoices {
  method: "GET";
  path: "/api/templates";
  pathParams: Record<string, never>;
  queryParams: { page: number; page_size: 20 };
  requestBody: void;
  responseBody: TemplateChoicePageTransportResponse;
}

export interface GET_api_templates_template_id_Detail {
  method: "GET";
  path: "/api/templates/{template_id}";
  pathParams: { template_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: TemplateDetailTransportResponse;
}
