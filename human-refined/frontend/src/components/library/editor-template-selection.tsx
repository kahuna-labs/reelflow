import { IconButton } from "../shared/icon-button";
import { ChevronLeft, ChevronRight, RefreshCw, Save, X } from "lucide-react";
import * as React from "react";

import type {
  ISelectedTemplateQuery,
  ITemplateChoicesQuery,
} from "../../contracts/library";
import type {
  SelectedTemplateRuntimeProjection,
  TemplateChoicePageRuntimeProjection,
} from "../../state/browserState";
import type { PersonalReusableProjectTemplateEntity } from "../../types/domain";

export interface EditorTemplateChoiceProps {
  accountId: string;
  requestedPage: number;
  selectedTemplateId: string | null;
  templateChoicesQuery: ITemplateChoicesQuery;
  selectedTemplateQuery: ISelectedTemplateQuery;
  onPageChange(page: number): void;
  onTemplateSelectionChange(templateId: string | null): void;
}

export interface EditorTemplateCreationActionProps {
  mode: "save-as-template";
  templateName: string;
  pending: boolean;
  savePending: boolean;
  feedback: { kind: "confirmed" | "error"; message: string } | null;
  onTemplateNameChange(name: string): void;
  onTemplateCreationSubmit(event: React.FormEvent<HTMLFormElement>): void;
}

export type EditorTemplateSelectionProps =
  | EditorTemplateChoiceProps
  | EditorTemplateCreationActionProps;

interface RetryFailure {
  key: string;
  message: string;
}

interface SelectedTemplateObservation {
  accountId: string;
  projection: SelectedTemplateRuntimeProjection;
}

function selectedTemplateRetryKey(
  accountId: string,
  templateId: string,
): string {
  return JSON.stringify([accountId, templateId]);
}

function choiceRetryKey(accountId: string, page: number): string {
  return JSON.stringify([accountId, page]);
}

export function EditorTemplateSelection(
  props: EditorTemplateSelectionProps,
): React.ReactElement {
  if ("mode" in props) {
    return (
      <details className="editor-template-action">
        <summary>Save as template</summary>
        <form onSubmit={props.onTemplateCreationSubmit}>
          <label htmlFor="save-template-name">Template name</label>
          <input
            id="save-template-name"
            value={props.templateName}
            onChange={(event) =>
              props.onTemplateNameChange(event.currentTarget.value)
            }
            disabled={props.pending}
            required
          />
          <IconButton icon={Save}
            type="submit"
            disabled={
              props.pending ||
              props.savePending ||
              props.templateName.trim().length === 0
            }
          >
            {props.pending ? "Saving template…" : "Save template"}
          </IconButton>
        </form>
        {props.feedback !== null ? (
          <p role={props.feedback.kind === "error" ? "alert" : "status"}>
            {props.feedback.message}
          </p>
        ) : null}
      </details>
    );
  }

  const {
    accountId,
    requestedPage,
    selectedTemplateId,
    templateChoicesQuery,
    selectedTemplateQuery,
    onPageChange,
    onTemplateSelectionChange,
  } = props;

  const [choiceProjection, setChoiceProjection] =
    React.useState<TemplateChoicePageRuntimeProjection>({
      accountId,
      page: requestedPage,
      pageSize: 20,
      state: "unresolved",
      choices: [],
    });
  const [choiceRetryPendingKey, setChoiceRetryPendingKey] =
    React.useState<string | null>(null);
  const [choiceRetryFailure, setChoiceRetryFailure] =
    React.useState<RetryFailure | null>(null);

  const [selectedObservation, setSelectedObservation] =
    React.useState<SelectedTemplateObservation>({
      accountId,
      projection: {
        requestedTemplateId: selectedTemplateId,
        state: "unresolved",
      },
    });
  const [selectedRetryPendingKey, setSelectedRetryPendingKey] =
    React.useState<string | null>(null);
  const [selectedRetryFailure, setSelectedRetryFailure] =
    React.useState<RetryFailure | null>(null);

  const currentChoiceRetryKey = choiceRetryKey(accountId, requestedPage);
  const currentSelectedRetryKey =
    selectedTemplateId === null
      ? null
      : selectedTemplateRetryKey(accountId, selectedTemplateId);

  // Mounting the existing selection surface subscribes to its account/page query.
  React.useEffect(
    () =>
      templateChoicesQuery.subscribe(accountId, requestedPage, (projection) => {
        if (projection.accountId !== accountId) {
          return;
        }

        if (
          projection.state === "confirmed" &&
          projection.page !== requestedPage
        ) {
          throw new TypeError(
            "Confirmed template choices do not match the requested page.",
          );
        }

        setChoiceProjection(projection);

        if (
          projection.state === "confirmed" &&
          projection.page === requestedPage
        ) {
          setChoiceRetryFailure((current) =>
            current?.key === currentChoiceRetryKey ? null : current,
          );
        }
      }),
    [
      accountId,
      currentChoiceRetryKey,
      requestedPage,
      templateChoicesQuery,
    ],
  );

  React.useEffect(() => {
    if (selectedTemplateId === null) {
      setSelectedObservation({
        accountId,
        projection: {
          requestedTemplateId: null,
          state: "unresolved",
        },
      });
      return;
    }

    const requestedTemplateId = selectedTemplateId;

    return selectedTemplateQuery.subscribe(
      accountId,
      requestedTemplateId,
      (projection) => {
        if (projection.requestedTemplateId !== requestedTemplateId) {
          return;
        }

        setSelectedObservation({ accountId, projection });

        if (projection.state === "confirmed") {
          const retryKey = selectedTemplateRetryKey(
            accountId,
            requestedTemplateId,
          );
          setSelectedRetryFailure((current) =>
            current?.key === retryKey ? null : current,
          );
        }
      },
    );
  }, [accountId, selectedTemplateId, selectedTemplateQuery]);

  const retryTemplateChoices = (): void => {
    const retryKey = currentChoiceRetryKey;
    if (choiceRetryPendingKey === retryKey) {
      return;
    }

    setChoiceRetryPendingKey(retryKey);
    setChoiceRetryFailure(null);

    void templateChoicesQuery
      .retry(accountId, requestedPage)
      .then(
        () => {
          setChoiceRetryFailure((current) =>
            current?.key === retryKey ? null : current,
          );
        },
        () => {
          setChoiceRetryFailure({
            key: retryKey,
            message:
              "Template choices could not be refreshed. Try again.",
          });
        },
      )
      .finally(() => {
        setChoiceRetryPendingKey((current) =>
          current === retryKey ? null : current,
        );
      });
  };

  const retrySelectedTemplate = (): void => {
    if (selectedTemplateId === null || currentSelectedRetryKey === null) {
      return;
    }

    const requestedTemplateId = selectedTemplateId;
    const retryKey = currentSelectedRetryKey;

    if (selectedRetryPendingKey === retryKey) {
      return;
    }

    setSelectedRetryPendingKey(retryKey);
    setSelectedRetryFailure(null);

    void selectedTemplateQuery
      .retry(accountId, requestedTemplateId)
      .then(
        () => {
          setSelectedRetryFailure((current) =>
            current?.key === retryKey ? null : current,
          );
        },
        () => {
          setSelectedRetryFailure({
            key: retryKey,
            message:
              "Template details could not be confirmed. Try again.",
          });
        },
      )
      .finally(() => {
        setSelectedRetryPendingKey((current) =>
          current === retryKey ? null : current,
        );
      });
  };

  const visibleChoiceProjection =
    choiceProjection.accountId === accountId
      ? choiceProjection
      : {
          accountId,
          page: requestedPage,
          pageSize: 20 as const,
          state: "unresolved" as const,
          choices: [],
        };

  const visibleSelectedProjection =
    selectedObservation.accountId === accountId &&
    selectedObservation.projection.requestedTemplateId === selectedTemplateId
      ? selectedObservation.projection
      : {
          requestedTemplateId: selectedTemplateId,
          state: "unresolved" as const,
        };

  function renderConfirmedChoices(
    result: TemplateChoicePageRuntimeProjection,
  ): React.ReactElement {
    if (
      result.accountId !== accountId ||
      result.state === "unresolved" ||
      result.state === "loading"
    ) {
      return (
        <section aria-labelledby="template-choices-heading">
          <h3 id="template-choices-heading">Templates</h3>
          <p role="status">Loading template choices…</p>
        </section>
      );
    }

    const showingDifferentPage = result.page !== requestedPage;
    const displayState =
      result.state === "confirmed" && showingDifferentPage
        ? "last_known"
        : result.state;
    const isCurrentPageConfirmed =
      displayState === "confirmed" && result.page === requestedPage;

    if (isCurrentPageConfirmed && result.totalPages === undefined) {
      throw new TypeError(
        "A confirmed template-choice page must include totalPages.",
      );
    }

    const choices = result.choices;
    const retryFailure =
      choiceRetryFailure?.key === currentChoiceRetryKey
        ? choiceRetryFailure.message
        : null;
    const hasReadFailure =
      displayState === "unavailable" || displayState === "last_known";

    return (
      <section aria-labelledby="template-choices-heading">
        <h3 id="template-choices-heading">Templates</h3>

        {displayState === "refreshing" ? (
          <p className="action-pending" role="status">
            Refreshing template choices. Displayed choices are last-known.
          </p>
        ) : null}

        {displayState === "last_known" ? (
          <p className="last-known-status" role="status">
            {showingDifferentPage
              ? `Showing the last confirmed page (${result.page}); page ${requestedPage} is not confirmed.`
              : "Showing last-known template choices, not a newly confirmed result."}
          </p>
        ) : null}

        {displayState === "unavailable" ? (
          <p className="action-error" role="alert">
            Template choices could not be loaded. This is not a confirmed empty
            page.
          </p>
        ) : null}

        {retryFailure !== null ? (
          <p className="action-error" role="alert">
            {retryFailure}
          </p>
        ) : null}

        {displayState === "confirmed" && choices.length === 0 ? (
          <p role="status">No templates are available on this page.</p>
        ) : null}

        {(displayState === "confirmed" ||
          displayState === "last_known" ||
          displayState === "refreshing") &&
        choices.length === 0 ? (
          <p role="status">
            The previously confirmed page contains no templates.
          </p>
        ) : null}

        {choices.length > 0 ? (
          <ul aria-label="Template choices">
            {choices.map((choice) => (
              <li key={choice.templateId}>
                <button
                  type="button"
                  aria-pressed={selectedTemplateId === choice.templateId}
                  onClick={() =>
                    onTemplateSelectionChange(choice.templateId)
                  }
                >
                  {choice.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {result.totalPages !== undefined ? (
          <nav aria-label="Template choice pages">
            <p>
              Page {result.page} of {result.totalPages}
            </p>
            <IconButton icon={ChevronLeft}
              type="button"
              disabled={
                !isCurrentPageConfirmed ||
                result.page <= 1 ||
                result.state === "refreshing"
              }
              onClick={() => {
                onPageChange(result.page - 1);
              }}
            >
              Previous page
            </IconButton>
            <IconButton icon={ChevronRight}
              type="button"
              disabled={
                !isCurrentPageConfirmed ||
                result.page >= result.totalPages ||
                result.state === "refreshing"
              }
              onClick={() => {
                onPageChange(result.page + 1);
              }}
            >
              Next page
            </IconButton>
          </nav>
        ) : null}

        {(hasReadFailure || retryFailure !== null) &&
        displayState !== "refreshing" ? (
          <IconButton icon={RefreshCw}
            type="button"
            disabled={choiceRetryPendingKey === currentChoiceRetryKey}
            onClick={retryTemplateChoices}
          >
            {choiceRetryPendingKey === currentChoiceRetryKey
              ? "Retrying…"
              : "Retry template choices"}
          </IconButton>
        ) : null}
      </section>
    );
  }

  function renderConfirmedSelection(
    result: SelectedTemplateRuntimeProjection,
  ): React.ReactElement {
    if (selectedTemplateId === null) {
      return (
        <section aria-labelledby="selected-template-heading">
          <h3 id="selected-template-heading">Selected template</h3>
          <p>Select a template to view its saved composition and required
            sources.</p>
        </section>
      );
    }

    if (
      result.requestedTemplateId !== selectedTemplateId ||
      result.state === "unresolved" ||
      result.state === "loading"
    ) {
      return (
        <section aria-labelledby="selected-template-heading">
          <h3 id="selected-template-heading">Selected template</h3>
          <p role="status">Loading selected template details…</p>
        </section>
      );
    }

    if (result.state === "failed") {
      const retryFailure =
        selectedRetryFailure?.key === currentSelectedRetryKey
          ? selectedRetryFailure.message
          : null;

      return (
        <section aria-labelledby="selected-template-heading">
          <h3 id="selected-template-heading">Selected template</h3>
          <p className="action-error" role="alert">
            {retryFailure ??
              "Selected template details could not be confirmed. No unconfirmed template or source information is shown."}
          </p>
          <IconButton icon={RefreshCw}
            type="button"
            disabled={selectedRetryPendingKey === currentSelectedRetryKey}
            onClick={retrySelectedTemplate}
          >
            {selectedRetryPendingKey === currentSelectedRetryKey
              ? "Retrying…"
              : "Retry template details"}
          </IconButton>
        </section>
      );
    }

    const template: PersonalReusableProjectTemplateEntity | undefined =
      result.template;

    if (template === undefined) {
      throw new TypeError(
        "A confirmed selected-template projection must include its template.",
      );
    }

    if (template.templateId !== selectedTemplateId) {
      throw new TypeError(
        "The confirmed template does not match the requested selection.",
      );
    }

    if (template.ownerAccountId !== accountId) {
      throw new TypeError(
        "The confirmed template owner does not match the requested account.",
      );
    }

    return (
      <section aria-labelledby="selected-template-heading">
        <h3 id="selected-template-heading">Selected template</h3>
        <h4>{template.name}</h4>

        <dl>
          <dt>Template ID</dt>
          <dd>
            <code>{template.templateId}</code>
          </dd>
          <dt>Canvas</dt>
          <dd>
            {template.composition.canvas.width} ×{" "}
            {template.composition.canvas.height}
          </dd>
          <dt>Frame rate</dt>
          <dd>{template.composition.frameRate} fps</dd>
          <dt>Tracks</dt>
          <dd>{template.composition.tracks.length}</dd>
          <dt>Clips</dt>
          <dd>{template.composition.clips.length}</dd>
          <dt>Transitions</dt>
          <dd>{template.composition.transitions.length}</dd>
        </dl>

        <section aria-labelledby="required-template-sources-heading">
          <h5 id="required-template-sources-heading">
            Required media sources
          </h5>
          {template.sourceIds.length === 0 ? (
            <p>This template has no required media sources.</p>
          ) : (
            <ul>
              {template.sourceIds.map((sourceId, index) => (
                <li key={`${sourceId}:${index}`}>
                  <code>{sourceId}</code>
                </li>
              ))}
            </ul>
          )}
        </section>

        <IconButton icon={X}
          type="button"
          onClick={() => onTemplateSelectionChange(null)}
        >
          Clear template selection
        </IconButton>
      </section>
    );
  }

  // Only a matching confirmed page is current; failures retain last-known data distinctly.
  // Page navigation and retry use the existing account/page query.
  // Selected details require a matching confirmed projection; failed reads disclose no template or source metadata.
  return (
    <div className="template-selection">
      {renderConfirmedChoices(visibleChoiceProjection)}
      {renderConfirmedSelection(visibleSelectedProjection)}
    </div>
  );
}

// 
