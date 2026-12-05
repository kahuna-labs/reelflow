import type { FieldErrors } from "react-hook-form";

type AccountAccessFormValues = {
  email: string;
  password: string;
};

export class AccountAccessFormState {
  email = "";
  password = "";
  form_errors: FieldErrors<AccountAccessFormValues> = {};
  submission_pending = false;

  // 
  reset(): void {
    this.email = "";
    this.password = "";
    this.form_errors = {};
    this.submission_pending = false;
  }

  clearPassword(): void {
    this.password = "";
  }
}
