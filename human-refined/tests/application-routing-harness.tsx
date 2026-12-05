import * as React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

import { ApplicationComposition } from "../frontend/src/application/application-composition";
import { ApplicationRoot } from "../frontend/src/application/application-root";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json",
      "X-Request-ID": "routing-harness-request",
    },
  });
}

async function waitFor(
  predicate: () => boolean,
  message: string,
): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

async function run(): Promise<void> {
  const rootElement = document.getElementById("root");
  const output = document.getElementById("result");
  assert(rootElement !== null && output !== null, "Harness DOM is incomplete.");

  const uncaughtErrors: string[] = [];
  window.addEventListener("error", (event) => {
    uncaughtErrors.push(event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    uncaughtErrors.push(String(event.reason));
  });

  let releaseInitialIdentityRead: (() => void) | null = null;
  const initialIdentityGate = new Promise<void>((resolve) => {
    releaseInitialIdentityRead = resolve;
  });
  let identityReadCount = 0;
  let projectOpenCount = 0;

  window.fetch = async (input, init) => {
    const requestUrl = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      window.location.origin,
    );
    const method = init?.method ?? "GET";

    if (requestUrl.pathname === "/api/session/identity") {
      identityReadCount += 1;
      if (identityReadCount === 1) {
        await initialIdentityGate;
        return jsonResponse(
          {
            code: "identity_temporarily_unavailable",
            message: "The account session could not be confirmed.",
          },
          503,
        );
      }
      if (identityReadCount === 6) {
        return jsonResponse(
          {
            code: "identity_temporarily_unavailable",
            message: "The account session could not be confirmed.",
          },
          503,
        );
      }
      return jsonResponse({ state: "unauthenticated" });
    }
    if (requestUrl.pathname === "/api/sessions" && method === "POST") {
      return jsonResponse({
        account_id: "routing-account",
        email: "routing@example.test",
      });
    }
    if (requestUrl.pathname === "/api/session/logout" && method === "POST") {
      return jsonResponse({});
    }
    if (requestUrl.pathname === "/api/projects") {
      return jsonResponse({ projects: [] });
    }
    if (/^\/api\/projects\/[^/]+$/.test(requestUrl.pathname)) {
      projectOpenCount += 1;
      if (projectOpenCount === 1) {
        return jsonResponse(
          {
            code: "unauthenticated",
            message: "Sign in to continue.",
          },
          401,
        );
      }
      if (projectOpenCount === 2) {
        return jsonResponse({
          project_id: "project-route",
          name: "Routing test project",
          revision_id: "routing-revision",
          composition: {
            canvas: {
              width: 1280,
              height: 720,
              backgroundColor: { red: 0, green: 0, blue: 0 },
            },
            frameRate: 25,
            tracks: [
              {
                trackId: "routing-visual-track",
                name: "Visual",
                kind: "visual",
                locked: false,
                muted: false,
                visible: true,
              },
            ],
            clips: [],
            transitions: [],
          },
          source_ids: [],
        });
      }
      return jsonResponse(
        {
          code: "resource_unavailable",
          message: "The requested project is unavailable.",
          correlationId: "routing-harness-correlation",
        },
        404,
      );
    }

    return jsonResponse({ code: "not_found", message: "Not found." }, 404);
  };

  window.history.replaceState({}, "", "/projects/project-route?ignored=1");
  ApplicationRoot.initialize();
  const root = createRoot(rootElement);
  flushSync(() => root.render(
    <ApplicationRoot composition={{ Application: ApplicationComposition }} />,
  ));

  await waitFor(
    () => document.getElementById("session-check-heading") !== null,
    "A protected deep link mounted before checking the browser session.",
  );
  assert(
    document.querySelector('[aria-label="Video editor"]') === null &&
      projectOpenCount === 0,
    "Protected project content was requested before identity confirmation.",
  );
  assert(releaseInitialIdentityRead !== null, "The test identity gate was not initialized.");
  releaseInitialIdentityRead();

  await waitFor(
    () => Array.from(document.querySelectorAll("button")).some((button) => button.textContent === "Try again"),
    "A failed session lookup did not show an identity retry action.",
  );
  const retryIdentity = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Try again",
  );
  assert(retryIdentity !== undefined, "The identity retry action is missing.");
  retryIdentity.click();

  await waitFor(
    () =>
      document.getElementById("account-access-heading") !== null &&
      !document.body.textContent?.includes("Checking account identity…"),
    "An unauthenticated direct project entry did not reach the account form.",
  );
  assert(
    window.location.pathname === "/",
    "The protected route did not redirect to the account entry.",
  );

  const signInRadio = document.querySelector<HTMLInputElement>(
    'input[name="account-access-action"][value="sign-in"]',
  );
  const emailInput = document.getElementById(
    "account-access-email",
  ) as HTMLInputElement | null;
  const passwordInput = document.getElementById(
    "account-access-password",
  ) as HTMLInputElement | null;
  const accountForm = document.querySelector<HTMLFormElement>(
    "form.account-form-fields",
  );
  assert(
    signInRadio !== null && emailInput !== null && passwordInput !== null && accountForm !== null,
    "The account-entry form is incomplete.",
  );

  const submitSignIn = (): void => {
    const currentSignInRadio = document.querySelector<HTMLInputElement>(
      'input[name="account-access-action"][value="sign-in"]',
    );
    const currentEmailInput = document.getElementById(
      "account-access-email",
    ) as HTMLInputElement | null;
    const currentPasswordInput = document.getElementById(
      "account-access-password",
    ) as HTMLInputElement | null;
    const currentAccountForm = document.querySelector<HTMLFormElement>(
      "form.account-form-fields",
    );
    assert(
      currentSignInRadio !== null && currentEmailInput !== null &&
        currentPasswordInput !== null && currentAccountForm !== null,
      "The account-entry form is incomplete.",
    );
    currentSignInRadio.click();
    setInputValue(currentEmailInput, "routing@example.test");
    setInputValue(currentPasswordInput, "valid test password");
    currentAccountForm.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  };
  submitSignIn();

  await waitFor(
    () =>
      document.getElementById("account-access-heading") !== null &&
      identityReadCount >= 5 &&
      !document.body.textContent?.includes("Checking account identity…"),
    "A rejected project session did not revalidate identity and return to account entry.",
  );
  assert(
    window.location.pathname === "/" &&
      document.querySelector('[aria-label="Video editor"]') === null,
    "A rejected project session left the protected editor mounted.",
  );

  submitSignIn();

  await waitFor(
    () =>
      window.location.pathname === "/projects/project-route" &&
      document.querySelector('[aria-label="Composition timeline"]') !== null,
    "Sign-in did not return to the deep link and open its complete matching project response.",
  );

  window.history.pushState({}, "", "/projects/unavailable-project");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(
    () =>
      window.location.pathname === "/projects/unavailable-project" &&
      document.body.textContent?.includes("This project is unavailable.") === true,
    "A project-open denial did not show its unavailable fallback.",
  );
  assert(
    document.body.textContent?.includes("Retry project open") === true &&
      document.body.textContent.includes("Back to project library"),
    "A failed editor open did not provide deterministic retry and library navigation.",
  );

  const backToLibrary = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Back to project library",
  );
  assert(backToLibrary !== undefined, "The project library fallback is missing.");
  backToLibrary.click();
  await waitFor(
    () => document.getElementById("project-library-heading") !== null,
    "The fallback did not mount the project library after authentication.",
  );

  const signOutButton = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Sign out",
  );
  assert(signOutButton !== undefined, "The authenticated account control is missing.");
  signOutButton.click();
  await waitFor(
    () =>
      window.location.pathname === "/" &&
      document.getElementById("account-access-heading") !== null &&
      identityReadCount >= 6 &&
      document.querySelector('[role="alert"]') !== null,
    "Confirmed sign-out did not return to the public account entry.",
  );
  const retryEntryIdentity = Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent === "Try again",
  );
  assert(retryEntryIdentity !== undefined, "The public account-entry retry action is missing.");
  retryEntryIdentity.click();
  await waitFor(
    () =>
      identityReadCount >= 7 &&
      !document.body.textContent?.includes("Checking account identity…") &&
      !document.body.textContent?.includes("Account identity is unresolved."),
    "The public account entry did not leave its unresolved state after a successful retry.",
  );
  submitSignIn();
  await waitFor(
    () =>
      window.location.pathname === "/projects" &&
      document.getElementById("project-library-heading") !== null,
    "A sign-in without a deep-link return target did not enter the project library.",
  );

  window.history.pushState({}, "", "/not-a-reelflow-route");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(
    () => document.getElementById("application-not-found-heading") !== null,
    "An unmatched URL did not render the declared 404 route.",
  );
  assert(
    window.location.pathname === "/not-a-reelflow-route",
    "The 404 route unexpectedly redirected to the account entry.",
  );
  assert(uncaughtErrors.length === 0, `Startup raised an uncaught error: ${uncaughtErrors.join("; ")}`);

  root.unmount();
  output.dataset.status = "passed";
  output.textContent = JSON.stringify({
    gateBeforeMount: true,
    identityFailureRetry: true,
    directDeepLinkPreserved: true,
    expiredSessionRevalidated: true,
    projectOpenFailureRecoverable: true,
    signOutAndDefaultEntry: true,
    catchAllRenders404: true,
    uncaughtErrors: uncaughtErrors.length,
  });
}

void run().catch((error: unknown) => {
  const output = document.getElementById("result");
  if (output !== null) {
    output.dataset.status = "failed";
    output.textContent = error instanceof Error ? error.stack ?? error.message : String(error);
  }
});
