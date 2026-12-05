import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import type {
  AudioClipMixProperties,
  AudioEnvelopePoint,
  CanvasRelativeVisualGeometry,
  CanvasRgbColor,
  CaptionVisualProperties,
  ProjectCompositionConsistencyAggregate,
  ProjectFrameAlignedInterval,
  ProjectFrameRate,
  TimelineClipEntity,
  TimelineTrackEntity,
  TimelineTransitionEntity,
  VisualEffectParameters,
  VisualEffectStackEntryEntity,
  VisualTransitionKind,
} from "../domain/composition";
import { VisualEffectKind } from "../domain/composition";
import type { OwnedSourceMediaEntity } from "../domain/media";
import type {
  ImmutableProjectRevisionEntity,
  PersonalProjectEntity,
} from "../domain/projects";
import type { ProjectRevisionIdentityTransportResponse } from "../contracts/transport/projects";
import {
  ImmutableSourceMediaStorageDataAccessManager,
  OwnedSourceUnavailableError,
} from "./immutable-source-media-storage-data-access-manager";
import { SqliteConnectivityProvider } from "../persistence/sqlite-connectivity-provider";
import { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";
import type { PrivateDurableProductionArtifactFileBlobStore } from "../storage/productionArtifactFileBlobStore";

interface ProjectRevisionRow {
  project_id: string;
  owner_account_id: string;
  name: string;
  current_revision_id: string;
  modified_at_utc: string;
  revision_id: string;
  revision_number: number;
  created_at_utc: string;
  composition_json: string;
}

interface RevisionSourceRow {
  source_id: string;
}

interface RevisionNumberRow {
  revision_number: number;
}

interface ProjectIdentityRow {
  project_id: string;
}

interface OwnedProjectRow {
  project_id: string;
  owner_account_id: string;
  name: string;
  current_revision_id: string;
  modified_at_utc: string;
}

interface ProjectRevisionPair {
  project: PersonalProjectEntity;
  revision: ImmutableProjectRevisionEntity;
}

class InvalidProjectSourceAssociationError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isArrayOf<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
): value is T[] {
  return Array.isArray(value) && value.every(isItem);
}

function isProjectFrameRate(value: unknown): value is ProjectFrameRate {
  return value === 24 || value === 25 || value === 30;
}

function isCanvasRgbColor(value: unknown): value is CanvasRgbColor {
  return (
    isRecord(value) &&
    isFiniteNumber(value.red) &&
    isFiniteNumber(value.green) &&
    isFiniteNumber(value.blue)
  );
}

function isProjectFrameAlignedInterval(
  value: unknown,
): value is ProjectFrameAlignedInterval {
  return (
    isRecord(value) &&
    isFiniteNumber(value.startFrame) &&
    isFiniteNumber(value.durationFrames)
  );
}

function isCanvasRelativeVisualGeometry(
  value: unknown,
): value is CanvasRelativeVisualGeometry {
  if (
    !isRecord(value) ||
    !isFiniteNumber(value.xPercent) ||
    !isFiniteNumber(value.yPercent) ||
    !isFiniteNumber(value.widthPercent) ||
    !isFiniteNumber(value.heightPercent) ||
    !isFiniteNumber(value.rotationDegrees) ||
    !isBoolean(value.flipHorizontal) ||
    !isBoolean(value.flipVertical) ||
    !isFiniteNumber(value.opacityPercent) ||
    (value.fit !== "contain" && value.fit !== "cover") ||
    !isRecord(value.crop) ||
    !isFiniteNumber(value.crop.x) ||
    !isFiniteNumber(value.crop.y) ||
    !isFiniteNumber(value.crop.width) ||
    !isFiniteNumber(value.crop.height) ||
    !isFiniteNumber(value.fadeInFrames) ||
    !isFiniteNumber(value.fadeOutFrames)
  ) {
    return false;
  }

  return true;
}

function isAudioEnvelopePoint(value: unknown): value is AudioEnvelopePoint {
  return (
    isRecord(value) &&
    isString(value.pointId) &&
    isFiniteNumber(value.timeSeconds) &&
    isFiniteNumber(value.gainPercent)
  );
}

function isAudioClipMixProperties(
  value: unknown,
): value is AudioClipMixProperties {
  return (
    isRecord(value) &&
    isFiniteNumber(value.gainPercent) &&
    isBoolean(value.muted) &&
    isFiniteNumber(value.fadeInSeconds) &&
    isFiniteNumber(value.fadeOutSeconds) &&
    (value.fadeInStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeInStartGainPercent) &&
        value.fadeInStartGainPercent >= 0 &&
        value.fadeInStartGainPercent <= 100)) &&
    (value.fadeInEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeInEndGainPercent) &&
        value.fadeInEndGainPercent >= 0 &&
        value.fadeInEndGainPercent <= 100)) &&
    (value.fadeOutStartGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutStartGainPercent) &&
        value.fadeOutStartGainPercent >= 0 &&
        value.fadeOutStartGainPercent <= 100)) &&
    (value.fadeOutEndGainPercent === undefined ||
      (isFiniteNumber(value.fadeOutEndGainPercent) &&
        value.fadeOutEndGainPercent >= 0 &&
        value.fadeOutEndGainPercent <= 100)) &&
    isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
  );
}

function isCaptionVisualProperties(
  value: unknown,
): value is CaptionVisualProperties {
  return (
    isRecord(value) &&
    isString(value.text) &&
    isString(value.fontFamilyId) &&
    isBoolean(value.bold) &&
    isBoolean(value.italic) &&
    isFiniteNumber(value.fontSizePixels) &&
    isFiniteNumber(value.xPercent) &&
    isFiniteNumber(value.yPercent) &&
    isCanvasRgbColor(value.textColor) &&
    isCanvasRgbColor(value.backgroundColor) &&
    isFiniteNumber(value.backgroundOpacityPercent) &&
    isFiniteNumber(value.opacityPercent) &&
    isFiniteNumber(value.fadeInFrames) &&
    isFiniteNumber(value.fadeOutFrames)
  );
}

function isVisualEffectParameters(
  value: unknown,
): value is VisualEffectParameters {
  if (!isRecord(value)) {
    return false;
  }

  switch (value.kind) {
    case VisualEffectKind.Brightness:
    case VisualEffectKind.Contrast:
    case VisualEffectKind.Saturation:
    case VisualEffectKind.Grayscale:
    case VisualEffectKind.Sepia:
      return isFiniteNumber(value.amountPercent);
    case VisualEffectKind.HueShift:
      return isFiniteNumber(value.degrees);
    case VisualEffectKind.Exposure:
      return isFiniteNumber(value.stops);
    case VisualEffectKind.Gamma:
      return isFiniteNumber(value.gamma);
    case VisualEffectKind.GaussianBlur:
      return isFiniteNumber(value.radiusPixels);
    case VisualEffectKind.Sharpen:
    case VisualEffectKind.Vignette:
      return isFiniteNumber(value.strengthPercent);
    case VisualEffectKind.Pixelate:
      return isFiniteNumber(value.blockSizePixels);
    case VisualEffectKind.ChromaKey:
      return (
        isCanvasRgbColor(value.keyColor) &&
        isFiniteNumber(value.tolerancePercent)
      );
    default:
      return false;
  }
}

function isVisualEffectStackEntry(
  value: unknown,
): value is VisualEffectStackEntryEntity {
  return (
    isRecord(value) &&
    isString(value.effectEntryId) &&
    isVisualEffectParameters(value.parameters)
  );
}

function isTrack(value: unknown): value is TimelineTrackEntity {
  if (
    !isRecord(value) ||
    !isString(value.trackId) ||
    !isString(value.name) ||
    !isBoolean(value.locked) ||
    !isBoolean(value.muted)
  ) {
    return false;
  }

  if (value.kind === "visual") {
    return isBoolean(value.visible);
  }

  if (value.kind === "audio") {
    return (
      isFiniteNumber(value.gainPercent) &&
      isArrayOf(value.envelopePoints, isAudioEnvelopePoint)
    );
  }

  return false;
}

function isTimelineClip(value: unknown): value is TimelineClipEntity {
  if (
    !isRecord(value) ||
    !isString(value.clipId) ||
    !isString(value.trackId) ||
    !isProjectFrameAlignedInterval(value.interval) ||
    (value.groupId !== undefined && !isString(value.groupId))
  ) {
    return false;
  }

  switch (value.kind) {
    case "video":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry) &&
        (value.embeddedAudio === undefined ||
          (isRecord(value.embeddedAudio) &&
            isBoolean(value.embeddedAudio.enabled) &&
            isAudioClipMixProperties(value.embeddedAudio.mix)))
      );
    case "image":
      return (
        isString(value.sourceId) &&
        isCanvasRelativeVisualGeometry(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    case "audio":
      return (
        isString(value.sourceId) &&
        isFiniteNumber(value.sourceStartSeconds) &&
        isFiniteNumber(value.playbackSpeed) &&
        isAudioClipMixProperties(value.mix)
      );
    case "caption":
      return (
        isCaptionVisualProperties(value.visual) &&
        isArrayOf(value.effects, isVisualEffectStackEntry)
      );
    default:
      return false;
  }
}

function isVisualTransitionKind(
  value: unknown,
): value is VisualTransitionKind {
  switch (value) {
    case "cross_dissolve":
    case "pixelate":
    case "fade_through_black":
    case "fade_through_white":
    case "wipe_left":
    case "wipe_right":
    case "slide_left":
    case "slide_right":
    case "dip_to_solid_color":
      return true;
    default:
      return false;
  }
}

function isTimelineTransition(
  value: unknown,
): value is TimelineTransitionEntity {
  return (
    isRecord(value) &&
    isString(value.transitionId) &&
    isString(value.outgoingClipId) &&
    isString(value.incomingClipId) &&
    isVisualTransitionKind(value.kind) &&
    isFiniteNumber(value.durationFrames) &&
    (value.dipColor === undefined || isCanvasRgbColor(value.dipColor))
  );
}

function isProjectComposition(
  value: unknown,
): value is ProjectCompositionConsistencyAggregate {
  return (
    isRecord(value) &&
    isRecord(value.canvas) &&
    value.canvas.width === 1280 &&
    value.canvas.height === 720 &&
    isCanvasRgbColor(value.canvas.backgroundColor) &&
    isProjectFrameRate(value.frameRate) &&
    isArrayOf(value.tracks, isTrack) &&
    isArrayOf(value.clips, isTimelineClip) &&
    isArrayOf(value.transitions, isTimelineTransition)
  );
}

function parseComposition(serialized: string): ProjectCompositionConsistencyAggregate {
  const parsed: unknown = JSON.parse(serialized);

  if (!isProjectComposition(parsed)) {
    throw new TypeError("Persisted project composition is invalid");
  }

  return parsed;
}

function cloneComposition(
  composition: ProjectCompositionConsistencyAggregate,
): ProjectCompositionConsistencyAggregate {
  const serialized = JSON.stringify(composition);

  if (serialized === undefined) {
    throw new TypeError("Project composition cannot be serialized");
  }

  return parseComposition(serialized);
}

function ensureInitialTrack(
  composition: ProjectCompositionConsistencyAggregate,
): ProjectCompositionConsistencyAggregate {
  if (composition.tracks.length > 0) {
    return composition;
  }

  return {
    ...composition,
    tracks: [{
      trackId: randomUUID(),
      kind: "visual",
      name: "Visual",
      locked: false,
      muted: false,
      visible: true,
    }],
  };
}

function sourceIdsFromComposition(
  composition: ProjectCompositionConsistencyAggregate,
): string[] {
  const sourceIds = new Set<string>();

  for (const clip of composition.clips) {
    if (clip.kind !== "caption") {
      sourceIds.add(clip.sourceId);
    }
  }

  return [...sourceIds];
}

function uniqueSourceIds(sourceIds: readonly string[]): string[] {
  return [...new Set(sourceIds)];
}

function assertCompositionSourcesAssociated(
  composition: ProjectCompositionConsistencyAggregate,
  sourceIds: readonly string[],
): void {
  const associations = new Set(sourceIds);

  for (const sourceId of sourceIdsFromComposition(composition)) {
    if (!associations.has(sourceId)) {
      throw new TypeError(
        "Project revision is missing a source association required by its composition",
      );
    }
  }
}

export type ProjectRevisionAppendError = Error & {
  readonly code:
    | "revision_conflict"
    | "invalid_source_association"
    | "project_unavailable"
    | "persistence_failure";
};

function projectRevisionAppendError(
  code: ProjectRevisionAppendError["code"],
): ProjectRevisionAppendError {
  return Object.assign(new Error(code), { code });
}

function revisionConflictError(): ProjectRevisionAppendError {
  return projectRevisionAppendError("revision_conflict");
}

function isProjectRevisionAppendError(
  error: unknown,
): error is ProjectRevisionAppendError {
  return (
    error instanceof Error &&
    isRecord(error) &&
    (error.code === "revision_conflict" ||
      error.code === "invalid_source_association" ||
      error.code === "project_unavailable" ||
      error.code === "persistence_failure")
  );
}

export class ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager {
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
    private readonly immutableSourceMediaStorageDataAccessManager: ImmutableSourceMediaStorageDataAccessManager,
    private readonly productionArtifactStore?: Pick<PrivateDurableProductionArtifactFileBlobStore, "removeArtifact">,
  ) {}

  async listOwnedProjectsWithCurrentRevision(
    ownerAccountId: string,
  ): Promise<Array<{ project: PersonalProjectEntity; revision: ImmutableProjectRevisionEntity }>> {
    const connection = this.sqliteConnectivityProvider.getConnection();
    const projectIds = connection
      .prepare<[string], ProjectIdentityRow>(`
        SELECT project_id
        FROM personal_projects
        WHERE owner_account_id = ?
        ORDER BY modified_at_utc DESC, project_id ASC
      `)
      .all(ownerAccountId);

    const projects: Array<{
      project: PersonalProjectEntity;
      revision: ImmutableProjectRevisionEntity;
    }> = [];

    for (const { project_id: projectId } of projectIds) {
      const row = this.findCurrentRevisionRow(
        connection,
        ownerAccountId,
        projectId,
      );
      if (row === undefined) {
        throw new Error("Current project revision is unavailable");
      }

      projects.push({
        project: {
          projectId: row.project_id,
          ownerAccountId: row.owner_account_id,
          name: row.name,
          currentRevisionId: row.current_revision_id,
          modifiedAtUtc: row.modified_at_utc,
        },
        revision: await this.materializeRevision(
          connection,
          ownerAccountId,
          row,
        ),
      });
    }

    return projects;
  }

  /**
   * Renames only the project owned by the supplied account and returns the
   * persisted project after the SQLite transaction commits.
   */
  async renameOwnedProject(
    ownerAccountId: string,
    projectId: string,
    name: string,
  ): Promise<PersonalProjectEntity | null> {
    return this.sqliteTransactionScope.run(async () => {
      const connection = this.sqliteConnectivityProvider.getConnection();
      const update = connection
        .prepare<[string, string, string]>(`
          UPDATE personal_projects
          SET name = ?
          WHERE owner_account_id = ?
            AND project_id = ?
        `)
        .run(name, ownerAccountId, projectId);

      if (update.changes !== 1) {
        return null;
      }

      const row = connection
        .prepare<[string, string], OwnedProjectRow>(`
          SELECT
            project_id,
            owner_account_id,
            name,
            current_revision_id,
            modified_at_utc
          FROM personal_projects
          WHERE owner_account_id = ?
            AND project_id = ?
        `)
        .get(ownerAccountId, projectId);

      if (row === undefined) {
        throw new Error("Renamed project is unavailable");
      }

      return {
        projectId: row.project_id,
        ownerAccountId: row.owner_account_id,
        name: row.name,
        currentRevisionId: row.current_revision_id,
        modifiedAtUtc: row.modified_at_utc,
      };
    });
  }

  /**
   * Removes the owner-scoped project from the library only after the delete
   * transaction commits. Immutable revisions remain available to durable
   * production and package records that reference them.
   */
  async deleteOwnedProject(
    ownerAccountId: string,
    projectId: string,
  ): Promise<boolean> {
    const deleted = await this.sqliteTransactionScope.run(async () => {
      const connection = this.sqliteConnectivityProvider.getConnection();
      if (this.findOwnedProjectIdentity(connection, ownerAccountId, projectId) === undefined) return false;
      const artifacts = connection.prepare<[string, string], { artifact_id: string }>(`
        SELECT artifact_id FROM production_jobs
        WHERE owner_account_id = ? AND project_id = ? AND artifact_id IS NOT NULL
      `).all(ownerAccountId, projectId);
      if (artifacts.length > 0 && this.productionArtifactStore === undefined) {
        throw new Error("Project deletion requires production artifact storage.");
      }
      const queueDeletion = connection.prepare<[string]>(
        "INSERT OR IGNORE INTO production_artifact_deletions (storage_object_id) VALUES (?)",
      );
      for (const artifact of artifacts) queueDeletion.run(artifact.artifact_id);
      connection.prepare<[string, string]>(
        "DELETE FROM production_jobs WHERE owner_account_id = ? AND project_id = ?",
      ).run(ownerAccountId, projectId);
      const deletion = connection
        .prepare<[string, string]>(`
          DELETE FROM personal_projects
          WHERE owner_account_id = ?
            AND project_id = ?
        `)
        .run(ownerAccountId, projectId);

      connection.prepare<[string, string]>(`
        DELETE FROM project_revision_sources
        WHERE owner_account_id = ? AND project_id = ?
          AND revision_id NOT IN (SELECT revision_id FROM portable_project_packages)
      `).run(ownerAccountId, projectId);
      connection.prepare<[string, string]>(`
        DELETE FROM project_revisions
        WHERE owner_account_id = ? AND project_id = ?
          AND revision_id NOT IN (SELECT revision_id FROM portable_project_packages)
      `).run(ownerAccountId, projectId);

      return deletion.changes === 1;
    });
    if (deleted) await this.flushProductionArtifactDeletions();
    return deleted;
  }

  async flushProductionArtifactDeletions(): Promise<void> {
    if (this.productionArtifactStore === undefined) return;
    const connection = this.sqliteConnectivityProvider.getConnection();
    const deletions = connection.prepare<[], { storage_object_id: string }>(
      "SELECT storage_object_id FROM production_artifact_deletions",
    ).all();
    for (const deletion of deletions) {
      await this.productionArtifactStore.removeArtifact(deletion.storage_object_id);
      await this.sqliteTransactionScope.run(async () => {
        connection.prepare<[string]>("DELETE FROM production_artifact_deletions WHERE storage_object_id = ?")
          .run(deletion.storage_object_id);
      });
    }
  }

  /**
   * Appends an immutable revision and advances the project identity and
   * modification instant in the same committed SQLite transaction.
   */
  async appendRevision(
    ownerAccountId: string,
    projectId: string,
    expectedRevisionId: string,
    composition: ProjectCompositionConsistencyAggregate,
  ): Promise<ImmutableProjectRevisionEntity> {
    // 
    const savedComposition = cloneComposition(composition);
    const sourceIds = sourceIdsFromComposition(savedComposition);

    try {
      return await this.sqliteTransactionScope.run(async () => {
        const connection = this.sqliteConnectivityProvider.getConnection();
        const current = this.findCurrentRevisionRow(
          connection,
          ownerAccountId,
          projectId,
        );

        if (current === undefined) {
          const project = this.findOwnedProjectIdentity(
            connection,
            ownerAccountId,
            projectId,
          );

          if (project !== undefined) {
            throw projectRevisionAppendError("persistence_failure");
          }

          throw projectRevisionAppendError("project_unavailable");
        }

        if (current.revision_id !== expectedRevisionId) {
          throw revisionConflictError();
        }

        let validatedSourceIds: string[];
        try {
          validatedSourceIds = await this.validateReadyOwnedSources(
            ownerAccountId,
            sourceIds,
          );
        } catch (error: unknown) {
          if (
            error instanceof OwnedSourceUnavailableError ||
            error instanceof InvalidProjectSourceAssociationError
          ) {
            throw projectRevisionAppendError("invalid_source_association");
          }
          throw error;
        }
        const revisionNumberRow = connection
          .prepare<[string], RevisionNumberRow>(`
            SELECT COALESCE(MAX(revision_number), 0) + 1 AS revision_number
            FROM project_revisions
            WHERE project_id = ?
          `)
          .get(projectId);

        if (revisionNumberRow === undefined) {
          throw projectRevisionAppendError("persistence_failure");
        }

        const createdAtUtc = new Date().toISOString();
        const revision: ImmutableProjectRevisionEntity = {
          revisionId: randomUUID(),
          projectId,
          revisionNumber: revisionNumberRow.revision_number,
          createdAtUtc,
          composition: savedComposition,
          sourceIds: validatedSourceIds,
        };

        connection
          .prepare<[string, string, string, number, string, string]>(`
            INSERT INTO project_revisions (
              revision_id,
              project_id,
              owner_account_id,
              revision_number,
              created_at_utc,
              composition_json
            )
            VALUES (?, ?, ?, ?, ?, ?)
          `)
          .run(
            revision.revisionId,
            revision.projectId,
            ownerAccountId,
            revision.revisionNumber,
            revision.createdAtUtc,
            JSON.stringify(revision.composition),
          );

        this.insertRevisionSourceAssociations(
          connection,
          projectId,
          ownerAccountId,
          revision.revisionId,
          revision.sourceIds,
        );

        const update = connection
          .prepare<[string, string, string, string, string]>(`
            UPDATE personal_projects
            SET current_revision_id = ?,
                modified_at_utc = ?
            WHERE owner_account_id = ?
              AND project_id = ?
              AND current_revision_id = ?
          `)
          .run(
            revision.revisionId,
            createdAtUtc,
            ownerAccountId,
            projectId,
            expectedRevisionId,
          );

        if (update.changes !== 1) {
          throw revisionConflictError();
        }

        return revision;
      });
    } catch (error: unknown) {
      if (isProjectRevisionAppendError(error)) {
        throw error;
      }

      throw projectRevisionAppendError("persistence_failure");
    }
  }

  /**
   * Reads the current stable revision identity without changing project state.
   */
  async readCurrentRevisionIdentity(
    ownerAccountId: string,
    projectId: string,
  ): Promise<ProjectRevisionIdentityTransportResponse | null> {
    // 
    const connection = this.sqliteConnectivityProvider.getConnection();
    const current = this.findCurrentRevisionRow(
      connection,
      ownerAccountId,
      projectId,
    );

    if (current === undefined) {
      const project = this.findOwnedProjectIdentity(
        connection,
        ownerAccountId,
        projectId,
      );

      if (project !== undefined) {
        throw new Error("Current project revision is unavailable");
      }

      return null;
    }

    return {
      project_id: current.project_id,
      revision_id: current.revision_id,
    };
  }

  /**
   * Reads the exact owner-scoped immutable revision, never substituting the
   * current revision or an unsaved composition.
   */
  async readOwnedRevision(
    ownerAccountId: string,
    projectId: string,
    revisionId: string,
  ): Promise<ImmutableProjectRevisionEntity | null> {
    // 
    const connection = this.sqliteConnectivityProvider.getConnection();
    const row = this.findOwnedRevisionRow(
      connection,
      ownerAccountId,
      projectId,
      revisionId,
    );

    if (row === undefined) {
      return null;
    }

    return this.materializeRevision(connection, ownerAccountId, row);
  }

  /**
   * Validates source readiness and ownership, returning distinct association
   * identities in their first-seen order.
   */
  async prepareSourceAssociations(
    ownerAccountId: string,
    sourceIds: readonly string[],
  ): Promise<string[]> {
    // 
    return this.validateReadyOwnedSources(
      ownerAccountId,
      uniqueSourceIds(sourceIds),
    );
  }

  /**
   * Creates an imported project, its initial immutable revision, and all
   * revision-source associations in one transaction.
   */
  async createImportedProject(
    project: PersonalProjectEntity,
    revision: ImmutableProjectRevisionEntity,
  ): Promise<void> {
    // 
    await this.sqliteTransactionScope.run(() =>
      this.createImportedProjectWithinTransaction(project, revision),
    );
  }

  /**
   * Commits finalized imported source metadata together with an independent
   * project, its initial revision, and source associations in one SQLite
   * transaction.
   */
  async commitImportedProjectWithSources(input: {
    sources: readonly OwnedSourceMediaEntity[];
    project: PersonalProjectEntity;
    revision: ImmutableProjectRevisionEntity;
  }): Promise<void> {
    this.assertInitialProjectRevisionPair(input.project, input.revision);

    const savedComposition = cloneComposition(input.revision.composition);
    const savedSourceIds = uniqueSourceIds(input.revision.sourceIds);
    const sourceIds = input.sources.map((source) => source.sourceId);
    const distinctSourceIds = uniqueSourceIds(sourceIds);

    if (
      distinctSourceIds.length !== sourceIds.length ||
      distinctSourceIds.length !== savedSourceIds.length ||
      savedSourceIds.some((sourceId) => !distinctSourceIds.includes(sourceId)) ||
      input.sources.some(
        (source) => source.ownerAccountId !== input.project.ownerAccountId,
      )
    ) {
      throw new TypeError("Imported project source associations are inconsistent");
    }

    assertCompositionSourcesAssociated(savedComposition, savedSourceIds);

    const savedProject: PersonalProjectEntity = { ...input.project };
    const savedRevision: ImmutableProjectRevisionEntity = {
      ...input.revision,
      composition: savedComposition,
      sourceIds: savedSourceIds,
    };

    await this.sqliteTransactionScope.run(async () => {
      await this.immutableSourceMediaStorageDataAccessManager.commitImportedSourceMetadataWithinTransaction(
        input.sources,
      );
      await this.createImportedProjectWithinTransaction(
        savedProject,
        savedRevision,
      );
    });

    this.immutableSourceMediaStorageDataAccessManager.completeImportedSourceMetadataCommit(
      input.sources,
    );
  }

  /**
   * Transaction-scoped import operation for callers that commit imported
   * source metadata and project records in one shared SQLite transaction.
   */
  async createImportedProjectWithinTransaction(
    project: PersonalProjectEntity,
    revision: ImmutableProjectRevisionEntity,
  ): Promise<void> {
    const connection = this.sqliteConnectivityProvider.getConnection();

    if (!connection.inTransaction) {
      throw new Error(
        "Imported project creation requires an active SQLite transaction",
      );
    }

    this.assertInitialProjectRevisionPair(project, revision);
    const savedComposition = ensureInitialTrack(cloneComposition(revision.composition));
    const sourceIds = uniqueSourceIds(revision.sourceIds);
    assertCompositionSourcesAssociated(savedComposition, sourceIds);

    const validatedSourceIds = await this.validateReadyOwnedSources(
      project.ownerAccountId,
      sourceIds,
    );

    const savedProject: PersonalProjectEntity = { ...project };
    const savedRevision: ImmutableProjectRevisionEntity = {
      ...revision,
      composition: savedComposition,
      sourceIds: validatedSourceIds,
    };

    this.insertInitialProjectRevision(
      connection,
      savedProject,
      savedRevision,
    );
  }

  /**
   * Creates an independent project from a saved composition and its required
   * same-owner sources; persisted composition data is detached from the input.
   */
  async createProjectFromSavedComposition(
    ownerAccountId: string,
    name: string,
    composition: ProjectCompositionConsistencyAggregate,
    sourceIds: readonly string[],
  ): Promise<ProjectRevisionPair> {
    // 
    const savedComposition = ensureInitialTrack(cloneComposition(composition));
    const associatedSourceIds = uniqueSourceIds(sourceIds);
    assertCompositionSourcesAssociated(savedComposition, associatedSourceIds);

    return this.sqliteTransactionScope.run(async () => {
      const connection = this.sqliteConnectivityProvider.getConnection();
      const validatedSourceIds = await this.validateReadyOwnedSources(
        ownerAccountId,
        associatedSourceIds,
      );
      const projectId = randomUUID();
      const revisionId = randomUUID();
      const createdAtUtc = new Date().toISOString();

      const project: PersonalProjectEntity = {
        projectId,
        ownerAccountId,
        name,
        currentRevisionId: revisionId,
        modifiedAtUtc: createdAtUtc,
      };

      const revision: ImmutableProjectRevisionEntity = {
        revisionId,
        projectId,
        revisionNumber: 1,
        createdAtUtc,
        composition: savedComposition,
        sourceIds: validatedSourceIds,
      };

      this.insertInitialProjectRevision(connection, project, revision);
      return { project, revision };
    });
  }

  /**
   * Reads an exact saved revision together with its persisted source
   * associations.
   */
  async readRevisionWithSourceAssociations(
    ownerAccountId: string,
    projectId: string,
    revisionId: string,
  ): Promise<ImmutableProjectRevisionEntity | null> {
    // 
    return this.readOwnedRevision(ownerAccountId, projectId, revisionId);
  }

  /**
   * Reads the owner-scoped current project revision and its complete saved
   * source-association set for export inputs.
   */
  async readCurrentRevisionAndSourceReferences(
    ownerAccountId: string,
    projectId: string,
  ): Promise<ProjectRevisionPair | null> {
    // 
    const connection = this.sqliteConnectivityProvider.getConnection();
    const row = this.findCurrentRevisionRow(
      connection,
      ownerAccountId,
      projectId,
    );

    if (row === undefined) {
      const project = this.findOwnedProjectIdentity(
        connection,
        ownerAccountId,
        projectId,
      );

      if (project !== undefined) {
        throw new Error("Current project revision is unavailable");
      }

      return null;
    }

    const revision = await this.materializeRevision(
      connection,
      ownerAccountId,
      row,
    );

    return {
      project: {
        projectId: row.project_id,
        ownerAccountId: row.owner_account_id,
        name: row.name,
        currentRevisionId: row.current_revision_id,
        modifiedAtUtc: row.modified_at_utc,
      },
      revision,
    };
  }

  private findCurrentRevisionRow(
    connection: Database.Database,
    ownerAccountId: string,
    projectId: string,
  ): ProjectRevisionRow | undefined {
    return connection
      .prepare<[string, string], ProjectRevisionRow>(`
        SELECT
          p.project_id AS project_id,
          p.owner_account_id AS owner_account_id,
          p.name AS name,
          p.current_revision_id AS current_revision_id,
          p.modified_at_utc AS modified_at_utc,
          r.revision_id AS revision_id,
          r.revision_number AS revision_number,
          r.created_at_utc AS created_at_utc,
          r.composition_json AS composition_json
        FROM personal_projects AS p
        INNER JOIN project_revisions AS r
          ON r.project_id = p.project_id
         AND r.revision_id = p.current_revision_id
        WHERE p.owner_account_id = ?
          AND p.project_id = ?
      `)
      .get(ownerAccountId, projectId);
  }

  private findOwnedRevisionRow(
    connection: Database.Database,
    ownerAccountId: string,
    projectId: string,
    revisionId: string,
  ): ProjectRevisionRow | undefined {
    return connection
      .prepare<[string, string, string], ProjectRevisionRow>(`
        SELECT
          p.project_id AS project_id,
          p.owner_account_id AS owner_account_id,
          p.name AS name,
          p.current_revision_id AS current_revision_id,
          p.modified_at_utc AS modified_at_utc,
          r.revision_id AS revision_id,
          r.revision_number AS revision_number,
          r.created_at_utc AS created_at_utc,
          r.composition_json AS composition_json
        FROM personal_projects AS p
        INNER JOIN project_revisions AS r
          ON r.project_id = p.project_id
        WHERE p.owner_account_id = ?
          AND p.project_id = ?
          AND r.revision_id = ?
      `)
      .get(ownerAccountId, projectId, revisionId);
  }

  private findOwnedProjectIdentity(
    connection: Database.Database,
    ownerAccountId: string,
    projectId: string,
  ): ProjectIdentityRow | undefined {
    return connection
      .prepare<[string, string], ProjectIdentityRow>(`
        SELECT project_id
        FROM personal_projects
        WHERE owner_account_id = ?
          AND project_id = ?
      `)
      .get(ownerAccountId, projectId);
  }

  private async materializeRevision(
    connection: Database.Database,
    ownerAccountId: string,
    row: ProjectRevisionRow,
  ): Promise<ImmutableProjectRevisionEntity> {
    const sourceRows = connection
      .prepare<[string], RevisionSourceRow>(`
        SELECT source_id
        FROM project_revision_sources
        WHERE revision_id = ?
        ORDER BY source_id ASC
      `)
      .all(row.revision_id);
    const sourceIds = sourceRows.map((sourceRow) => sourceRow.source_id);

    if (new Set(sourceIds).size !== sourceIds.length) {
      throw new Error("Persisted project source associations are invalid");
    }

    const composition = parseComposition(row.composition_json);
    assertCompositionSourcesAssociated(composition, sourceIds);
    await this.validateReadyOwnedSources(ownerAccountId, sourceIds);

    return {
      revisionId: row.revision_id,
      projectId: row.project_id,
      revisionNumber: row.revision_number,
      createdAtUtc: row.created_at_utc,
      composition,
      sourceIds,
    };
  }

  private async validateReadyOwnedSources(
    ownerAccountId: string,
    sourceIds: readonly string[],
  ): Promise<string[]> {
    const distinctSourceIds = uniqueSourceIds(sourceIds);

    for (const sourceId of distinctSourceIds) {
      const source =
        await this.immutableSourceMediaStorageDataAccessManager.readReadyOwnedSource(
          ownerAccountId,
          sourceId,
        );

      if (source.ownerAccountId !== ownerAccountId) {
        throw new InvalidProjectSourceAssociationError(
          "Source ownership does not match project owner",
        );
      }
    }

    return distinctSourceIds;
  }

  private assertInitialProjectRevisionPair(
    project: PersonalProjectEntity,
    revision: ImmutableProjectRevisionEntity,
  ): void {
    if (
      project.projectId !== revision.projectId ||
      project.currentRevisionId !== revision.revisionId ||
      !Number.isSafeInteger(revision.revisionNumber) ||
      revision.revisionNumber < 1
    ) {
      throw new TypeError("Initial project and revision identities are inconsistent");
    }
  }

  private insertInitialProjectRevision(
    connection: Database.Database,
    project: PersonalProjectEntity,
    revision: ImmutableProjectRevisionEntity,
  ): void {
    this.assertInitialProjectRevisionPair(project, revision);
    assertCompositionSourcesAssociated(
      revision.composition,
      revision.sourceIds,
    );

    connection
      .prepare<[string, string, string, string, string]>(`
        INSERT INTO personal_projects (
          project_id,
          owner_account_id,
          name,
          current_revision_id,
          modified_at_utc
        )
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(
        project.projectId,
        project.ownerAccountId,
        project.name,
        project.currentRevisionId,
        project.modifiedAtUtc,
      );

    connection
      .prepare<[string, string, string, number, string, string]>(`
        INSERT INTO project_revisions (
          revision_id,
          project_id,
          owner_account_id,
          revision_number,
          created_at_utc,
          composition_json
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        revision.revisionId,
        revision.projectId,
        project.ownerAccountId,
        revision.revisionNumber,
        revision.createdAtUtc,
        JSON.stringify(revision.composition),
      );

    this.insertRevisionSourceAssociations(
      connection,
      project.projectId,
      project.ownerAccountId,
      revision.revisionId,
      revision.sourceIds,
    );
  }

  private insertRevisionSourceAssociations(
    connection: Database.Database,
    projectId: string,
    ownerAccountId: string,
    revisionId: string,
    sourceIds: readonly string[],
  ): void {
    const insert = connection.prepare<[string, string, string, string]>(`
      INSERT INTO project_revision_sources (
        revision_id,
        project_id,
        owner_account_id,
        source_id
      )
      VALUES (?, ?, ?, ?)
    `);

    for (const sourceId of uniqueSourceIds(sourceIds)) {
      insert.run(revisionId, projectId, ownerAccountId, sourceId);
    }
  }
}

// 
