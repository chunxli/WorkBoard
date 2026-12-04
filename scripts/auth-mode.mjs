function isLoopbackBindAddress(host) {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

export function resolveRuntimeAuthMode(environment = process.env) {
  const clientId = environment.AUTH_MICROSOFT_ENTRA_ID_ID?.trim() ?? "";
  const clientSecret = environment.AUTH_MICROSOFT_ENTRA_ID_SECRET?.trim() ?? "";
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      "Set both AUTH_MICROSOFT_ENTRA_ID_ID and AUTH_MICROSOFT_ENTRA_ID_SECRET, or leave both empty for local mode.",
    );
  }
  return clientId ? "entra" : "local";
}

export function nextHostnameArgs(environment = process.env) {
  const mode = resolveRuntimeAuthMode(environment);
  const bindHost = environment.WORKBOARD_BIND_HOST?.trim() || "127.0.0.1";
  if (mode === "local" && !isLoopbackBindAddress(bindHost)) {
    throw new Error("Login-free local mode can only bind to a loopback address (127.0.0.1 or ::1).");
  }
  if (mode === "entra" && !isLoopbackBindAddress(bindHost)) {
    const authUrl = environment.AUTH_URL?.trim().toLowerCase() ?? "";
    if (!authUrl.startsWith("https://")) {
      throw new Error(
        "Binding Entra mode to a non-loopback interface requires an HTTPS AUTH_URL behind a TLS proxy.",
      );
    }
  }
  return ["-H", bindHost];
}
