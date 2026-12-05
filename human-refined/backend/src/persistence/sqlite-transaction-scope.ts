import { SqliteConnectivityProvider } from "./sqlite-connectivity-provider";

const transactionQueues = new WeakMap<object, Promise<void>>();

export class SqliteTransactionScope {
  constructor(
    private readonly sqliteConnectivityProvider: SqliteConnectivityProvider,
  ) {}

  assertActiveTransaction(): void {
    if (!this.sqliteConnectivityProvider.getConnection().inTransaction) {
      throw new Error("An active SQLite transaction is required");
    }
  }

  // 
  async run<T>(operation: () => Promise<T>): Promise<T> {
    const connection = this.sqliteConnectivityProvider.getConnection();
    const previous = transactionQueues.get(connection) ?? Promise.resolve();

    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    transactionQueues.set(connection, current);

    await previous;

    try {
      // better-sqlite3's transaction wrapper is synchronous and cannot safely
      // keep a transaction open while an asynchronous callback is pending.
      connection.exec("BEGIN IMMEDIATE");

      try {
        const result = await operation();
        connection.exec("COMMIT");
        return result;
      } catch (error: unknown) {
        connection.exec("ROLLBACK");
        throw error;
      }
    } finally {
      release();

      if (transactionQueues.get(connection) === current) {
        transactionQueues.delete(connection);
      }
    }
  }

  // Package metadata is committed through the same database-only transaction
  // scope after its complete package bytes have been durably finalized.
  // 
  runTransaction<T>(operation: () => Promise<T>): Promise<T> {
    return this.run(operation);
  }
}

// 
