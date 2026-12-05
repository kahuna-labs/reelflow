import type {
  SQLiteConnection,
  SqliteConnectivityProvider_A,
} from "./sqlite-connectivity-provider";

export class SqliteTransactionScope_A {
  private readonly connection: SQLiteConnection;

  constructor(connectivityProvider: SqliteConnectivityProvider_A) {
    this.connection = connectivityProvider.getConnection();
  }

  // 
  run<T>(operation: () => T): T {
    // Acquire SQLite's write reservation before read-modify-write lifecycle operations.
    const transaction = this.connection.transaction(operation);
    return transaction.immediate();
  }
}

// 
