import type { PortableProjectImportTransportResponse } from "../packages";

export interface POST_api_project_packages_import {
  method: "POST";
  path: "/api/project-packages/import";
  pathParams: Record<string, never>;
  queryParams: Record<string, never>;
  requestBody: FormData;
  responseBody: PortableProjectImportTransportResponse;
  wireFormat: "multipart/form-data";
  filePartName: "package";
}

export interface GET_api_project_packages_package_id_Download {
  method: "GET";
  path: "/api/project-packages/{package_id}";
  pathParams: { package_id: string };
  queryParams: Record<string, never>;
  requestBody: void;
  responseBody: Blob;
  responseHeaders: {
    "Content-Type": "application/zip";
    "Content-Disposition": string;
  };
}
