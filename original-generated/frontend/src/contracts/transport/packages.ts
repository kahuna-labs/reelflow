export interface PortableProjectExportTransportRequest {
  revision_id: string;
}

export interface PortableProjectExportTransportResponse {
  package_id: string;
  revision_id: string;
  suggested_filename: string;
  mime_type: "application/zip";
}

export interface POST_api_projects_project_id_packages_Export {
  method: "POST";
  path: "/api/projects/{project_id}/packages";
  pathParams: { project_id: string };
  queryParams: Record<string, never>;
  requestBody: PortableProjectExportTransportRequest;
  responseBody: PortableProjectExportTransportResponse;
}

export const PORTABLE_PROJECT_PACKAGE_IMPORT_FILE_PART_NAME = "package" as const;

export interface POST_api_project_packages_import {
  method: "POST";
  path: "/api/project-packages/import";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: FormData;
  responseBody: PortableProjectImportTransportResponse;
  wireFormat: "multipart/form-data";
  filePartName: typeof PORTABLE_PROJECT_PACKAGE_IMPORT_FILE_PART_NAME;
}

export interface PortableProjectImportTransportResponse {
  project_id: string;
  revision_id: string;
  source_ids: string[];
}
