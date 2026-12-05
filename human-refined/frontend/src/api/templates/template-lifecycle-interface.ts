import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  ProjectFromTemplateTransportRequest,
  ProjectLifecycleTransportResponse,
} from "../../contracts/transport/projects";
import type {
  TemplateChoicePageTransportResponse,
  TemplateCreationTransportRequest,
  TemplateDeletionTransportResponse,
  TemplateDetailTransportResponse,
  TemplateLifecycleTransportResponse,
  TemplateRenameTransportRequest,
} from "../../contracts/transport/templates";
import { SharedRestApiClient } from "../shared-rest-api-client";

export class TemplateLifecycleInterface {
  constructor(private readonly restClient: SharedRestApiClient) {}

  // 
  async listTemplates(
    accountId: string,
    page: number,
    pageSize: 20,
  ): Promise<TemplateChoicePageTransportResponse> {
    void accountId; // Account identity scopes the caller's query; it is not sent as authorization evidence.
    this.validatePageRequest(page, pageSize);

    const queryParams = new URLSearchParams();
    queryParams.set("page", String(page));
    queryParams.set("page_size", "20");

    const response =
      await this.requestConfirmed<void, TemplateChoicePageTransportResponse>({
        method: "GET",
        path: "/api/templates",
        queryParams,
        responseType: "json",
      });

    if (response.page !== page || response.pageSize !== 20) {
      throw new TypeError(
        "Template choices response does not match the requested page.",
      );
    }

    return response;
  }

  // 
  readTemplateChoices(
    accountId: string,
    page: number,
    pageSize: 20,
  ): Promise<TemplateChoicePageTransportResponse> {
    return this.listTemplates(accountId, page, pageSize);
  }

  // 
  createTemplate(input: {
    projectId: string;
    revisionId: string;
    name: string;
  }): Promise<TemplateLifecycleTransportResponse> {
    const body: TemplateCreationTransportRequest = {
      project_id: input.projectId,
      revision_id: input.revisionId,
      name: input.name,
    };

    return this.requestConfirmed<
      TemplateCreationTransportRequest,
      TemplateLifecycleTransportResponse
    >({
      method: "POST",
      path: "/api/templates",
      body,
      responseType: "json",
    });
  }

  // 
  async readTemplate(
    templateId: string,
  ): Promise<TemplateDetailTransportResponse> {
    const response =
      await this.requestConfirmed<void, TemplateDetailTransportResponse>({
        method: "GET",
        path: "/api/templates/{template_id}",
        pathParams: { template_id: templateId },
        responseType: "json",
      });

    this.assertMatchingTemplateId(templateId, response.template_id);
    return response;
  }

  // 
  async removeTemplate(
    templateId: string,
  ): Promise<TemplateDeletionTransportResponse> {
    const response =
      await this.requestConfirmed<void, TemplateDeletionTransportResponse>({
        method: "DELETE",
        path: "/api/templates/{template_id}",
        pathParams: { template_id: templateId },
        responseType: "json",
      });

    this.assertMatchingTemplateId(templateId, response.template_id);
    return response;
  }

  // 
  async renameTemplate(
    templateId: string,
    name: string,
  ): Promise<TemplateLifecycleTransportResponse> {
    const body: TemplateRenameTransportRequest = { name };
    const response = await this.requestConfirmed<
      TemplateRenameTransportRequest,
      TemplateLifecycleTransportResponse
    >({
      method: "PATCH",
      path: "/api/templates/:template_id",
      pathParams: { template_id: templateId },
      body,
      responseType: "json",
    });

    this.assertMatchingTemplateId(templateId, response.template_id);
    return response;
  }

  // 
  createProjectFromTemplate(
    request: ProjectFromTemplateTransportRequest,
  ): Promise<ProjectLifecycleTransportResponse> {
    return this.requestConfirmed<
      ProjectFromTemplateTransportRequest,
      ProjectLifecycleTransportResponse
    >({
      method: "POST",
      path: "/api/projects/from-template",
      body: request,
      responseType: "json",
    });
  }

  private validatePageRequest(page: number, pageSize: number): void {
    if (!Number.isInteger(page) || page < 1) {
      throw new RangeError("Template choices page must be a positive integer.");
    }

    if (pageSize !== 20) {
      throw new RangeError("Template choices page size must be 20.");
    }
  }

  private assertMatchingTemplateId(
    requestedTemplateId: string,
    responseTemplateId: string,
  ): void {
    if (responseTemplateId !== requestedTemplateId) {
      throw new TypeError(
        "Template response does not match the requested template.",
      );
    }
  }

  private async requestConfirmed<TRequestBody, TResponse>(request: {
    method: string;
    path: string;
    pathParams?: Readonly<Record<string, string>>;
    queryParams?: URLSearchParams;
    body?: TRequestBody;
    responseType?: string;
  }): Promise<TResponse> {
    const outcome = await this.restClient.send<TRequestBody, TResponse>(
      request,
    );

    if (!outcome.ok) {
      const issue: BrowserRuntimeIssue | undefined = outcome.issue;
      if (issue === undefined) {
        throw new TypeError(
          "Failed template request did not include a normalized issue.",
        );
      }

      const requestId = outcome.requestId;
      if (requestId !== undefined) {
        throw { ...issue, requestId } satisfies BrowserRuntimeIssue;
      }

      throw issue;
    }

    const responseBody = outcome.body;
    if (responseBody === undefined) {
      throw new TypeError(
        "Successful template request did not include its response body.",
      );
    }

    return responseBody;
  }
}

// 
