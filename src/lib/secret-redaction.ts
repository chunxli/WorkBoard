const SECRET_OBJECT_KEY_PATTERN =
  /^(?:env|environment|password|secret|token|apiKey|authorization|access_token|refresh_token|id_token|client_secret)$/i;

export function redactSensitiveToolOutput(text: string): string {
  if (!text) return text;
  let result = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer [redacted]")
    .replace(
      /((?:Authorization|X-Api-Key|Api-Key)\s*:\s*)(?:Bearer\s+)?[^\s"'\\,;}{]+/gi,
      "$1[redacted]",
    )
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, "[redacted-token]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted-token]")
    .replace(
      /("(?:access_token|refresh_token|id_token|client_secret|PRISMA_SERVICE_TOKEN|AUTH_SECRET|AUTH_MICROSOFT_ENTRA_ID_SECRET)"\s*:\s*)"[^"\\]+"/gi,
      '$1"[redacted]"',
    )
    .replace(
      /(\\"(?:access_token|refresh_token|id_token|client_secret|PRISMA_SERVICE_TOKEN|AUTH_SECRET|AUTH_MICROSOFT_ENTRA_ID_SECRET)\\"\s*:\s*)\\"[^"\\]+\\"/gi,
      '$1\\"[redacted]\\"',
    );

  if (typeof process !== "undefined" && process.env) {
    for (const envName of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "COPILOT_GITHUB_TOKEN",
      "AUTH_SECRET",
      "AUTH_MICROSOFT_ENTRA_ID_SECRET",
    ]) {
      const secretVal = process.env[envName];
      if (secretVal && secretVal.length >= 8 && result.includes(secretVal)) {
        result = result.split(secretVal).join("[redacted]");
      }
    }
  }
  return result;
}

export function serializeRedactedSessionEvent(event: unknown, indent?: number): string {
  const json = JSON.stringify(
    event,
    (key, item) => {
      if (key && SECRET_OBJECT_KEY_PATTERN.test(key)) {
        return "[redacted]";
      }
      if (typeof item === "string") {
        return redactSensitiveToolOutput(item);
      }
      return item;
    },
    indent,
  );
  return json ?? "";
}

export function redactJsonlLine(rawLine: string): string {
  const trimmed = rawLine.trim();
  if (!trimmed) return rawLine;
  try {
    return serializeRedactedSessionEvent(JSON.parse(trimmed));
  } catch {
    return redactSensitiveToolOutput(rawLine);
  }
}
