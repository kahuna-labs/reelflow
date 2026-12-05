import type { BrowserRuntimeIssue } from "../../contracts/httpTransport";
import type { IPersonalProjectLibrary } from "../../contracts/library";
import type { PortableProjectImportTransportResponse } from "../../contracts/transport/packages";
import { PortableProjectPackageInterface } from "../../api/projects/portable-project-package-interface";

type ImportLibraryCallbacks = Pick<
  IPersonalProjectLibrary,
  "handlePortableProjectImportFailure" | "refreshProjectCollectionAfterImport"
>;

function isBrowserRuntimeIssue(value: unknown): value is BrowserRuntimeIssue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.code === "string" &&
    typeof candidate.message === "string" &&
    (candidate.correlationId === undefined ||
      typeof candidate.correlationId === "string") &&
    (candidate.requestId === undefined ||
      typeof candidate.requestId === "string") &&
    (candidate.httpStatus === undefined ||
      typeof candidate.httpStatus === "number")
  );
}

function requirePackageFile(formData: FormData): File {
  const packageEntry = formData.get("package");
  if (!(packageEntry instanceof File)) {
    throw new TypeError('Portable project import requires a File in the "package" form field.');
  }

  return packageEntry;
}

export class PortableProjectImportMutation {
  constructor(
    private readonly packageInterface: PortableProjectPackageInterface,
    private readonly library: ImportLibraryCallbacks,
  ) {}

  async mutate(
    formData: FormData,
  ): Promise<PortableProjectImportTransportResponse> {
    const file = requirePackageFile(formData);

    // 
    let importedProject: PortableProjectImportTransportResponse;
    try {
      importedProject = await this.packageInterface.import(file);
    } catch (error: unknown) {
      if (isBrowserRuntimeIssue(error)) {
        this.onError(error);
      }
      throw error;
    }

    //  Refresh the existing collection after server-confirmed import and before the caller proceeds to project opening.
    await this.library.refreshProjectCollectionAfterImport();
    return importedProject;
  }

  onError(error: BrowserRuntimeIssue): void {
    // The library maps httpStatus to contextual feedback; correlationId and requestId remain distinct.
    // 
    this.library.handlePortableProjectImportFailure(error);
  }
}

// 
