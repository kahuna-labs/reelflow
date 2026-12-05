export type ProtectedOperation =
  | "read_project"
  | "save_project"
  | "duplicate_project"
  | "rename_project"
  | "delete_project"
  | "create_project"
  | "read_project_collection"
  | "create_project_from_template"
  | "read_revision_identity"
  | "create_template"
  | "read_template_collection"
  | "read_template"
  | "rename_template"
  | "remove_template"
  | "upload_source_media"
  | "read_private_source"
  | "read_source_collection"
  | "read_production_input"
  | "delete_source_media"
  | "import_project_package"
  | "export_project_package"
  | "download_project_package"
  | "read_export_input"
  | "submit_production"
  | "read_production_history"
  | "read_production_status"
  | "cancel_production"
  | "read_production_artifact";

export interface AuthenticatedRequestPrincipal {
  accountId: string;
}

export interface AccessControlContract {
  resolvePrincipal(
    request: Request,
  ): Promise<AuthenticatedRequestPrincipal>;

  authorizeOwnerOperation(
    principal: AuthenticatedRequestPrincipal,
    operation: ProtectedOperation,
    resourceId: string,
  ): Promise<"permit" | "deny">;

  executeProtectedOperation<T>(
    request: Request,
    operation: ProtectedOperation,
    resourceId: string,
    handler: () => Promise<T>,
  ): Promise<T>;

  validateUnsafeOrigin(
    request: Request,
    configuredApplicationOrigin: string,
  ): void;
}
