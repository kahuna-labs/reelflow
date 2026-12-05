import type { SqlitePersonalTemplateChoicePageReader } from "./repositories";
import type { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";

interface TemplateChoiceRow {
  template_id: string;
  name: string;
}

interface TemplateCountRow {
  total_count: number;
}

export class SqlitePersonalTemplateChoicePageRepository
  implements SqlitePersonalTemplateChoicePageReader
{
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
  ) {}

  async listOwnedTemplateChoices(
    ownerAccountId: string,
    page: number,
    pageSize: number,
  ): Promise<{
    choices: Array<{ templateId: string; name: string }>;
    totalPages: number;
  }> {
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1
    ) {
      throw new TypeError("Template page and page size must be positive integers");
    }

    const connection = this.sqliteConnectivityProvider.getConnection();
    const count = connection
      .prepare<[string], TemplateCountRow>(`
        SELECT COUNT(*) AS total_count
        FROM project_templates
        WHERE owner_account_id = ?
      `)
      .get(ownerAccountId);

    if (count === undefined) {
      throw new Error("Template choices are unavailable");
    }

    const totalPages = Math.ceil(count.total_count / pageSize);
    if (page > totalPages) {
      return { choices: [], totalPages };
    }

    const rows = connection
      .prepare<[string, number, number], TemplateChoiceRow>(`
        SELECT template_id, name
        FROM project_templates
        WHERE owner_account_id = ?
        ORDER BY name COLLATE BINARY ASC, template_id COLLATE BINARY ASC
        LIMIT ? OFFSET ?
      `)
      .all(ownerAccountId, pageSize, (page - 1) * pageSize);

    return {
      choices: rows.map((row) => ({
        templateId: row.template_id,
        name: row.name,
      })),
      totalPages,
    };
  }
}
