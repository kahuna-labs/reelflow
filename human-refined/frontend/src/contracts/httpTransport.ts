export interface BinaryDownloadTransport {
  body: Blob;
  productionArtifactContentType: "video/mp4";
  portablePackageContentType: "application/zip";
}

export interface HttpErrorTransportBody {
  code: string;
  message: string;
  correlationId: string;
}

export interface MultipartUploadTransport {
  contentType: "multipart/form-data";
  body: FormData;
  filePartName: string;
}

export interface JsonTransport {
  contentType: "application/json";
  errorBody: HttpErrorTransportBody;
}

export interface BrowserRuntimeIssue {
  code: string;
  message: string;
  correlationId?: string;
  requestId?: string;
  httpStatus?: number;
}
