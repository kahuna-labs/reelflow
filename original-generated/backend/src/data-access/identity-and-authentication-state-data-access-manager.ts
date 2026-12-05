import { randomUUID } from "node:crypto";
import type { SqliteAccountAndSessionRepository } from "../persistence/repositories";
import { SqliteAccountAndSessionSchema } from "../persistence/sqlite-datastore";
import type { SQLiteDatastore } from "../persistence/sqlite-datastore";
import type { SqliteConnectivityProvider } from "../persistence/sqlite-connectivity-provider";
import type { SqliteTransactionScope } from "../persistence/sqlite-transaction-scope";

interface AccountRow {
  account_id: string;
  email: string;
  password_verifier: string;
}

interface SessionRow {
  account_id: string;
}

function normalizeEmailKey(email: string): string {
  return email.trim().replace(/[A-Z]/g, (letter) =>
    String.fromCharCode(letter.charCodeAt(0) + 32),
  );
}

export class IdentityAndAuthenticationStateDataAccessManager
  implements SqliteAccountAndSessionRepository
{
  constructor(
    private readonly sqliteDatastore: SQLiteDatastore,
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
    private readonly sqliteTransactionScope: SqliteTransactionScope,
  ) {}

  async createAccount(
    emailKey: string,
    passwordVerifier: string,
  ): Promise<string> {
    const normalizedEmailKey = normalizeEmailKey(emailKey);
    const accountId = randomUUID();

    await this.insertAccount({
      accountId,
      email: normalizedEmailKey,
      emailKey: normalizedEmailKey,
      passwordVerifier,
    });

    return accountId;
  }

  insertAccount(input: {
    accountId: string;
    email: string;
    emailKey: string;
    passwordVerifier: string;
  }): Promise<void> {
    const normalizedEmailKey = normalizeEmailKey(input.emailKey);
    const schema = SqliteAccountAndSessionSchema.accounts;
    return this.sqliteTransactionScope.run(async () => {
      this.sqliteConnectivityProvider
        .getConnection()
        .prepare(
          `INSERT INTO ${schema.tableName} (
            ${schema.accountIdColumn},
            ${schema.emailColumn},
            ${schema.emailKeyColumn},
            ${schema.passwordVerifierColumn}
          )
           VALUES (?, ?, ?, ?)`,
        )
        .run(
          input.accountId,
          normalizeEmailKey(input.email),
          normalizedEmailKey,
          input.passwordVerifier,
        );
    });
  }

  async findAccountByEmailKey(
    emailKey: string,
  ): Promise<{
    accountId: string;
    email: string;
    passwordVerifier: string;
  } | null> {
    const schema = SqliteAccountAndSessionSchema.accounts;
    const row = await this.sqliteDatastore.execute((database) =>
      database
        .prepare<[string], AccountRow>(
        `SELECT
          ${schema.accountIdColumn} AS account_id,
          ${schema.emailColumn} AS email,
          ${schema.passwordVerifierColumn} AS password_verifier
         FROM ${schema.tableName}
         WHERE ${schema.emailKeyColumn} = ?`,
        )
        .get(normalizeEmailKey(emailKey)),
    );

    return row === undefined
      ? null
      : {
          accountId: row.account_id,
          email: row.email,
          passwordVerifier: row.password_verifier,
        };
  }

  async findAccountById(
    accountId: string,
  ): Promise<{ accountId: string; email: string } | null> {
    const schema = SqliteAccountAndSessionSchema.accounts;
    const row = await this.sqliteDatastore.execute((database) =>
      database
        .prepare<[string], AccountRow>(
        `SELECT
          ${schema.accountIdColumn} AS account_id,
          ${schema.emailColumn} AS email,
          ${schema.passwordVerifierColumn} AS password_verifier
         FROM ${schema.tableName}
         WHERE ${schema.accountIdColumn} = ?`,
        )
        .get(accountId),
    );

    return row === undefined
      ? null
      : { accountId: row.account_id, email: row.email };
  }

  insertSession(input: {
    sessionTokenHash: string;
    accountId: string;
  }): Promise<void> {
    const schema = SqliteAccountAndSessionSchema.sessions;
    return this.sqliteTransactionScope.run(async () => {
      this.sqliteConnectivityProvider
        .getConnection()
        .prepare(
          `INSERT INTO ${schema.tableName} (
            ${schema.sessionTokenHashColumn},
            ${schema.accountIdColumn}
          )
           VALUES (?, ?)`,
        )
        .run(input.sessionTokenHash, input.accountId);
    });
  }

  async findSessionByTokenHash(
    sessionTokenHash: string,
  ): Promise<{ accountId: string } | null> {
    const schema = SqliteAccountAndSessionSchema.sessions;
    const row = await this.sqliteDatastore.execute((database) =>
      database
        .prepare<[string], SessionRow>(
        `SELECT ${schema.accountIdColumn} AS account_id
         FROM ${schema.tableName}
         WHERE ${schema.sessionTokenHashColumn} = ?`,
        )
        .get(sessionTokenHash),
    );

    return row === undefined ? null : { accountId: row.account_id };
  }

  deleteSessionByTokenHash(sessionTokenHash: string): Promise<boolean> {
    const schema = SqliteAccountAndSessionSchema.sessions;
    return this.sqliteTransactionScope.run(async () => {
      const result = this.sqliteConnectivityProvider
        .getConnection()
        .prepare(
          `DELETE FROM ${schema.tableName}
           WHERE ${schema.sessionTokenHashColumn} = ?`,
        )
        .run(sessionTokenHash);
      return result.changes > 0;
    });
  }
}

// 
