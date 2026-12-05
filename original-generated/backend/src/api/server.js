import { startApplicationServer } from "./application-server-runtime.ts";

try {
  const server = await startApplicationServer();
  const close = () => {
    void server.close().catch(() => {
      process.exitCode = 1;
    });
  };

  process.once("SIGINT", close);
  process.once("SIGTERM", close);
} catch (error) {
  const message = error instanceof Error ? error.message : "API startup failed";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
