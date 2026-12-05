export interface RuntimeConfig {
  application: {
    api_origin: string;
    api_path_prefix?: string;
  };
}

export function buildApiUrl(config: RuntimeConfig, path: string): URL {
  return new URL(`${config.application.api_path_prefix ?? ""}${path}`, config.application.api_origin);
}

/** Resolve the API origin supplied by the self-hosting installation. */
export function getRuntimeConfig(): RuntimeConfig {
  const configuredOrigin = import.meta.env.VITE_API_ORIGIN?.trim();
  const apiOrigin =
    configuredOrigin ||
    (typeof window === "undefined" ? "http://localhost" : window.location.origin);
  let parsedOrigin: URL;

  try {
    parsedOrigin = new URL(apiOrigin);
  } catch {
    throw new TypeError("VITE_API_ORIGIN must be a valid HTTP or HTTPS origin.");
  }

  if (
    (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") ||
    parsedOrigin.origin !== apiOrigin
  ) {
    throw new TypeError("VITE_API_ORIGIN must be an HTTP or HTTPS origin.");
  }

  return {
    application: {
      api_origin: apiOrigin,
      api_path_prefix: import.meta.env.BASE_URL.replace(/\/$/, ""),
    },
  };
}
