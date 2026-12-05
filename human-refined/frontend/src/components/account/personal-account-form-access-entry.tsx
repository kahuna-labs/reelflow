import { IconButton } from "../shared/icon-button";
import { LogIn, RefreshCw, UserRoundPlus } from "lucide-react";
import * as React from "react";
import { useForm, type FieldErrors } from "react-hook-form";
import { useNavigate } from "react-router-dom";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  AccountRegistrationTransportRequest,
  AccountRegistrationTransportResponse,
  AccountSignInTransportRequest,
  AuthenticatedAccountTransportResponse,
} from "../../contracts/transport/account";
import { AccountAccessInterface } from "../../api/account/account-access-interface";
import { PersonalProjectLibrary } from "../library/personal-project-library";
import type { PersonalProjectLibraryProps } from "../library/personal-project-library";
import { AccountAccessFormState } from "../../state/account/account-access-form-state";
import { AuthenticationIdentityProjectionBoundary } from "../../state/authentication/authentication-identity-projection-boundary";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../../state/browserState";

interface AccountAccessFormValues {
  email: string;
  password: string;
}

type AccountAccessAction = "register" | "sign-in";

export interface PersonalAccountFormAccessEntryProps {
  formState: AccountAccessFormState;
  accountAccess: AccountAccessInterface;
  identityBoundary: AuthenticationIdentityProjectionBoundary;
  projectLibraryPath: string;
  projectLibraryProps: Omit<
    PersonalProjectLibraryProps,
    "accountId" | "identityProjection"
  >;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  return (
    isRecord(value) &&
    typeof value.code === "string" &&
    typeof value.message === "string" &&
    (value.correlationId === undefined ||
      typeof value.correlationId === "string") &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.httpStatus === undefined || typeof value.httpStatus === "number")
  );
}

function identityIssueFrom(error: unknown): BrowserRuntimeIssue {
  return isBrowserRuntimeIssue(error)
    ? error
    : {
        code: "identity_read_failed",
        message: "The account session could not be confirmed.",
      };
}

function accountAccessIssueFrom(error: unknown): BrowserRuntimeIssue {
  return isBrowserRuntimeIssue(error)
    ? error
    : {
        code: "account_access_failed",
        message: "Account access could not be completed. Try again.",
      };
}

export function PersonalAccountFormAccessEntry({
  formState,
  accountAccess,
  identityBoundary,
  projectLibraryPath,
  projectLibraryProps,
}: PersonalAccountFormAccessEntryProps): React.ReactElement {
  const navigate = useNavigate();
  const identityProjection: AuthenticatedAccountIdentityProjection =
    identityBoundary.useIdentityProjection();

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<AccountAccessFormValues>({
    defaultValues: {
      email: formState.email,
      password: formState.password,
    },
  });

  const [selectedAction, setSelectedAction] =
    React.useState<AccountAccessAction | null>(null);
  const [pendingAction, setPendingAction] =
    React.useState<AccountAccessAction | null>(null);
  const [requestIssue, setRequestIssue] =
    React.useState<BrowserRuntimeIssue | null>(null);
  const [identityReadIssue, setIdentityReadIssue] =
    React.useState<BrowserRuntimeIssue | null>(null);
  const [identityReadPending, setIdentityReadPending] = React.useState(true);
  const [registrationResult, setRegistrationResult] =
    React.useState<AccountRegistrationTransportResponse | null>(null);
  const inFlightAction = React.useRef<AccountAccessAction | null>(null);

  React.useEffect(() => {
    reset({
      email: formState.email,
      password: formState.password,
    });
  }, [formState, reset]);

  React.useEffect(() => {
    if (formState.form_errors !== errors) {
      formState.form_errors = errors as FieldErrors<AccountAccessFormValues>;
    }
  }, [errors, formState]);

  React.useEffect(() => {
    let mounted = true;
    setIdentityReadPending(true);

    void identityBoundary
      .ResolveIdentityForAccountProjection()
      .then(() => {
        if (mounted) {
          setIdentityReadIssue(null);
          setIdentityReadPending(false);
        }
      })
      .catch((error: unknown) => {
        if (mounted) {
          setIdentityReadIssue(identityIssueFrom(error));
          setIdentityReadPending(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [identityBoundary]);

  const retryIdentityRead = (): void => {
    setIdentityReadIssue(null);
    setIdentityReadPending(true);
    void identityBoundary
      .ResolveIdentityForAccountProjection()
      .then(() => setIdentityReadPending(false))
      .catch((error: unknown) => {
        setIdentityReadIssue(identityIssueFrom(error));
        setIdentityReadPending(false);
      });
  };

  React.useEffect(
    () => () => {
      formState.clearPassword();
    },
    [formState],
  );

  const releasePendingAction = (action: AccountAccessAction): void => {
    if (inFlightAction.current !== action) {
      return;
    }

    inFlightAction.current = null;
    formState.submission_pending = false;
    setPendingAction(null);
  };

  const clearRequestFeedback = (): void => {
    setRequestIssue(null);
    setRegistrationResult(null);
    clearErrors();
    formState.form_errors = {};
  };

  const reconcileRegistrationResponse = (
    result: AccountRegistrationTransportResponse,
  ): void => {
    releasePendingAction("register");
    setRequestIssue(null);
    setRegistrationResult(result);
    clearErrors();
    formState.form_errors = {};
  };

  const handleRegistrationResponse = (
    result: AccountRegistrationTransportResponse,
  ): void => {
    reconcileRegistrationResponse(result);
  };

  const handleRegistrationError = (error: BrowserRuntimeIssue): void => {
    releasePendingAction("register");
    setRegistrationResult(null);
    setRequestIssue(error);
    setError("root.accountAccess", {
      type: error.code,
      message: error.message,
    });
  };

  const reconcileSignInResponse = (
    result: AuthenticatedAccountTransportResponse,
  ): void => {
    releasePendingAction("sign-in");
    formState.clearPassword();
    setValue("password", "", {
      shouldDirty: false,
      shouldTouch: false,
      shouldValidate: false,
    });
    identityBoundary.applyConfirmedIdentityResult(result);
    setRequestIssue(null);
    setRegistrationResult(null);
    clearErrors();
    formState.form_errors = {};

    navigate(projectLibraryPath, { replace: true });
  };

  const onSignInResult = (
    result: AuthenticatedAccountTransportResponse,
  ): void => {
    reconcileSignInResponse(result);
  };

  const onSignInError = (error: BrowserRuntimeIssue): void => {
    releasePendingAction("sign-in");
    setRequestIssue(error);
    setRegistrationResult(null);
    setError("root.accountAccess", {
      type: error.code,
      message: error.message,
    });
  };

  const onSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
    action: string,
  ): Promise<void> => {
    event.preventDefault();

    if (action !== "register" && action !== "sign-in") {
      throw new TypeError("Account action must be register or sign-in.");
    }

    const acceptedAction: AccountAccessAction = action;

    if (inFlightAction.current !== null) {
      return;
    }

    inFlightAction.current = acceptedAction;
    formState.submission_pending = true;
    setPendingAction(acceptedAction);
    setRequestIssue(null);
    setRegistrationResult(null);
    clearErrors();
    formState.form_errors = {};

    try {
      await handleSubmit(async (values) => {
        formState.email = values.email;
        formState.password = values.password;

        if (acceptedAction === "register") {
          const request: AccountRegistrationTransportRequest = {
            email: values.email,
            password: values.password,
          };

          //
          const result = await accountAccess.register(
            request.email,
            request.password,
          );
          //
          handleRegistrationResponse(result);
          return;
        }

        const request: AccountSignInTransportRequest = {
          email: values.email,
          password: values.password,
        };

        //
        const result = await accountAccess.signIn(
          request.email,
          request.password,
        );
        //
        onSignInResult(result);
      })(event);
    } catch (error: unknown) {
      const issue = accountAccessIssueFrom(error);

      if (acceptedAction === "register") {
        //
        handleRegistrationError(issue);
      } else {
        //
        onSignInError(issue);
      }
    } finally {
      releasePendingAction(acceptedAction);
    }
  };

  const emailRegistration = register("email");
  const passwordRegistration = register("password");

  const currentAccountId =
    identityProjection.state === AccountIdentityProjectionState.Authenticated
      ? identityProjection.identity?.accountId
      : undefined;

  if (currentAccountId !== undefined) {
    return (
      <PersonalProjectLibrary
        {...projectLibraryProps}
        accountId={currentAccountId}
        identityProjection={identityProjection}
      />
    );
  }

  const confirmedIdentity =
    identityProjection.state === AccountIdentityProjectionState.Authenticated
      ? identityProjection.identity
      : undefined;

  return (
    <main className="account-form" aria-labelledby="account-access-heading">
      <h1 id="account-access-heading">Access your ReelFlow workspace</h1>
      <p>Demo login: <strong>user@test.local</strong> · Password: <strong>test</strong></p>
      <h3>Demo Environment: Rendering resources are limited. You can edit as much as you want, but please when creating the file, avoid excessive layers, transitions and effects. - Astra (we tried all that we could)</h3>

      {confirmedIdentity !== undefined ? (
        <p aria-live="polite">Signed in as {confirmedIdentity.email}</p>
      ) : null}

      {identityProjection.state === AccountIdentityProjectionState.Unresolved ? (
        <p role="status">
          {identityReadPending ? "Checking account identity…" : "Account identity is unresolved."}
        </p>
      ) : null}

      {identityReadIssue !== null ? (
        <div className="action-error" role="alert">
          <p>{identityReadIssue.message}</p>
          {identityReadIssue.code ? <p>Code: {identityReadIssue.code}</p> : null}
          {identityReadIssue.httpStatus !== undefined ? (
            <p>HTTP status: {identityReadIssue.httpStatus}</p>
          ) : null}
          {identityReadIssue.correlationId !== undefined ? (
            <p>Server correlation ID: {identityReadIssue.correlationId}</p>
          ) : null}
          {identityReadIssue.requestId !== undefined ? (
            <p>Request ID: {identityReadIssue.requestId}</p>
          ) : null}
          <IconButton icon={RefreshCw}
            type="button"
            onClick={retryIdentityRead}
            disabled={identityReadPending}
          >
            Try again
          </IconButton>
        </div>
      ) : null}

      <form
        className="account-form-fields"
        onSubmit={(event) => {
          void onSubmit(event, selectedAction ?? "");
        }}
      >
        <label htmlFor="account-access-email">Email</label>
        <input
          id="account-access-email"
          type="text"
          autoComplete="email"
          disabled={pendingAction !== null}
          aria-invalid={errors.email !== undefined}
          {...emailRegistration}
          onChange={(event) => {
            void emailRegistration.onChange(event);
            formState.email = event.currentTarget.value;
          }}
        />

        <label htmlFor="account-access-password">Password</label>
        <input
          id="account-access-password"
          type="password"
          autoComplete={
            selectedAction === "register" ? "new-password" : "current-password"
          }
          disabled={pendingAction !== null}
          aria-invalid={errors.password !== undefined}
          {...passwordRegistration}
          onChange={(event) => {
            void passwordRegistration.onChange(event);
            formState.password = event.currentTarget.value;
          }}
        />

        <fieldset disabled={pendingAction !== null}>
          <legend>Choose an account action</legend>
          <label>
            <input
              type="radio"
              name="account-access-action"
              value="register"
              checked={selectedAction === "register"}
              onChange={() => {
                setSelectedAction("register");
                clearRequestFeedback();
              }}
            />
            Register
          </label>
          <label>
            <input
              type="radio"
              name="account-access-action"
              value="sign-in"
              checked={selectedAction === "sign-in"}
              onChange={() => {
                setSelectedAction("sign-in");
                clearRequestFeedback();
              }}
            />
            Sign in
          </label>
        </fieldset>

        <IconButton icon={selectedAction === "register" ? UserRoundPlus : LogIn}
          type="submit"
          disabled={pendingAction !== null || selectedAction === null}
        >
          {pendingAction === "register"
            ? "Registering…"
            : pendingAction === "sign-in"
              ? "Signing in…"
              : selectedAction === "register"
                ? "Create account"
                : selectedAction === "sign-in"
                  ? "Sign in"
                  : "Choose an account action"}
        </IconButton>
      </form>

      {pendingAction !== null ? (
        <p className="action-pending" role="status">
          {pendingAction === "register"
            ? "Creating your account…"
            : "Signing in…"}
        </p>
      ) : null}

      {requestIssue !== null ? (
        <div className="action-error" role="alert">
          <p>{requestIssue.message}</p>
          <p>Code: {requestIssue.code}</p>
          {requestIssue.httpStatus !== undefined ? (
            <p>HTTP status: {requestIssue.httpStatus}</p>
          ) : null}
          {requestIssue.correlationId !== undefined ? (
            <p>Server correlation ID: {requestIssue.correlationId}</p>
          ) : null}
          {requestIssue.requestId !== undefined ? (
            <p>Request ID: {requestIssue.requestId}</p>
          ) : null}
        </div>
      ) : null}

      {registrationResult !== null ? (
        <p className="action-confirmed" role="status">
          Account created successfully. Account ID: {registrationResult.account_id}.
          Sign in when you are ready to continue.
        </p>
      ) : null}
    </main>
  );
}

//
/*  */
/*  */
