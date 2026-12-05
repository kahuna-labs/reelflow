import { useEffect, useState } from "react";
import type { ComponentProps } from "react";

import { AccountAccessFormState } from "../../state/account/account-access-form-state";
import { PersonalAccountFormAccessEntry } from "./personal-account-form-access-entry";

export type PersonalAccountFormAccessEntryBindings = ComponentProps<
  typeof PersonalAccountFormAccessEntry
>;

type PersonalAccessEntryProps = Omit<
  PersonalAccountFormAccessEntryBindings,
  "formState"
>;

export function PersonalAccessEntry(
  props: PersonalAccessEntryProps,
): JSX.Element {
  const [formState] = useState(() => new AccountAccessFormState());

  //  Retain the parent-provided identity boundary through the form props; clear only this entry's password when it departs.
  useEffect(() => {
    return () => {
      formState.clearPassword();
    };
  }, [formState]);

  return <PersonalAccountFormAccessEntry {...props} formState={formState} />;
}

// 
