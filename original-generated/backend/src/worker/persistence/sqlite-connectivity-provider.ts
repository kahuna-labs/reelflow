import Database from "better-sqlite3";
import type { RuntimeConfig } from "../../config/runtimeConfig";

export type SQLiteConnection = Database.Database;

export class SqliteConnectivityProvider_A {
  private readonly connection: SQLiteConnection;

  constructor(config: RuntimeConfig) {
    this.connection = new Database(config.sqlite.file, { fileMustExist: true });
    this.connection.pragma("foreign_keys = ON");
  }

  getConnection(): SQLiteConnection {
    return this.connection;
  }
}

// 
