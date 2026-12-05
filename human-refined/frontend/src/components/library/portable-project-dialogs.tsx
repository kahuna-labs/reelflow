import * as React from "react";

import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { PortablePackageTransferRuntimeProjection } from "../../state/browserState";

function importFailureMessage(httpStatus: number | undefined): string {
  if (httpStatus === 422) {
    return "The package or its embedded media did not pass validation. Choose a supported, intact package and try again.";
  }

  if (httpStatus === 413) {
    return "An embedded media item exceeds the supported size. Use a package with smaller media and try again.";
  }

  if (httpStatus === 429) {
    return "The import would exceed the account's committed source-media quota. Review source usage before trying again.";
  }

  return "The package could not be imported. Review the selected file and try again using the library's import control.";
}

export function presentImportFailure(
  error: BrowserRuntimeIssue,
): React.ReactElement {
  const message = importFailureMessage(error.httpStatus);

  return (
    <section className="portable-project-dialog action-error" role="alert">
      <h2>Portable project import failed</h2>
      <p>{message}</p>
      {error.correlationId === undefined ? null : (
        <p>
          Reference: <code>{error.correlationId}</code>
        </p>
      )}
    </section>
  );
}

export function PortableProjectDialogs({
  transfer,
  issue,
}: {
  transfer: PortablePackageTransferRuntimeProjection;
  issue: BrowserRuntimeIssue | null;
}): React.ReactElement {
  let feedback: React.ReactElement | null = null;

  switch (transfer.state) {
    case "importing":
      feedback = (
        <p className="action-pending" role="status">
          Importing and validating the package. No project or source is treated
          as accepted until the import completes.
        </p>
      );
      break;
    case "exporting":
      feedback = (
        <p className="action-pending" role="status">
          Preparing the portable project package.
        </p>
      );
      break;
    case "ready":
      feedback = (
        <p className="action-pending" role="status">
          The portable project transfer is ready.
        </p>
      );
      break;
    case "failed":
      feedback =
        issue === null ? (
          <section className="portable-project-dialog action-error" role="alert">
            <h2>Portable project import failed</h2>
            <p>
              The package could not be imported. Review the selected file and
              try again using the library&apos;s import control.
            </p>
          </section>
        ) : (
          presentImportFailure(issue)
        );
      break;
    case "idle":
      break;
  }

  // TODO: PersonalProjectLibrary currently retains only formatted importError and does not render this component; preserve the normalized issue and pass the transfer projection into PortableProjectDialogs. TODO: related to component flow id(s) (ABReqId201)
  return (
    <div className="portable-project-dialogs" aria-live="polite">
      {feedback}
    </div>
  );
}

// 
// 
