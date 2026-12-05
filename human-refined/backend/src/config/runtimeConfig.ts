export interface RuntimeConfig {
  application: {
    origin: string;
    api_origin: string;
    listen_host: string;
    listen_port: number;
    session_cookie?: { name: string; path: string; secure: boolean };
  };
  sqlite: {
    file: string;
  };
  private_storage: {
    source_and_package_root: string;
    production_artifact_root: string;
  };
  render_tools: {
    ffmpeg: string;
    ffprobe: string;
  };
}

function requiredEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new TypeError(`Required runtime setting ${name} is missing.`);
  }
  return value;
}

function runtimeOrigin(environment: NodeJS.ProcessEnv, name: string): string {
  const value = requiredEnvironmentValue(environment, name);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`Runtime setting ${name} must be a valid origin.`);
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.origin !== value
  ) {
    throw new TypeError(`Runtime setting ${name} must be an HTTP or HTTPS origin.`);
  }

  return value;
}

function optionalEnvironmentValue(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const value = environment[name]?.trim();
  if (value === undefined || value.length === 0) {
    return fallback;
  }
  return value;
}

/**
 * Resolves the shared server and worker runtime settings from the deployment
 * environment, using the local-friendly defaults recorded in runtime.yaml.
 */
export function getRuntimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
): RuntimeConfig {
  const portValue = requiredEnvironmentValue(environment, "APP_LISTEN_PORT");
  if (!/^\d+$/.test(portValue)) {
    throw new TypeError("Runtime setting APP_LISTEN_PORT must be an integer port.");
  }
  const listenPort = Number(portValue);
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    throw new TypeError("Runtime setting APP_LISTEN_PORT must be between 1 and 65535.");
  }

  const origin = runtimeOrigin(environment, "APP_ORIGIN");
  const cookieName = optionalEnvironmentValue(environment, "SESSION_COOKIE_NAME", "reelflow_session");
  const cookiePath = optionalEnvironmentValue(environment, "SESSION_COOKIE_PATH", "/");
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName) || !/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(cookiePath)) {
    throw new TypeError("SESSION_COOKIE_NAME and SESSION_COOKIE_PATH must be a valid cookie name and slash-terminated URL path.");
  }

  return {
    application: {
      origin,
      api_origin: runtimeOrigin(environment, "API_ORIGIN"),
      listen_host: optionalEnvironmentValue(
        environment,
        "APP_LISTEN_HOST",
        "127.0.0.1",
      ),
      listen_port: listenPort,
      session_cookie: { name: cookieName, path: cookiePath, secure: origin.startsWith("https://") },
    },
    sqlite: {
      file: optionalEnvironmentValue(
        environment,
        "SQLITE_FILE",
        "./data/reelflow.sqlite",
      ),
    },
    private_storage: {
      source_and_package_root: optionalEnvironmentValue(
        environment,
        "PRIVATE_STORAGE_SOURCE_AND_PACKAGE_ROOT",
        "./data/private",
      ),
      production_artifact_root: optionalEnvironmentValue(
        environment,
        "PRIVATE_STORAGE_PRODUCTION_ARTIFACT_ROOT",
        "./data/production",
      ),
    },
    render_tools: {
      ffmpeg: optionalEnvironmentValue(environment, "FFMPEG_PATH", "ffmpeg"),
      ffprobe: optionalEnvironmentValue(environment, "FFPROBE_PATH", "ffprobe"),
    },
  };
}
