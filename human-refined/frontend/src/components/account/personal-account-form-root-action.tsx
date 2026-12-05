import { IconButton } from "../shared/icon-button";
import { LogIn, LogOut, RefreshCw, UserRoundPlus } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";

import type { AuthenticationIdentityProjectionBoundary } from "../../state/authentication/authentication-identity-projection-boundary";
import type {
  IAccountAccessInterface,
  IAuthenticationIdentityProjectionBoundary,
} from "../../contracts/account";
import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type {
  AccountIdentityReadTransportResponse,
  AccountRegistrationTransportResponse,
  AuthenticatedAccountTransportResponse,
} from "../../contracts/transport/account";
import {
  AccountIdentityProjectionState,
  type AuthenticatedAccountIdentityProjection,
} from "../../state/browserState";

type AccountCredentials = {
  email: string;
  password: string;
};

type AccountIdentityBoundary = IAuthenticationIdentityProjectionBoundary &
  Pick<
    AuthenticationIdentityProjectionBoundary,
    | "ResolveIdentityForAccountProjection"
    | "useIdentityProjection"
    | "applyConfirmedResponse"
  >;

interface PersonalAccountFormRootActionProps {
  accountAccess: IAccountAccessInterface;
  identityBoundary: AccountIdentityBoundary;
  onAuthenticated(): void;
}

type AccountAction = "register" | "sign_in" | "sign_out";

export function PersonalAccountFormRootAction({
  accountAccess,
  identityBoundary,
  onAuthenticated,
}: PersonalAccountFormRootActionProps): React.ReactElement {
  const projection = identityBoundary.useIdentityProjection();
  const { register, handleSubmit, setValue } = useForm<AccountCredentials>({
    defaultValues: {
      email: "",
      password: "",
    },
  });
  const [mode, setMode] = useState<"sign_in" | "register">("sign_in");
  const [pendingAction, setPendingAction] = useState<AccountAction | null>(
    null,
  );
  const [formFeedback, setFormFeedback] = useState<string | null>(null);
  const [signOutFeedback, setSignOutFeedback] = useState<string | null>(null);
  const [signOutIssue, setSignOutIssue] =
    useState<BrowserRuntimeIssue | null>(null);
  const activeAction = useRef<AccountAction | null>(null);

  const identityReadMutation = useMutation<
    AccountIdentityReadTransportResponse,
    BrowserRuntimeIssue,
    void
  >({
    mutationFn: () =>
      identityBoundary.ResolveIdentityForAccountProjection(),
  });

  // 
  useEffect(() => {
    if (projection.state !== AccountIdentityProjectionState.Unresolved) {
      return;
    }

    identityReadMutation.mutate();
  }, [identityReadMutation.mutate, projection.state]);

  // 
  const registrationMutation = useMutation<
    AccountRegistrationTransportResponse,
    BrowserRuntimeIssue,
    AccountCredentials
  >({
    mutationFn: (credentials) =>
      accountAccess.register(credentials.email, credentials.password),
    onSuccess: () => {
      setFormFeedback("Registration confirmed. Sign in to continue.");
    },
    onSettled: () => {
      activeAction.current = null;
      setPendingAction(null);
    },
  });

  // 
  const signInMutation = useMutation<
    AuthenticatedAccountTransportResponse,
    BrowserRuntimeIssue,
    AccountCredentials
  >({
    mutationFn: (credentials) =>
      accountAccess.signIn(credentials.email, credentials.password),
    onSuccess: (response) => {
      identityBoundary.applyConfirmedIdentityResult(response);
      setValue("password", "", {
        shouldDirty: false,
        shouldTouch: false,
        shouldValidate: false,
      });
      setFormFeedback("Sign-in confirmed.");
      // TODO: The application root must bind this callback to its existing personal-library navigation action. TODO: related to component flow id(s) (ABReqId135)
      onAuthenticated();
    },
    onSettled: () => {
      activeAction.current = null;
      setPendingAction(null);
    },
  });

  // 
  function onSignOutResult(result: Record<string, never>): void {
    identityBoundary.applyConfirmedLogoutResult(result);
    setValue("password", "", {
      shouldDirty: false,
      shouldTouch: false,
      shouldValidate: false,
    });
    setSignOutIssue(null);
    setSignOutFeedback("Signed out.");
  }

  // 
  function onSignOutError(error: BrowserRuntimeIssue): void {
    setSignOutIssue(error);
    setSignOutFeedback(null);
  }

  // 
  const signOutMutation = useMutation<
    Record<string, never>,
    BrowserRuntimeIssue,
    void
  >({
    mutationFn: () => accountAccess.signOut(),
    onSuccess: onSignOutResult,
    onError: onSignOutError,
    onSettled: () => {
      activeAction.current = null;
      setPendingAction(null);
    },
  });

  function submitCredentials(credentials: AccountCredentials): void {
    if (activeAction.current !== null) {
      return;
    }

    setFormFeedback(null);

    if (mode === "register") {
      activeAction.current = "register";
      setPendingAction("register");
      registrationMutation.mutate(credentials);
      return;
    }

    activeAction.current = "sign_in";
    setPendingAction("sign_in");
    signInMutation.mutate(credentials);
  }

  function selectMode(nextMode: "sign_in" | "register"): void {
    if (activeAction.current !== null) {
      return;
    }

    setMode(nextMode);
    setFormFeedback(null);
    registrationMutation.reset();
    signInMutation.reset();
  }

  function signOut(): void {
    if (activeAction.current !== null) {
      return;
    }

    activeAction.current = "sign_out";
    setPendingAction("sign_out");
    setSignOutFeedback(null);
    setSignOutIssue(null);
    signOutMutation.reset();
    signOutMutation.mutate();
  }

  // 
  function renderIdentityProjection(
    current: AuthenticatedAccountIdentityProjection,
  ): React.ReactNode {
    if (current.state === AccountIdentityProjectionState.Authenticated) {
      const identity = current.identity;

      if (identity === undefined) {
        throw new TypeError(
          "An authenticated identity projection must include an identity.",
        );
      }

      return (
        <div className="account-identity" aria-live="polite">
          <span>{identity.email}</span>
          <span className="visually-hidden" aria-label="Account ID">
            {identity.accountId}
          </span>
          <IconButton icon={LogOut}
            type="button"
            onClick={signOut}
            disabled={pendingAction !== null}
          >
            {pendingAction === "sign_out" ? "Signing out…" : "Sign out"}
          </IconButton>
          {signOutFeedback !== null && (
            <span role="status">{signOutFeedback}</span>
          )}
          {signOutIssue !== null && (
            <span className="action-error" role="alert">
              {signOutIssue.message}
            </span>
          )}
        </div>
      );
    }

    if (current.state === AccountIdentityProjectionState.Unauthenticated) {
      return <span role="status">Signed out</span>;
    }

    return (
      <div className="account-identity" aria-live="polite">
        <span role="status">
          {identityReadMutation.isPending
            ? "Checking account status…"
            : "Account identity unresolved."}
        </span>
        {current.lastKnownIdentity !== undefined && (
          <span>
            Previously confirmed: {current.lastKnownIdentity.email}
          </span>
        )}
        {identityReadMutation.error !== null && (
          <span className="action-error" role="alert">
            {identityReadMutation.error.message}
          </span>
        )}
        <IconButton icon={RefreshCw}
          type="button"
          onClick={() => {
            identityReadMutation.reset();
            identityReadMutation.mutate();
          }}
          disabled={identityReadMutation.isPending}
        >
          Retry identity read
        </IconButton>
      </div>
    );
  }

  return (
    <header className="account-control" aria-label="Account controls">
      {renderIdentityProjection(projection)}

      {projection.state === AccountIdentityProjectionState.Unauthenticated && (
        <section className="account-form" aria-label="Account access">
          <div role="group" aria-label="Account action">
            <IconButton icon={LogIn}
              type="button"
              aria-pressed={mode === "sign_in"}
              onClick={() => selectMode("sign_in")}
              disabled={pendingAction !== null}
            >
              Sign in
            </IconButton>
            <IconButton icon={UserRoundPlus}
              type="button"
              aria-pressed={mode === "register"}
              onClick={() => selectMode("register")}
              disabled={pendingAction !== null}
            >
              Register
            </IconButton>
          </div>

          <form onSubmit={handleSubmit(submitCredentials)}>
            <label className="form-field">
              Email
              <input
                type="email"
                autoComplete="email"
                {...register("email")}
                disabled={pendingAction !== null}
              />
            </label>
            <label className="form-field">
              Password
              <input
                type="password"
                autoComplete={
                  mode === "register" ? "new-password" : "current-password"
                }
                {...register("password")}
                disabled={pendingAction !== null}
              />
            </label>
            <IconButton icon={mode === "register" ? UserRoundPlus : LogIn} type="submit" disabled={pendingAction !== null}>
              {pendingAction === "register"
                ? "Registering…"
                : pendingAction === "sign_in"
                  ? "Signing in…"
                  : mode === "register"
                    ? "Create account"
                    : "Sign in"}
            </IconButton>
          </form>

          {formFeedback !== null && (
            <span role="status">{formFeedback}</span>
          )}
          {mode === "register" && registrationMutation.error !== null && (
            <span className="action-error" role="alert">
              {registrationMutation.error.message}
            </span>
          )}
          {mode === "sign_in" && signInMutation.error !== null && (
            <span className="action-error" role="alert">
              {signInMutation.error.message}
            </span>
          )}
        </section>
      )}
    </header>
  );
}

// 
