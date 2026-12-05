import type { ProjectCompositionConsistencyAggregate } from "../domain/composition";
import type { PersonalReusableProjectTemplateEntity } from "../domain/projects";
import type {
  SqlitePersonalTemplateChoicePageReader,
  SqlitePersonalTemplateRepository as SqlitePersonalTemplateRepositoryContract,
} from "./repositories";
import { SqlitePersonalTemplateChoicePageRepository } from "./sqlite-personal-template-choice-page-repository";
import type { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";
import type { SqliteTransactionScope } from "./sqlite-transaction-scope";

interface TemplateRow {
  template_id: string;
  owner_account_id: string;
  name: string;
  composition_json: string;
}

interface TemplateSourceRow {
  source_id: string;
}

/** Persists personal template snapshots and their owner-scoped source links. */
export class SqlitePersonalTemplateRepository
  implements SqlitePersonalTemplateRepositoryContract
{
  private readonly choicePageReader: SqlitePersonalTemplateChoicePageReader;

  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
    choicePageReader?: SqlitePersonalTemplateChoicePageReader,
  ) {
    this.choicePageReader =
      choicePageReader ??
      new SqlitePersonalTemplateChoicePageRepository(sqliteConnectivityProvider);
  }

  listOwnedTemplateChoices(
    ownerAccountId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    choices: Array<{ templateId: string; name: string }>;
    totalPages: number;
  }> {
    return this.choicePageReader.listOwnedTemplateChoices(
      ownerAccountId,
      page,
      pageSize,
    );
  }

  async findOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<PersonalReusableProjectTemplateEntity | null> {
    const connection = this.sqliteConnectivityProvider.getConnection();
    const row = connection
      .prepare<[string, string], TemplateRow>(`
        SELECT template_id, owner_account_id, name, composition_json
        FROM project_templates
        WHERE owner_account_id = ?
          AND template_id = ?
      `)
      .get(ownerAccountId, templateId);

    if (row === undefined) {
      return null;
    }

    const sourceRows = connection
      .prepare<[string, string], TemplateSourceRow>(`
        SELECT source_id
        FROM template_sources
        WHERE owner_account_id = ?
          AND template_id = ?
        ORDER BY source_id COLLATE BINARY ASC
      `)
      .all(ownerAccountId, templateId);

    // A corrupt saved composition is a read failure, not an absent template.
    const composition = JSON.parse(
      row.composition_json,
    ) as ProjectCompositionConsistencyAggregate;

    return {
      templateId: row.template_id,
      ownerAccountId: row.owner_account_id,
      name: row.name,
      composition,
      sourceIds: sourceRows.map((source) => source.source_id),
    };
  }

  async insertTemplate(
    template: PersonalReusableProjectTemplateEntity,
  ): Promise<void> {
    this.sqliteTransactionScope.assertActiveTransaction();
    const connection = this.sqliteConnectivityProvider.getConnection();

    connection
      .prepare(`
        INSERT INTO project_templates (
          template_id,
          owner_account_id,
          name,
          composition_json
        ) VALUES (?, ?, ?, ?)
      `)
      .run(
        template.templateId,
        template.ownerAccountId,
        template.name,
        JSON.stringify(template.composition),
      );

    const insertSource = connection.prepare(`
      INSERT INTO template_sources (template_id, owner_account_id, source_id)
      VALUES (?, ?, ?)
    `);

    for (const sourceId of template.sourceIds) {
      insertSource.run(template.templateId, template.ownerAccountId, sourceId);
    }
  }

  async updateOwnedTemplateName(
    ownerAccountId: string,
    templateId: string,
    name: string,
  ): Promise<boolean> {
    this.sqliteTransactionScope.assertActiveTransaction();
    const result = this.sqliteConnectivityProvider
      .getConnection()
      .prepare(`
        UPDATE project_templates
        SET name = ?
        WHERE owner_account_id = ?
          AND template_id = ?
      `)
      .run(name, ownerAccountId, templateId);

    return result.changes > 0;
  }

  async deleteOwnedTemplate(
    ownerAccountId: string,
    templateId: string,
  ): Promise<boolean> {
    this.sqliteTransactionScope.assertActiveTransaction();
    const result = this.sqliteConnectivityProvider
      .getConnection()
      .prepare(`
        DELETE FROM project_templates
        WHERE owner_account_id = ?
          AND template_id = ?
      `)
      .run(ownerAccountId, templateId);

    return result.changes > 0;
  }
}
