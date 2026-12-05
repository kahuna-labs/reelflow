export interface HttpErrorTransportBody {
  code: string;
  message: string;
  correlationId: string;
}

export type JsonTransport = {
  contentType: "application/json";
  errorBody: HttpErrorTransportBody;
};

export type MultipartUploadTransport = {
  contentType: "multipart/form-data";
  body: FormData;
  filePartName: string;
};

export type BinaryDownloadTransport = {
  body: Blob;
  productionArtifactContentType: "video/mp4";
  portablePackageContentType: "application/zip";
};

export interface BrowserRuntimeIssue {
  code: string;
  message: string;
  correlationId?: string;
  requestId?: string;
  httpStatus?: number;
}
