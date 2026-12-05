import { IconButton } from "../../shared/icon-button";
import { Eye, File, FileX, Info, PanelLeft, Plus, RefreshCw, Trash2, X } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import type { BrowserRuntimeIssue } from "../../../contracts/httpTransport";
import type {
  SourceMediaDeletionTransportResponse,
  SourceMediaPropertiesTransportResponse,
  SourceRepresentationType,
  SourceMediaUploadTransportResponse,
} from "../../../contracts/transport/media";
import type {
  MediaUploadRuntimeItem,
  MediaUploadRuntimeLedger,
  SourceMediaCollectionRuntimeProjection,
  SourceMediaLibraryItemProjection,
} from "../../../state/browserState";
import { SourceMediaKind } from "../../../types/domain";
import type { CompositionAuthoringController } from "../../../controllers/editor/composition-authoring-controller";
import type { EditorCompositionState } from "../../../state/editor/editor-composition-state";
import type { EditorUiState } from "../../../state/editor/editor-ui-state";
import type { MediaAssetInterface } from "../../../api/media/media-asset-interface";
import type { SourceMediaCollectionQuery } from "../../../queries/media/source-media-collection-query";

interface EditorMediaLibraryProps {
  projectId: string;
  accountId: string;
  isOpen: boolean;
  uploadLedger: MediaUploadRuntimeLedger;
  mediaAssetInterface: MediaAssetInterface;
  sourceMediaCollectionQuery: SourceMediaCollectionQuery;
  editorCompositionState: EditorCompositionState;
  editorUiState: EditorUiState;
  compositionAuthoringController: CompositionAuthoringController;
  projectSettings?: React.ReactNode;
  onPanelToggle(projectId: string, isOpen: boolean): void;
  onSourceCollectionProjectionChange(
    projectId: string,
    projection: SourceMediaCollectionRuntimeProjection,
  ): void;
}

type InspectionValue<T> = {
  state: "idle" | "loading" | "confirmed" | "failed";
  value?: T;
  issue?: BrowserRuntimeIssue;
};

interface SourceInspection {
  preview: InspectionValue<Blob>;
  properties: InspectionValue<SourceMediaPropertiesTransportResponse>;
}

type SourceRepresentation = {
  state: "loading" | "confirmed" | "failed";
  value?: Blob;
  issue?: BrowserRuntimeIssue;
};

interface UploadProjection {
  accountId: string;
  items: MediaUploadRuntimeLedger;
}

interface CollectionProjectionSlot {
  accountId: string;
  projection: SourceMediaCollectionRuntimeProjection;
}

const EMPTY_INSPECTION: SourceInspection = {
  preview: { state: "idle" },
  properties: { state: "idle" },
};

function issueFrom(error: unknown): BrowserRuntimeIssue {
  if (error instanceof Error) {
    return { code: error.name, message: error.message };
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return {
      code: error.code,
      message: error.message,
      ...("correlationId" in error &&
      typeof error.correlationId === "string"
        ? { correlationId: error.correlationId }
        : {}),
      ...("requestId" in error && typeof error.requestId === "string"
        ? { requestId: error.requestId }
        : {}),
      ...("httpStatus" in error && typeof error.httpStatus === "number"
        ? { httpStatus: error.httpStatus }
        : {}),
    };
  }

  throw new TypeError(
    "The media operation failed without a normalized browser issue.",
  );
}

function compareSources(
  left: SourceMediaLibraryItemProjection,
  right: SourceMediaLibraryItemProjection,
): number {
  if (left.filename < right.filename) {
    return -1;
  }
  if (left.filename > right.filename) {
    return 1;
  }
  if (left.sourceId < right.sourceId) {
    return -1;
  }
  if (left.sourceId > right.sourceId) {
    return 1;
  }
  return 0;
}

function validateCollectionProjection(
  projection: SourceMediaCollectionRuntimeProjection,
): SourceMediaCollectionRuntimeProjection {
  for (const source of projection.sources) {
    if (source.kind !== source.metadata.kind) {
      throw new TypeError(
        `Source ${source.sourceId} has inconsistent media-kind metadata.`,
      );
    }
  }

  return {
    ...projection,
    sources: [...projection.sources].sort(compareSources),
  };
}

function inspectionKey(accountId: string, sourceId: string): string {
  return `${accountId}\u0000${sourceId}`;
}

function representationKey(
  accountId: string,
  sourceId: string,
  representationType: SourceRepresentationType,
): string {
  return `${accountId}\u0000${sourceId}\u0000${representationType}`;
}

function metadataDescription(
  source: SourceMediaLibraryItemProjection,
): string[] {
  const metadata = source.metadata;

  if (metadata.kind === "video") {
    return [
      `Duration: ${metadata.durationSeconds} seconds`,
      `Dimensions: ${metadata.width} × ${metadata.height}`,
      ...(metadata.frameRate === null ? [] : [
        `Frame rate: ${Number(metadata.frameRate.toFixed(3))} fps`,
      ]),
      metadata.hasAudio ? "Audio present" : "No audio",
    ];
  }

  if (metadata.kind === "image") {
    return [`Dimensions: ${metadata.width} × ${metadata.height}`];
  }

  return [
    `Duration: ${metadata.durationSeconds} seconds`,
    `Channels: ${metadata.channels}`,
    `Sample rate: ${metadata.sampleRate} Hz`,
  ];
}

function kindLabel(kind: SourceMediaKind): string {
  switch (kind) {
    case SourceMediaKind.Video:
      return "Video";
    case SourceMediaKind.Image:
      return "Image";
    case SourceMediaKind.Audio:
      return "Audio";
  }
}

function currentInspectionValue<T>(
  previous: InspectionValue<T>,
): T | undefined {
  if (previous.state === "confirmed") {
    return previous.value;
  }

  return previous.value;
}

function useMediaObjectUrl(blob: Blob): string | undefined {
  const [resource, setResource] = useState<{ blob: Blob; url: string }>();

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    setResource({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  return resource?.blob === blob ? resource.url : undefined;
}

function SourceBlobImage({
  blob,
  alt,
}: {
  blob: Blob;
  alt: string;
}): React.ReactElement {
  const objectUrl = useMediaObjectUrl(blob);
  return <img src={objectUrl} alt={alt} />;
}

function SourcePreviewMedia({
  blob,
  kind,
  filename,
}: {
  blob: Blob;
  kind: SourceMediaKind;
  filename: string;
}): React.ReactElement {
  const objectUrl = useMediaObjectUrl(blob);

  if (
    kind === SourceMediaKind.Image ||
    (kind === SourceMediaKind.Video && blob.type.startsWith("image/"))
  ) {
    return <img src={objectUrl} alt={`Preview of ${filename}`} />;
  }

  if (kind === SourceMediaKind.Video) {
    return (
      <video
        controls
        preload="metadata"
        src={objectUrl}
        aria-label={`Preview of ${filename}`}
      />
    );
  }

  return (
    <audio
      controls
      preload="metadata"
      src={objectUrl}
      aria-label={`Preview of ${filename}`}
    />
  );
}

function SourcePreviewDialog({
  source,
  mediaAssetInterface,
  onClose,
}: {
  source: SourceMediaLibraryItemProjection;
  mediaAssetInterface: MediaAssetInterface;
  onClose(): void;
}): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<InspectionValue<Blob>>({ state: "loading" });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  useEffect(() => {
    let current = true;
    setPreview({ state: "loading" });
    void mediaAssetInterface.sourcePreview(source.sourceId, {
      playback: source.kind === SourceMediaKind.Video,
    }).then((blob) => {
      if (current) setPreview({ state: "confirmed", value: blob });
    }).catch((error: unknown) => {
      if (current) setPreview({ state: "failed", issue: issueFrom(error) });
    });
    return () => { current = false; };
  }, [attempt, mediaAssetInterface, source.kind, source.sourceId]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="source-preview-dialog"
      aria-labelledby="source-preview-heading"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <header>
        <h2 id="source-preview-heading">{source.filename}</h2>
        <IconButton icon={X} className="source-preview-close" type="button" onClick={onClose}>Close preview</IconButton>
      </header>
      {preview.state === "loading" ? <p role="status">Loading preview…</p> : null}
      {preview.state === "failed" ? (
        <div>
          <p className="action-error" role="alert">{preview.issue?.message}</p>
          <IconButton icon={RefreshCw} type="button" onClick={() => setAttempt((value) => value + 1)}>Retry preview</IconButton>
        </div>
      ) : null}
      {preview.value !== undefined ? <SourcePreviewMedia blob={preview.value} kind={source.kind} filename={source.filename} /> : null}
    </dialog>,
    document.body,
  );
}

export function EditorMediaLibrary({
  projectId,
  accountId,
  isOpen,
  uploadLedger,
  mediaAssetInterface,
  sourceMediaCollectionQuery,
  editorCompositionState,
  editorUiState,
  compositionAuthoringController,
  projectSettings,
  onPanelToggle,
  onSourceCollectionProjectionChange,
}: EditorMediaLibraryProps): React.ReactElement {
  const [collectionSlot, setCollectionSlot] =
    useState<CollectionProjectionSlot>(() => ({
      accountId,
      projection: {
        accountId,
        state: "unresolved",
        sources: [],
      },
    }));
  const [uploadProjection, setUploadProjection] = useState<UploadProjection>(
    () => ({
      accountId,
      items: new Map(uploadLedger),
    }),
  );

  const [inspectionBySource, setInspectionBySource] = useState<
    Map<string, SourceInspection>
  >(() => new Map());
  const [representations, setRepresentations] = useState<
    Map<string, SourceRepresentation>
  >(() => new Map());

  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(
    null,
  );
  const [deleteConfirmationSourceId, setDeleteConfirmationSourceId] =
    useState<string | null>(null);
  const [deletingSources, setDeletingSources] = useState<Set<string>>(
    () => new Set(),
  );
  const [deletionIssues, setDeletionIssues] = useState<
    Map<string, BrowserRuntimeIssue>
  >(() => new Map());
  const [insertionFeedback, setInsertionFeedback] =
    useState<string | null>(null);
  const [previewDialogSourceId, setPreviewDialogSourceId] = useState<string | null>(null);
  const [imageDurationInputBySourceId, setImageDurationInputBySourceId] =
    useState<Map<string, string>>(() => new Map());

  const activeAccountIdRef = useRef(accountId);
  activeAccountIdRef.current = accountId;

  const pendingUploadFilesRef = useRef(new WeakMap<File, string>());

  const uploadProjectionRef = useRef(uploadProjection);
  uploadProjectionRef.current = uploadProjection;

  const collectionSlotRef = useRef(collectionSlot);
  collectionSlotRef.current = collectionSlot;

  const inspectionRef = useRef(inspectionBySource);
  inspectionRef.current = inspectionBySource;

  const representationRequestsRef = useRef(new Set<string>());
  const inspectionRequestsRef = useRef(new Set<string>());
  const deletionRequestsRef = useRef(new Set<string>());

  const unresolvedCollection = useMemo<SourceMediaCollectionRuntimeProjection>(
    () => ({
      accountId,
      state: "unresolved",
      sources: [],
    }),
    [accountId],
  );

  const collectionProjection =
    collectionSlot.accountId === accountId
      ? collectionSlot.projection
      : unresolvedCollection;

  const uploadItems =
    uploadProjection.accountId === accountId
      ? uploadProjection.items
      : new Map<string, MediaUploadRuntimeItem>();

  const publishCollectionProjection = useCallback(
    (rawProjection: SourceMediaCollectionRuntimeProjection): void => {
      if (rawProjection.accountId !== accountId) {
        throw new TypeError(
          "The source collection projection belongs to another account query.",
        );
      }

      const projection = validateCollectionProjection(rawProjection);
      const nextSlot = { accountId, projection };
      collectionSlotRef.current = nextSlot;
      setCollectionSlot(nextSlot);

      editorCompositionState.setProjectSourceMetadata(projectId, projection);
      onSourceCollectionProjectionChange(projectId, projection);
    },
    [
      accountId,
      editorCompositionState,
      onSourceCollectionProjectionChange,
      projectId,
    ],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    return sourceMediaCollectionQuery.subscribe(accountId, (projection) => {
      publishCollectionProjection(projection);
    });
  }, [
    accountId,
    isOpen,
    publishCollectionProjection,
    sourceMediaCollectionQuery,
  ]);

  useEffect(() => {
    if (uploadProjection.accountId === accountId) {
      return;
    }

    const nextProjection: UploadProjection = {
      accountId,
      items: new Map(),
    };
    uploadLedger.clear();
    uploadProjectionRef.current = nextProjection;
    setUploadProjection(nextProjection);
  }, [accountId, uploadLedger, uploadProjection.accountId]);

  const replaceUploadItems = useCallback(
    (items: MediaUploadRuntimeLedger): void => {
      const nextItems = new Map(items);
      const currentLedger = uploadLedger;
      currentLedger.clear();
      for (const [uploadId, item] of nextItems) {
        currentLedger.set(uploadId, item);
      }

      const nextProjection = { accountId, items: nextItems };
      uploadProjectionRef.current = nextProjection;
      setUploadProjection(nextProjection);
    },
    [accountId, uploadLedger],
  );

  const updateUploadItem = useCallback(
    (
      uploadId: string,
      update: (current: MediaUploadRuntimeItem | undefined) =>
        | MediaUploadRuntimeItem
        | undefined,
    ): void => {
      const currentProjection =
        uploadProjectionRef.current.accountId === accountId
          ? uploadProjectionRef.current.items
          : new Map<string, MediaUploadRuntimeItem>();
      const nextItems = new Map(currentProjection);
      const nextItem = update(nextItems.get(uploadId));

      if (nextItem === undefined) {
        nextItems.delete(uploadId);
      } else {
        nextItems.set(uploadId, nextItem);
      }

      replaceUploadItems(nextItems);
    },
    [accountId, replaceUploadItems],
  );

  useEffect(() => {
    if (
      collectionProjection.accountId !== accountId ||
      collectionProjection.state !== "confirmed"
    ) {
      return;
    }

    const confirmedSourceIds = new Set(
      collectionProjection.sources.map((source) => source.sourceId),
    );
    let changed = false;
    const nextItems = new Map(uploadItems);
    for (const [uploadId, item] of uploadItems) {
      if (
        item.status === "ready" &&
        item.source_id !== undefined &&
        confirmedSourceIds.has(item.source_id)
      ) {
        nextItems.delete(uploadId);
        changed = true;
      }
    }

    if (changed) {
      replaceUploadItems(nextItems);
    }
  }, [
    accountId,
    collectionProjection,
    replaceUploadItems,
    uploadItems,
  ]);

  const handleSourceCollectionReadError = useCallback(
    (issue: BrowserRuntimeIssue): void => {
      const current =
        collectionSlotRef.current.accountId === accountId
          ? collectionSlotRef.current.projection
          : unresolvedCollection;
      const hasConfirmedData =
        current.state === "confirmed" ||
        current.state === "refreshing" ||
        current.state === "last_known";

      const nextProjection: SourceMediaCollectionRuntimeProjection = {
        accountId,
        state: hasConfirmedData ? "last_known" : "unavailable",
        sources: hasConfirmedData ? current.sources : [],
        issue,
      };

      const nextSlot = { accountId, projection: nextProjection };
      collectionSlotRef.current = nextSlot;
      setCollectionSlot(nextSlot);
      onSourceCollectionProjectionChange(projectId, nextProjection);
    },
    [
      accountId,
      onSourceCollectionProjectionChange,
      projectId,
      unresolvedCollection,
    ],
  );

  const retrySourceCollection = useCallback(async (): Promise<void> => {
    const current =
      collectionSlotRef.current.accountId === accountId
        ? collectionSlotRef.current.projection
        : unresolvedCollection;
    const hasConfirmedData =
      current.state === "confirmed" ||
      current.state === "refreshing" ||
      current.state === "last_known";

    publishCollectionProjection({
      ...current,
      state: hasConfirmedData ? "refreshing" : "loading",
    });

    try {
      const refreshed = await sourceMediaCollectionQuery.refetch(accountId);
      publishCollectionProjection(refreshed);

      if (
        refreshed.state === "last_known" ||
        refreshed.state === "unavailable"
      ) {
        handleSourceCollectionReadError(
          refreshed.issue ?? {
            code: "source_collection_refresh_failed",
            message: "The source collection could not be refreshed.",
          },
        );
      }
    } catch (error: unknown) {
      handleSourceCollectionReadError(issueFrom(error));
    }
  }, [
    accountId,
    handleSourceCollectionReadError,
    publishCollectionProjection,
    sourceMediaCollectionQuery,
    unresolvedCollection,
  ]);

  const requestSourceCollection = useCallback(
    async (): Promise<void> => retrySourceCollection(),
    [retrySourceCollection],
  );

  const handleSourcePreviewError = useCallback(
    (sourceId: string, issue: BrowserRuntimeIssue): void => {
      const key = inspectionKey(accountId, sourceId);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const nextInspection: SourceInspection = {
        ...current,
        preview: {
          state: "failed",
          ...(currentInspectionValue(current.preview) === undefined
            ? {}
            : { value: currentInspectionValue(current.preview) }),
          issue,
        },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);
    },
    [accountId],
  );

  const handleSourcePropertiesError = useCallback(
    (sourceId: string, issue: BrowserRuntimeIssue): void => {
      const key = inspectionKey(accountId, sourceId);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const previousValue = currentInspectionValue(current.properties);
      const nextInspection: SourceInspection = {
        ...current,
        properties: {
          state: "failed",
          ...(previousValue === undefined ? {} : { value: previousValue }),
          issue,
        },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);
    },
    [accountId],
  );

  const reconcileSourcePreview = useCallback(
    (sourceId: string, result: Blob): void => {
      const key = inspectionKey(accountId, sourceId);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const nextInspection: SourceInspection = {
        ...current,
        preview: { state: "confirmed", value: result },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);
    },
    [accountId],
  );

  const reconcileSourceProperties = useCallback(
    (
      sourceId: string,
      result: SourceMediaPropertiesTransportResponse,
    ): void => {
      if (result.source_id !== sourceId) {
        throw new TypeError(
          "Source properties do not match the requested source.",
        );
      }
      if (result.media_type !== result.metadata.kind) {
        throw new TypeError(
          "Source properties media_type does not match metadata.kind.",
        );
      }

      const key = inspectionKey(accountId, sourceId);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const nextInspection: SourceInspection = {
        ...current,
        properties: { state: "confirmed", value: result },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);
    },
    [accountId],
  );

  const previewSource = useCallback(
    async (sourceId: string): Promise<void> => {
      const key = inspectionKey(accountId, sourceId);
      const requestKey = `${key}\u0000preview`;
      if (inspectionRequestsRef.current.has(requestKey)) {
        return;
      }

      inspectionRequestsRef.current.add(requestKey);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const previousValue = currentInspectionValue(current.preview);
      const nextInspection: SourceInspection = {
        ...current,
        preview: {
          state: "loading",
          ...(previousValue === undefined ? {} : { value: previousValue }),
        },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);

      try {
        const result = await mediaAssetInterface.sourcePreview(sourceId);
        if (activeAccountIdRef.current === accountId) {
          reconcileSourcePreview(sourceId, result);
        }
      } catch (error: unknown) {
        if (activeAccountIdRef.current === accountId) {
          handleSourcePreviewError(sourceId, issueFrom(error));
        }
      } finally {
        inspectionRequestsRef.current.delete(requestKey);
      }
    },
    [
      accountId,
      handleSourcePreviewError,
      mediaAssetInterface,
      reconcileSourcePreview,
    ],
  );

  const requestSourceProperties = useCallback(
    async (sourceId: string): Promise<void> => {
      const key = inspectionKey(accountId, sourceId);
      const requestKey = `${key}\u0000properties`;
      if (inspectionRequestsRef.current.has(requestKey)) {
        return;
      }

      inspectionRequestsRef.current.add(requestKey);
      const current = inspectionRef.current.get(key) ?? EMPTY_INSPECTION;
      const previousValue = currentInspectionValue(current.properties);
      const nextInspection: SourceInspection = {
        ...current,
        properties: {
          state: "loading",
          ...(previousValue === undefined ? {} : { value: previousValue }),
        },
      };
      const next = new Map(inspectionRef.current);
      next.set(key, nextInspection);
      inspectionRef.current = next;
      setInspectionBySource(next);

      try {
        const result = await mediaAssetInterface.sourceProperties(sourceId);
        if (activeAccountIdRef.current === accountId) {
          reconcileSourceProperties(sourceId, result);
        }
      } catch (error: unknown) {
        if (activeAccountIdRef.current === accountId) {
          handleSourcePropertiesError(sourceId, issueFrom(error));
        }
      } finally {
        inspectionRequestsRef.current.delete(requestKey);
      }
    },
    [
      accountId,
      handleSourcePropertiesError,
      mediaAssetInterface,
      reconcileSourceProperties,
    ],
  );

  const retrySourceInspection = useCallback(
    async (
      sourceId: string,
      failedOperation: "preview" | "properties",
    ): Promise<void> => {
      if (failedOperation === "preview") {
        await previewSource(sourceId);
        return;
      }

      await requestSourceProperties(sourceId);
    },
    [previewSource, requestSourceProperties],
  );

  const inspectSourceDetails = useCallback(
    async (sourceId: string): Promise<void> => {
      if (expandedSourceId === sourceId) {
        setExpandedSourceId(null);
        return;
      }

      setExpandedSourceId(sourceId);
      await Promise.all([
        previewSource(sourceId),
        requestSourceProperties(sourceId),
      ]);
    },
    [expandedSourceId, previewSource, requestSourceProperties],
  );

  const handleSourceInspectionRetry = useCallback(
    async (
      sourceId: string,
      failedOperation: "preview" | "properties",
    ): Promise<void> =>
      retrySourceInspection(sourceId, failedOperation),
    [retrySourceInspection],
  );

  const handleRepresentationError = useCallback(
    (
      sourceId: string,
      representationType: SourceRepresentationType,
      issue: BrowserRuntimeIssue,
    ): void => {
      const key = representationKey(accountId, sourceId, representationType);
      setRepresentations((previous) => {
        const next = new Map(previous);
        next.set(key, { state: "failed", issue });
        return next;
      });
    },
    [accountId],
  );

  const associateRepresentation = useCallback(
    (
      sourceId: string,
      representationType: SourceRepresentationType,
      result: Blob,
    ): void => {
      const key = representationKey(accountId, sourceId, representationType);
      setRepresentations((previous) => {
        const next = new Map(previous);
        next.set(key, { state: "confirmed", value: result });
        return next;
      });
    },
    [accountId],
  );

  const loadRepresentation = useCallback(
    async (
      sourceId: string,
      representationType: SourceRepresentationType,
    ): Promise<void> => {
      const key = representationKey(accountId, sourceId, representationType);
      if (representationRequestsRef.current.has(key)) {
        return;
      }

      representationRequestsRef.current.add(key);
      setRepresentations((previous) => {
        const next = new Map(previous);
        next.set(key, { state: "loading" });
        return next;
      });

      try {
        const result = await mediaAssetInterface.readRepresentation(
          sourceId,
          representationType,
        );
        if (activeAccountIdRef.current === accountId) {
          associateRepresentation(sourceId, representationType, result);
        }
      } catch (error: unknown) {
        if (activeAccountIdRef.current === accountId) {
          handleRepresentationError(
            sourceId,
            representationType,
            issueFrom(error),
          );
        }
      } finally {
        representationRequestsRef.current.delete(key);
      }
    },
    [
      accountId,
      associateRepresentation,
      handleRepresentationError,
      mediaAssetInterface,
    ],
  );

  const retryRepresentation = useCallback(
    async (
      sourceId: string,
      representationType: SourceRepresentationType,
    ): Promise<void> => {
      const key = representationKey(accountId, sourceId, representationType);
      setRepresentations((previous) => {
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
      await loadRepresentation(sourceId, representationType);
    },
    [accountId, loadRepresentation],
  );

  useEffect(() => {
    if (
      !isOpen ||
      collectionProjection.accountId !== accountId ||
      collectionProjection.state !== "confirmed"
    ) {
      return;
    }

    for (const source of collectionProjection.sources) {
      const representationType: SourceRepresentationType =
        source.kind === SourceMediaKind.Audio ? "waveform" : "thumbnail";
      const key = representationKey(
        accountId,
        source.sourceId,
        representationType,
      );

      if (!representations.has(key)) {
        void loadRepresentation(source.sourceId, representationType);
      }
    }
  }, [
    accountId,
    collectionProjection,
    isOpen,
    loadRepresentation,
    representations,
  ]);

  const reconcileUploadResult = useCallback(
    (
      uploadId: string,
      file: File,
      result:
        | SourceMediaUploadTransportResponse
        | BrowserRuntimeIssue,
    ): boolean => {
      if ("source_id" in result) {
        if (result.state !== "ready") {
          updateUploadItem(uploadId, () => ({
            file,
            filename: file.name,
            status: "failed",
            issue: {
              code: "source_upload_not_ready",
              message: "The source upload response did not confirm readiness.",
            },
          }));
          return false;
        }
        if (result.kind !== result.metadata.kind) {
          updateUploadItem(uploadId, () => ({
            file,
            filename: file.name,
            status: "failed",
            issue: {
              code: "source_upload_invalid_response",
              message: "Uploaded source kind does not match its metadata.",
            },
          }));
          return false;
        }

        updateUploadItem(uploadId, () => ({
          filename: result.filename,
          status: "ready",
          source_id: result.source_id,
        }));
        return true;
      }

      updateUploadItem(uploadId, (current) => {
        if (current === undefined) return undefined;
        return {
          file,
          filename: current.filename,
          status: "failed",
          issue: result,
        };
      });
      return false;
    },
    [updateUploadItem],
  );

  const submitUpload = useCallback(
    async (
      file: File,
      requestedUploadId?: string,
    ): Promise<void> => {
      if (pendingUploadFilesRef.current.has(file)) {
        return;
      }

      const previousFailure =
        uploadProjectionRef.current.accountId === accountId
          ? [...uploadProjectionRef.current.items.entries()].find(
              ([, item]) =>
                item.file === file && item.status === "failed",
            )?.[0]
          : undefined;
      const uploadId =
        requestedUploadId ?? previousFailure ?? globalThis.crypto.randomUUID();
      pendingUploadFilesRef.current.set(file, uploadId);
      updateUploadItem(uploadId, () => ({
        file,
        filename: file.name,
        status: "uploading",
      }));

      try {
        const result = await mediaAssetInterface.upload(file, {
          onProgress: (progressPercent) => {
            if (
              activeAccountIdRef.current !== accountId ||
              pendingUploadFilesRef.current.get(file) !== uploadId
            ) {
              return;
            }
            updateUploadItem(uploadId, (current) =>
              current === undefined
                ? undefined
                : { ...current, status: "uploading", progressPercent },
            );
          },
          onProcessing: () => {
            if (
              activeAccountIdRef.current !== accountId ||
              pendingUploadFilesRef.current.get(file) !== uploadId
            ) {
              return;
            }
            updateUploadItem(uploadId, (current) => {
              if (current === undefined) return undefined;
              const item = { ...current };
              delete item.progressPercent;
              return { ...item, status: "processing" };
            });
          },
        });
        if (pendingUploadFilesRef.current.get(file) === uploadId) {
          pendingUploadFilesRef.current.delete(file);
        }
        if (activeAccountIdRef.current !== accountId) {
          return;
        }

        if (reconcileUploadResult(uploadId, file, result)) {
          await retrySourceCollection();
        }
      } catch (error: unknown) {
        if (activeAccountIdRef.current === accountId) {
          reconcileUploadResult(uploadId, file, issueFrom(error));
        }
      } finally {
        if (pendingUploadFilesRef.current.get(file) === uploadId) {
          pendingUploadFilesRef.current.delete(file);
        }
      }
    },
    [
      accountId,
      mediaAssetInterface,
      reconcileUploadResult,
      retrySourceCollection,
      updateUploadItem,
    ],
  );

  const uploadFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      await Promise.all(files.map((file) => submitUpload(file)));
    },
    [submitUpload],
  );

  const retryUpload = useCallback(
    async (uploadId: string): Promise<void> => {
      const item =
        uploadProjectionRef.current.accountId === accountId
          ? uploadProjectionRef.current.items.get(uploadId)
          : undefined;
      if (
        item === undefined ||
        item.status !== "failed" ||
        item.file === undefined
      ) {
        return;
      }

      await submitUpload(item.file, uploadId);
    },
    [accountId, submitUpload],
  );

  const removeFailedUpload = useCallback(
    (uploadId: string): void => {
      const item =
        uploadProjectionRef.current.accountId === accountId
          ? uploadProjectionRef.current.items.get(uploadId)
          : undefined;
      if (item?.status === "failed") {
        updateUploadItem(uploadId, () => undefined);
      }
    },
    [accountId, updateUploadItem],
  );

  const openDeleteConfirmation = useCallback((sourceId: string): void => {
    setDeleteConfirmationSourceId(sourceId);
    setDeletionIssues((previous) => {
      if (!previous.has(sourceId)) {
        return previous;
      }
      const next = new Map(previous);
      next.delete(sourceId);
      return next;
    });
  }, []);

  const handlePanelToggle = useCallback(
    (requestedProjectId: string, requestedVisibility: boolean): void => {
      if (requestedProjectId !== projectId) {
        return;
      }

      onPanelToggle(requestedProjectId, requestedVisibility);
      if (!requestedVisibility) {
        setExpandedSourceId(null);
      }
    },
    [onPanelToggle, projectId],
  );

  const reconcileSourceDeletion = useCallback(
    async (
      sourceId: string,
      result: SourceMediaDeletionTransportResponse,
    ): Promise<void> => {
      if (result.source_id !== sourceId) {
        throw new TypeError(
          "Source deletion response does not match the requested source.",
        );
      }

      await retrySourceCollection();
    },
    [retrySourceCollection],
  );

  const handleSourceDeletionError = useCallback(
    async (
      sourceId: string,
      issue: BrowserRuntimeIssue,
    ): Promise<void> => {
      setDeletionIssues((previous) => {
        const next = new Map(previous);
        next.set(sourceId, issue);
        return next;
      });

      if (issue.httpStatus !== 409) {
        await retrySourceCollection();
      }
    },
    [retrySourceCollection],
  );

  const confirmSourceDeletion = useCallback(
    async (sourceId: string): Promise<void> => {
      if (deletionRequestsRef.current.has(sourceId)) {
        return;
      }

      deletionRequestsRef.current.add(sourceId);
      setDeletingSources((previous) => new Set(previous).add(sourceId));
      setDeletionIssues((previous) => {
        const next = new Map(previous);
        next.delete(sourceId);
        return next;
      });

      try {
        const result = await mediaAssetInterface.deleteSource(sourceId);
        await reconcileSourceDeletion(sourceId, result);
        setDeleteConfirmationSourceId(null);
      } catch (error: unknown) {
        await handleSourceDeletionError(sourceId, issueFrom(error));
      } finally {
        deletionRequestsRef.current.delete(sourceId);
        setDeletingSources((previous) => {
          const next = new Set(previous);
          next.delete(sourceId);
          return next;
        });
      }
    },
    [
      handleSourceDeletionError,
      mediaAssetInterface,
      reconcileSourceDeletion,
    ],
  );

  const renderDeleteConfirmation = useCallback(
    (sourceId: string): React.ReactNode => {
      if (deleteConfirmationSourceId !== sourceId) {
        return null;
      }

      const pending = deletingSources.has(sourceId);
      const issue = deletionIssues.get(sourceId);

      return (
        <section
          className="context-dialog"
          role="alertdialog"
          aria-modal="true"
          aria-label={`Delete ${sourceId}?`}
        >
          <p>
            Delete this source? It will remain in the library unless the server
            confirms its removal.
          </p>
          {issue !== undefined ? (
            <p className="action-error" role="alert">
              {issue.httpStatus === 409
                ? "This source is still used by a project or production and cannot be deleted."
                : issue.message}
            </p>
          ) : null}
          <IconButton icon={Trash2}
            type="button"
            disabled={pending}
            onClick={() => void confirmSourceDeletion(sourceId)}
          >
            {pending ? "Deleting…" : "Confirm delete"}
          </IconButton>
          <IconButton icon={X}
            type="button"
            disabled={pending}
            onClick={() => setDeleteConfirmationSourceId(null)}
          >
            Cancel
          </IconButton>
        </section>
      );
    },
    [
      confirmSourceDeletion,
      deleteConfirmationSourceId,
      deletingSources,
      deletionIssues,
    ],
  );

  const handleAddAtPlayhead = useCallback(
    (sourceId: string, durationFrames?: number): void => {
      const source =
        collectionProjection.accountId === accountId &&
        collectionProjection.state === "confirmed"
          ? collectionProjection.sources.find(
              (candidate) => candidate.sourceId === sourceId,
            )
          : undefined;

      if (source === undefined) {
        setInsertionFeedback(
          "Refresh the source library before adding this source.",
        );
        return;
      }

      const composition =
        editorCompositionState.getProjectProjection(projectId);
      const cursor = editorUiState.getCursor(projectId);
      if (
        composition === null ||
        composition.projectId !== projectId ||
        cursor === null ||
        cursor.projectId !== projectId
      ) {
        setInsertionFeedback("Open the confirmed project before adding media.");
        return;
      }

      const requiredTrackKind =
        source.kind === SourceMediaKind.Audio ? "audio" : "visual";
      const selectedTrackId = editorUiState.getView(projectId)?.selectedTrackId;
      const selectedTrack = composition.workingComposition.tracks.find(
        (candidate) =>
          candidate.trackId === selectedTrackId &&
          candidate.kind === requiredTrackKind &&
          !candidate.locked,
      );
      const track = selectedTrack ?? composition.workingComposition.tracks.find(
        (candidate) =>
          candidate.kind === requiredTrackKind && !candidate.locked,
      );
      if (track === undefined) {
        setInsertionFeedback(
          `Add an unlocked ${requiredTrackKind} track before adding this source.`,
        );
        return;
      }

      const result = compositionAuthoringController.insertReadySource({
        projectId,
        sourceId,
        sourceCollection: collectionProjection,
        trackId: track.trackId,
        startFrame: cursor.playheadFrame,
        ...(durationFrames === undefined ? {} : { durationFrames }),
      });
      setInsertionFeedback(
        result.accepted || result.issue?.code === "timeline_conflict_pending"
          ? null
          : result.issue?.message ?? "The source could not be added to the timeline.",
      );
    },
    [
      accountId,
      collectionProjection,
      compositionAuthoringController,
      editorCompositionState,
      editorUiState,
      projectId,
    ],
  );

  const renderConfirmedSourceCollection = (): React.ReactNode => {
    const sources = collectionProjection.sources;
    const confirmed =
      collectionProjection.state === "confirmed" &&
      collectionProjection.accountId === accountId;

    return (
      <>
        {collectionProjection.state === "loading" ? (
          <p className="action-pending" role="status">
            Loading sources…
          </p>
        ) : null}
        {collectionProjection.state === "refreshing" ? (
          <p className="action-pending" role="status">
            Refreshing sources. Previously confirmed items are last-known.
          </p>
        ) : null}
        {collectionProjection.state === "last_known" ? (
          <p className="last-known-status" role="status">
            Source refresh failed. Showing the last-known collection.
          </p>
        ) : null}
        {collectionProjection.state === "unavailable" ||
        collectionProjection.state === "unresolved" ? (
          <p className="last-known-status" role="status">
            The source collection is not currently available.
          </p>
        ) : null}
        {collectionProjection.issue !== undefined ? (
          <p className="action-error" role="alert">
            {collectionProjection.issue.message}
          </p>
        ) : null}
        {collectionProjection.state === "last_known" ||
        collectionProjection.state === "unavailable" ||
        collectionProjection.state === "unresolved" ? (
          <IconButton icon={RefreshCw}
            type="button"
            onClick={() => void retrySourceCollection()}
          >
            Retry source collection
          </IconButton>
        ) : null}
        {confirmed && sources.length === 0 ? (
          <p>No ready sources yet. Upload media to begin editing.</p>
        ) : null}
        {insertionFeedback !== null ? (
          <p className="action-error" role="status">{insertionFeedback}</p>
        ) : null}
        <ul aria-label="Source media">
          {sources.map((source) => {
            const isExpanded = expandedSourceId === source.sourceId;
            const inspection =
              inspectionBySource.get(
                inspectionKey(accountId, source.sourceId),
              ) ?? EMPTY_INSPECTION;
            const representationType: SourceRepresentationType =
              source.kind === SourceMediaKind.Audio ? "waveform" : "thumbnail";
            const representation = representations.get(
              representationKey(
                accountId,
                source.sourceId,
                representationType,
              ),
            );
            const canShowRepresentation =
              representation?.state === "confirmed" &&
              representation.value !== undefined &&
              representation.value.type.startsWith("image/");
            const addTrackKind =
              source.kind === SourceMediaKind.Audio ? "audio" : "visual";
            const projectFrameRate = editorCompositionState
              .getProjectProjection(projectId)
              ?.workingComposition.frameRate;
            const hasCompatibleTrack =
              editorCompositionState
                .getProjectProjection(projectId)
                ?.workingComposition.tracks.some(
                  (track) => track.kind === addTrackKind && !track.locked,
                ) ?? false;
            const imageDurationText =
              imageDurationInputBySourceId.get(source.sourceId) ?? "";
            const parsedImageDuration = Number(imageDurationText);
            const imageDurationFrames =
              Number.isSafeInteger(parsedImageDuration) &&
              parsedImageDuration > 0
                ? parsedImageDuration
                : undefined;
            const insertionBlockedReason =
              !confirmed
                ? "Refresh the source collection before adding media."
                : !hasCompatibleTrack
                  ? `Add an unlocked ${addTrackKind} track before adding this source.`
                  : source.kind === SourceMediaKind.Image &&
                      imageDurationFrames === undefined
                    ? "Enter a positive whole-frame image duration before insertion."
                    : "";
            const previewValue = inspection.preview.value;
            const propertiesValue = inspection.properties.value;

            return (
              <li
                key={source.sourceId}
                data-source-id={source.sourceId}
                className="source-media-item"
              >
                <article
                  data-source-drag-handle
                  {...(imageDurationFrames === undefined
                    ? {}
                    : { "data-image-duration-frames": String(imageDurationFrames) })}
                  onDragStart={(event) => event.preventDefault()}
                >
                  {canShowRepresentation && representation.value !== undefined ? (
                    <SourceBlobImage
                      blob={representation.value}
                      alt={`${source.kind} representation for ${source.filename}`}
                    />
                  ) : (
                    <div
                      className="source-thumbnail-placeholder"
                      role="img"
                      aria-label={`No ${representationType} representation available`}
                    >
                      <File aria-hidden="true" size={24} />
                    </div>
                  )}

                  <div className="source-card-toolbar" role="group" aria-label={`Actions for ${source.filename}`}>
                    <IconButton icon={Info}
                      type="button"
                      onClick={() => void inspectSourceDetails(source.sourceId)}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? "Collapse details" : "Details"}
                    </IconButton>
                    <IconButton icon={Eye}
                      type="button"
                      onClick={() => setPreviewDialogSourceId(source.sourceId)}
                    >
                      Preview
                    </IconButton>
                    <IconButton icon={Trash2}
                      type="button"
                      onClick={() => openDeleteConfirmation(source.sourceId)}
                      disabled={deletingSources.has(source.sourceId)}
                    >
                      Delete
                    </IconButton>
                    <IconButton icon={Plus}
                      type="button"
                      data-source-drag-handle
                      {...(imageDurationFrames === undefined
                        ? {}
                        : {
                            "data-image-duration-frames": String(
                              imageDurationFrames,
                            ),
                          })}
                      disabled={!confirmed || !hasCompatibleTrack}
                      title={
                        insertionBlockedReason.length > 0
                          ? insertionBlockedReason
                          : "Click to add at the playhead, or drag onto a timeline track."
                      }
                      onClick={() => {
                        if (source.kind === SourceMediaKind.Image && imageDurationFrames === undefined) {
                          setExpandedSourceId(source.sourceId);
                          setInsertionFeedback("Enter an image duration in the source details.");
                          return;
                        }
                        handleAddAtPlayhead(source.sourceId, imageDurationFrames);
                      }}
                    >
                      Add at playhead
                    </IconButton>
                  </div>
                  <h3 title={source.filename}>{source.filename}</h3>

                  {representation?.state === "failed" ? (
                    <div>
                      <p className="last-known-status">
                        The source representation is unavailable.
                      </p>
                      <IconButton icon={RefreshCw}
                        type="button"
                        onClick={() =>
                          void retryRepresentation(
                            source.sourceId,
                            representationType,
                          )
                        }
                      >
                        Retry representation
                      </IconButton>
                    </div>
                  ) : null}

                  {renderDeleteConfirmation(source.sourceId)}

                  {isExpanded ? (
                    <section
                      className="source-inspection"
                      aria-label={`Details for ${source.filename}`}
                    >
                      {collectionProjection.state !== "confirmed" ? (
                        <p className="last-known-status">Refresh the source collection before inserting this source.</p>
                      ) : null}
                      {inspection.preview.state === "loading" ? (
                        <p className="action-pending" role="status">
                          Loading source preview…
                        </p>
                      ) : null}
                      {inspection.preview.state === "failed" ? (
                        <div>
                          <p className="action-error" role="alert">
                            {inspection.preview.issue?.message}
                          </p>
                          {previewValue !== undefined ? (
                            <p className="last-known-status">
                              Showing a last-known preview.
                            </p>
                          ) : null}
                          <IconButton icon={RefreshCw}
                            type="button"
                            onClick={() =>
                              void handleSourceInspectionRetry(
                                source.sourceId,
                                "preview",
                              )
                            }
                          >
                            Retry preview
                          </IconButton>
                        </div>
                      ) : null}
                      {previewValue !== undefined ? (
                        <SourcePreviewMedia
                          blob={previewValue}
                          kind={source.kind}
                          filename={source.filename}
                        />
                      ):("")}

                      {inspection.properties.state === "loading" ? (
                        <p className="action-pending" role="status">
                          Loading source properties…
                        </p>
                      ) : null}
                      {inspection.properties.state === "failed" ? (
                        <div>
                          <p className="action-error" role="alert">
                            {inspection.properties.issue?.message}
                          </p>
                          {propertiesValue !== undefined ? (
                            <p className="last-known-status">
                              Displayed properties are last-known.
                            </p>
                          ) : null}
                          <IconButton icon={RefreshCw}
                            type="button"
                            onClick={() =>
                              void handleSourceInspectionRetry(
                                source.sourceId,
                                "properties",
                              )
                            }
                          >
                            Retry properties
                          </IconButton>
                        </div>
                      ) : null}
                      <dl>
                          <dt>Media type</dt>
                          <dd>{kindLabel(propertiesValue?.media_type ?? source.kind)}</dd>
                          {metadataDescription(propertiesValue !== undefined ? {
                            sourceId: propertiesValue.source_id,
                            filename: source.filename,
                            kind: propertiesValue.media_type,
                            metadata: propertiesValue.metadata,
                          } : source).map((description) => (
                            <React.Fragment key={description}>
                              <dt>{description.split(":")[0]}</dt>
                              <dd>
                                {description.includes(":")
                                  ? description.slice(
                                      description.indexOf(":") + 1,
                                    ).trim()
                                  : description}
                              </dd>
                            </React.Fragment>
                          ))}
                      </dl>
                    </section>
                  ) : null}
                </article>
              </li>
            );
          })}
        </ul>
      </>
    );
  };

  const uploadInputChanged = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    void uploadFiles(files);
  };

  const uploadAreaDropped = (
    event: React.DragEvent<HTMLLabelElement>,
  ): void => {
    event.preventDefault();
    void uploadFiles(Array.from(event.dataTransfer.files));
  };

  const failedUploads = [...uploadItems.entries()].filter(
    ([, item]) => item.status === "failed",
  );
  const pendingUploads = [...uploadItems.entries()].filter(
    ([, item]) =>
      item.status === "uploading" || item.status === "processing",
  );

  if (!isOpen) {
    return (
      <aside
        className="editor-media-panel"
        aria-label="Project panel"
      >
        <IconButton icon={PanelLeft}
          type="button"
          className="panel-toggle project-panel-toggle"
          aria-expanded={false}
          onClick={() => handlePanelToggle(projectId, true)}
        >
          Open project panel
        </IconButton>
      </aside>
    );
  }

  return (
    <aside className="editor-media-panel" aria-label="Project panel">
      <header>
        <h2>Project</h2>
        <IconButton icon={PanelLeft}
          type="button"
          className="panel-toggle project-panel-toggle"
          aria-expanded={true}
          onClick={() => handlePanelToggle(projectId, false)}
        >
          Collapse project panel
        </IconButton>
      </header>

      {projectSettings}

      <section aria-label="Source collection">
        <header>
          <h4>Your media library</h4>
          <IconButton icon={RefreshCw}
            type="button"
            className="source-refresh-button"
            onClick={() => void requestSourceCollection()}
          >
            Refresh sources
          </IconButton>
        </header>
        <label
          htmlFor={`source-upload-${projectId}`}
          className="source-upload-drop-area"
          onDragOver={(event) => event.preventDefault()}
          onDrop={uploadAreaDropped}
        >
          <span className="source-upload-choose">Choose files</span>
          <span>or drop video, image, or audio here</span>
          <input
            id={`source-upload-${projectId}`}
            className="source-upload-input"
            type="file"
            multiple
            accept="video/*,image/*,audio/*"
            onChange={uploadInputChanged}
          />
        </label>
        {pendingUploads.map(([uploadId, item]) => (
          <div className="action-pending" role="status" key={uploadId}>
            {item.filename}: {item.status}
            {item.progressPercent === undefined ? null : (
              <progress
                aria-label={`${item.filename} upload progress`}
                max={100}
                value={item.progressPercent}
              />
            )}
            {item.progressPercent === undefined
              ? null
              : ` ${item.progressPercent}%`}
          </div>
        ))}
        {failedUploads.map(([uploadId, item]) => (
          <div className="action-error" role="group" key={uploadId}>
            <p role="alert">
              {item.filename}: {item.issue?.message}
            </p>
            <IconButton icon={RefreshCw} type="button" onClick={() => void retryUpload(uploadId)}>
              Retry upload
            </IconButton>
            <IconButton icon={FileX}
              type="button"
              onClick={() => removeFailedUpload(uploadId)}
            >
              Remove failed upload
            </IconButton>
          </div>
        ))}
        <div className="source-media-scroll">{renderConfirmedSourceCollection()}</div>
      </section>
      {previewDialogSourceId !== null ? (() => {
        const source = collectionProjection.sources.find((item) => item.sourceId === previewDialogSourceId);
        return source === undefined ? null : (
          <SourcePreviewDialog
            key={source.sourceId}
            source={source}
            mediaAssetInterface={mediaAssetInterface}
            onClose={() => setPreviewDialogSourceId(null)}
          />
        );
      })() : null}
    </aside>
  );
}

// Panel visibility is delegated to the existing editor callback; collection and composition projections remain unchanged.
// Uploads and retries use original File identity while pending or failed; ready rows retain only the confirmed source ID.
// MediaAssetInterface encodes the route-declared multipart file part.
// The existing account-scoped source query supplies confirmed and last-known collection projections and explicit refetch.
// Source preview and property reads remain item-scoped and separate from composition preview.
// Deletion requires confirmation and retains the item until the existing query confirms its absence.
// Upload responses and normalized issues are reconciled against the originating upload entry.
// Representations are associated only with the requested source and representation type.
// Add-at-playhead and timeline drag use the confirmed source projection and shared authoring controller.
