import {
  QueryObserver,
  type QueryClient,
  type QueryObserverResult,
} from "@tanstack/react-query";

import type { ITemplateChoicesQuery } from "../../contracts/library";
import type {
  TemplateChoicePageTransportResponse,
  TemplateChoiceTransportRow,
} from "../../contracts/transport/templates";
import type { TemplateChoicePageRuntimeProjection } from "../../state/browserState";
import { TemplateLifecycleInterface } from "../../api/templates/template-lifecycle-interface";

const TEMPLATE_CHOICES_PAGE_SIZE = 20 as const;

type TemplateChoicesQueryKey = readonly [
  "template-choices",
  string,
  number,
];

export class TemplateChoicesQuery implements ITemplateChoicesQuery {
  private readonly lastConfirmedByAccountId = new Map<
    string,
    TemplateChoicePageRuntimeProjection
  >();

  constructor(
    private readonly queryClient: QueryClient,
    private readonly templateLifecycleInterface: TemplateLifecycleInterface,
  ) {}

  // 
  subscribe(
    accountId: string,
    page: number,
    observerCallback: (projection: TemplateChoicePageRuntimeProjection) => void,
  ): () => void {
    const observer = new QueryObserver<
      TemplateChoicePageTransportResponse,
      unknown
    >(this.queryClient, {
      queryKey: this.queryKey(accountId, page),
      queryFn: () =>
        this.read(accountId, page, TEMPLATE_CHOICES_PAGE_SIZE),
      staleTime: 0,
      refetchOnMount: "always",
    });

    const unsubscribe = observer.subscribe(
      (
        result: QueryObserverResult<
          TemplateChoicePageTransportResponse,
          unknown
        >,
      ) => {
        observerCallback(this.projectObserverResult(accountId, page, result));
      },
    );

    observerCallback(
      this.projectObserverResult(
        accountId,
        page,
        observer.getCurrentResult(),
      ),
    );

    return () => {
      unsubscribe();
      observer.destroy();
    };
  }

  async read(
    accountId: string,
    page: number,
    pageSize: 20,
  ): Promise<TemplateChoicePageTransportResponse> {
    const response =
      await this.templateLifecycleInterface.readTemplateChoices(
        accountId,
        page,
        pageSize,
      );

    if (response.page !== page || response.pageSize !== pageSize) {
      throw new TypeError(
        "Template choices response does not match the requested page.",
      );
    }

    return response;
  }

  // ITemplateChoicesQuery returns the transport response here; observer updates deliver projections.
  async retry(
    accountId: string,
    page: number,
  ): Promise<TemplateChoicePageTransportResponse> {
    // 
    const response = await this.queryClient.fetchQuery({
      queryKey: this.queryKey(accountId, page),
      queryFn: () =>
        this.read(accountId, page, TEMPLATE_CHOICES_PAGE_SIZE),
      staleTime: 0,
    });

    this.rememberConfirmedProjection(
      this.projectResponse(accountId, page, response),
    );

    return response;
  }

  private queryKey(
    accountId: string,
    page: number,
  ): TemplateChoicesQueryKey {
    return ["template-choices", accountId, page];
  }

  private projectObserverResult(
    accountId: string,
    requestedPage: number,
    result: QueryObserverResult<
      TemplateChoicePageTransportResponse,
      unknown
    >,
  ): TemplateChoicePageRuntimeProjection {
    if (result.status === "success") {
      // 
      const projection = this.projectResponse(
        accountId,
        requestedPage,
        result.data,
      );
      this.rememberConfirmedProjection(projection);

      return {
        ...projection,
        state: result.isFetching ? "refreshing" : "confirmed",
      };
    }

    if (result.status === "error") {
      // 
      if (result.data !== undefined) {
        const projection = this.projectResponse(
          accountId,
          requestedPage,
          result.data,
        );
        this.rememberConfirmedProjection(projection);

        return { ...projection, state: "last_known" };
      }

      const lastKnown = this.lastConfirmedProjection(
        accountId,
        "last_known",
      );

      if (lastKnown !== undefined) {
        return lastKnown;
      }

      return {
        accountId,
        page: requestedPage,
        pageSize: TEMPLATE_CHOICES_PAGE_SIZE,
        state: "unavailable",
        choices: [],
      };
    }

    const lastConfirmed = this.lastConfirmedProjection(
      accountId,
      "refreshing",
    );

    if (lastConfirmed !== undefined) {
      return lastConfirmed;
    }

    return {
      accountId,
      page: requestedPage,
      pageSize: TEMPLATE_CHOICES_PAGE_SIZE,
      state: "loading",
      choices: [],
    };
  }

  private projectResponse(
    accountId: string,
    requestedPage: number,
    response: TemplateChoicePageTransportResponse,
  ): TemplateChoicePageRuntimeProjection {
    if (
      response.page !== requestedPage ||
      response.pageSize !== TEMPLATE_CHOICES_PAGE_SIZE
    ) {
      throw new TypeError(
        "Template choices response does not match the requested page.",
      );
    }

    return {
      accountId,
      page: response.page,
      pageSize: TEMPLATE_CHOICES_PAGE_SIZE,
      state: "confirmed",
      choices: response.choices.map((choice: TemplateChoiceTransportRow) => ({
        templateId: choice.template_id,
        name: choice.name,
      })),
      totalPages: response.totalPages,
    };
  }

  private rememberConfirmedProjection(
    projection: TemplateChoicePageRuntimeProjection,
  ): void {
    this.lastConfirmedByAccountId.set(projection.accountId, {
      ...projection,
      state: "confirmed",
      choices: projection.choices.map((choice) => ({ ...choice })),
    });
  }

  private lastConfirmedProjection(
    accountId: string,
    state: "refreshing" | "last_known",
  ): TemplateChoicePageRuntimeProjection | undefined {
    const projection = this.lastConfirmedByAccountId.get(accountId);

    if (projection === undefined) {
      return undefined;
    }

    return {
      ...projection,
      state,
      choices: projection.choices.map((choice) => ({ ...choice })),
    };
  }
}

// 
