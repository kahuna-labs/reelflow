import {
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";

import type { ISelectedTemplateQuery } from "../../contracts/library";
import type { TemplateDetailTransportResponse } from "../../contracts/transport/templates";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
  type SelectedTemplateRuntimeProjection,
} from "../../state/browserState";
import type { PersonalReusableProjectTemplateEntity } from "../../types/domain";
import { TemplateLifecycleInterface } from "../../api/templates/template-lifecycle-interface";

interface SelectedTemplateOwnerAccountIdResolution {
  ownerAccountId: string;
}

function resolveSelectedTemplateOwnerAccountId(
  identity: AuthenticatedAccountIdentityProjection,
  requestedAccountId: string,
  requestedTemplateId: string,
  response: TemplateDetailTransportResponse,
): SelectedTemplateOwnerAccountIdResolution | null {
  if (response.template_id !== requestedTemplateId) {
    return null;
  }

  if (
    identity.state !== AccountIdentityProjectionState.Authenticated ||
    identity.identity === undefined ||
    identity.identity.accountId !== requestedAccountId
  ) {
    return null;
  }

  return { ownerAccountId: identity.identity.accountId };
}

export class SelectedTemplateQuery implements ISelectedTemplateQuery {
  constructor(
    private readonly templateLifecycleInterface: TemplateLifecycleInterface,
    private readonly queryClient: QueryClient,
    private readonly identityProjection: AuthenticatedAccountIdentityProjection,
  ) {}

  subscribe(
    accountId: string,
    templateId: string,
    observer: (result: SelectedTemplateRuntimeProjection) => void,
  ): () => void {
    const requestedTemplateId = templateId;
    const queryObserver = new QueryObserver<
      TemplateDetailTransportResponse,
      unknown
    >(this.queryClient, {
      queryKey: this.queryKey(accountId, requestedTemplateId),
      queryFn: () => this.read(accountId, requestedTemplateId),
      staleTime: 0,
      refetchOnMount: "always",
    });

    // 
    observer({
      requestedTemplateId,
      state: "loading",
    });

    return queryObserver.subscribe((result) => {
      if (result.isFetching || result.isPending) {
        observer({
          requestedTemplateId,
          state: "loading",
        });
        return;
      }

      if (result.isError) {
        // 
        observer({
          requestedTemplateId,
          state: "failed",
        });
        return;
      }

      if (result.isSuccess) {
        if (!result.isFetchedAfterMount) {
          observer({
            requestedTemplateId,
            state: "loading",
          });
          return;
        }

        const detail = result.data;
        if (detail.template_id !== requestedTemplateId) {
          throw new TypeError(
            "The selected-template response does not match the requested template.",
          );
        }

        const owner = resolveSelectedTemplateOwnerAccountId(
          this.identityProjection,
          accountId,
          requestedTemplateId,
          detail,
        );
        if (owner === null) {
          observer({
            requestedTemplateId,
            state: "failed",
          });
          return;
        }

        const template: PersonalReusableProjectTemplateEntity = {
          templateId: detail.template_id,
          ownerAccountId: owner.ownerAccountId,
          name: detail.name,
          composition: detail.composition,
          sourceIds: [...detail.source_ids],
        };
        observer({
          requestedTemplateId,
          state: "confirmed",
          template,
        });
        return;
      }

      observer({
        requestedTemplateId,
        state: "unresolved",
      });
    });
  }

  async read(
    accountId: string,
    templateId: string,
  ): Promise<TemplateDetailTransportResponse> {
    // The account ID scopes the query; the protected interface supplies session evidence.
    void accountId;

    // 
    const response =
      await this.templateLifecycleInterface.readTemplate(templateId);

    if (response.template_id !== templateId) {
      throw new TypeError(
        "The selected-template response does not match the requested template.",
      );
    }

    return response;
  }

  retry(
    accountId: string,
    templateId: string,
  ): Promise<TemplateDetailTransportResponse> {
    // 
    return this.queryClient.fetchQuery({
      queryKey: this.queryKey(accountId, templateId),
      queryFn: () => this.read(accountId, templateId),
      staleTime: 0,
    });
  }

  private queryKey(
    accountId: string,
    templateId: string,
  ): readonly ["selected-template", string, string] {
    return ["selected-template", accountId, templateId];
  }
}

// 
