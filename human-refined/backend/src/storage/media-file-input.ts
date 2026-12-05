import { closeSync, openSync } from "node:fs";

// FFmpeg can seek in inherited regular files without opening paths or URLs
// referenced by an uploaded container.
export function mediaFileInputArguments(descriptor: number): string[] {
  return ["-protocol_whitelist", "fd", "-fd", String(descriptor)];
}

export function withMediaFileDescriptors<T>(
  paths: readonly string[],
  operation: (descriptors: readonly number[]) => T,
): T {
  const descriptors: number[] = [];
  try {
    for (const path of paths) {
      descriptors.push(openSync(path, "r"));
    }
    return operation(descriptors);
  } finally {
    for (const descriptor of descriptors) {
      closeSync(descriptor);
    }
  }
}
