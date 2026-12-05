import { randomUUID } from "node:crypto";
import type {
  ImmutableProjectRevisionEntity,
  PersonalReusableProjectTemplateEntity,
} from "../domain/projects";
import type {
  SqlitePersonalTemplateChoicePageReader,
  SqlitePersonalTemplateRepository,
} from "../persistence/repositories";
import type { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";

export class ReusableTemplateLifecycleDataAccessManager {
  constructor(
    private readonly sqlitePersonalTemplateRepository: SqlitePersonalTemplateRepository,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
    private readonly sqlitePersonalTemplateChoicePageReader: SqlitePersonalTemplateChoicePageReader,
  ) {}

  // 
  readOwnedTemplatePage(
    ownerAccountId: string,
    page: number,
    pageSize: 20,
  ): Promise<{
    choices: Array<{ templateId: string; name: string }>;
    totalPages: number;
  }> {
    return this.sqlitePersonalTemplateChoicePageReader.listOwnedTemplateChoices(
      ownerAccountId,
      page,
      pageSize,
    );
  }

  // 
  readOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<PersonalReusableProjectTemplateEntity | null> {
    return this.sqlitePersonalTemplateRepository.findOwnedTemplate(
      ownerAccountId,
      templateId,
    );
  }

  /**
   * Persists a template snapshot from the exact revision previously read for
   * this owner by ProjectOwnershipAndImmutableRevisionHistoryDataAccessManager.
   * The repository writes the template and its source associations within the
   * transaction opened here, and this method returns only after that commit.
   */
  async createFromSavedRevision(
    ownerAccountId: string,
    revision: ImmutableProjectRevisionEntity,
    name: string,
  ): Promise<PersonalReusableProjectTemplateEntity> {
    if (
      ownerAccountId.trim().length === 0 ||
      revision.projectId.trim().length === 0 ||
      revision.revisionId.trim().length === 0 ||
      name.trim().length === 0
    ) {
      throw new Error("Template creation input is invalid");
    }

    const template: PersonalReusableProjectTemplateEntity = {
      templateId: randomUUID(),
      ownerAccountId,
      name,
      composition: revision.composition,
      sourceIds: [...revision.sourceIds],
    };

    await this.sqliteTransactionScope.runTransaction(() =>
      this.sqlitePersonalTemplateRepository.insertTemplate(template),
    );

    return template;
  }

  // 
  readTemplateForProjectCreation(
    ownerAccountId: string,
    templateId: string,
  ): Promise<PersonalReusableProjectTemplateEntity | null> {
    return this.readOwnedTemplate(ownerAccountId, templateId);
  }

  // 
  renameTemplate(
    ownerAccountId: string,
    templateId: string,
    name: string,
  ): Promise<{ templateId: string; name: string } | null> {
    return this.sqliteTransactionScope.runTransaction(async () => {
      const updated =
        await this.sqlitePersonalTemplateRepository.updateOwnedTemplateName(
          ownerAccountId,
          templateId,
          name,
        );

      if (!updated) {
        return null;
      }

      return { templateId, name };
    });
  }

  renameOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
    name: string,
  ): Promise<{ templateId: string; name: string } | null> {
    return this.renameTemplate(ownerAccountId, templateId, name);
  }

  // 
  removeTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<boolean> {
    return this.sqliteTransactionScope.runTransaction(() =>
      this.sqlitePersonalTemplateRepository.deleteOwnedTemplate(
        ownerAccountId,
        templateId,
      ),
    );
  }
}

// 
