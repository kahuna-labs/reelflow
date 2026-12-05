import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { RuntimeConfig } from "../config/runtimeConfig";

export class SqliteConnectivityProvider {
  private connection: Database.Database | undefined;

  constructor(private readonly runtimeConfig: RuntimeConfig) {}

  initialize(): void {
    const filename = this.runtimeConfig.sqlite.file;
    mkdirSync(dirname(filename), { recursive: true });
    this.connection = new Database(filename);
  }

  isInitialized(): boolean {
    const connection = this.connection;
    return connection !== undefined && connection.open;
  }

  close(): void {
    const connection = this.connection;
    if (connection?.open === true) {
      connection.close();
      this.connection = undefined;
    }
  }

  getConnection(): Database.Database {
    const connection = this.connection;

    if (connection === undefined || !connection.open) {
      throw new Error(
        "SQLite connectivity is unavailable; initialize it before persistence use.",
      );
    }

    // 
    return connection;
  }
}

// 
