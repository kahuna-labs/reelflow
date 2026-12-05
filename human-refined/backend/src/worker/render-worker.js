import { RenderWorkerRuntime } from "./render-worker-runtime";

async function main() {
  const runtime = new RenderWorkerRuntime();

  await runtime.startupEntryPoint();
}

main();
