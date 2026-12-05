export interface PortableProjectExportTransportRequest {
  revision_id: string;
}

export interface PortableProjectExportTransportResponse {
  package_id: string;
  revision_id: string;
  suggested_filename: string;
  mime_type: "application/zip";
}

export interface PortableProjectImportTransportResponse {
  project_id: string;
  revision_id: string;
  source_ids: string[];
}
