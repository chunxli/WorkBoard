const SECRET_OBJECT_KEY_PATTERN =
  /^(?:env|environment|password|secret|token|api[_-]?key|authorization|access_token|refresh_token|id_token|client_secret)$/i;

const EXPLICIT_SECRET_ENV_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "AUTH_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_SECRET",
]);

const DYNAMIC_SECRET_ENV_NAME_PATTERN = /(?:token|secret|password|credential|api_?key)/i;
const SECRET_ENV_CACHE_TTL_MS = 5_000;
let cachedEnvSecrets: { expiresAt: number; values: readonly string[] } | null = null;

function collectSensitiveEnvValues(): readonly string[] {
  if (typeof process === "undefined" || !process.env) return [];
  const now = Date.now();
  if (process.env.NODE_ENV !== "test" && cachedEnvSecrets && cachedEnvSecrets.expiresAt > now) {
    return cachedEnvSecrets.values;
  }
  const values: string[] = [];
  for (const [envName, secretVal] of Object.entries(process.env)) {
    if (!secretVal) continue;
    const explicit = EXPLICIT_SECRET_ENV_NAMES.has(envName);
    if (!explicit && !DYNAMIC_SECRET_ENV_NAME_PATTERN.test(envName)) continue;
    const minLen = explicit ? 8 : 16;
    if (secretVal.length >= minLen) {
      values.push(secretVal);
    }
  }
  if (process.env.NODE_ENV !== "test") {
    cachedEnvSecrets = { expiresAt: now + SECRET_ENV_CACHE_TTL_MS, values };
  }
  return values;
}

export function redactSensitiveToolOutput(
  text: string,
  envSecrets?: readonly string[],
): string {
  if (!text) return text;
  let result = text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[redacted-private-key]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi, "Bearer [redacted]")
    .replace(
      /((?:Authorization|X-Api-Key|Api-Key)\s*:\s*)(?:(?:Bearer|Basic|Token|Digest|ApiKey)\s+)?[^\s"'\\,;}{]+/gi,
      "$1[redacted]",
    )
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, "[redacted-token]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[redacted-token]")
    .replace(/\bcb_[a-f0-9]{32,}\b/g, "[redacted-token]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted-jwt]")
    .replace(/((?:AccountKey|SharedAccessKey|sig)\s*=\s*)[^;&\s"'\\]+/gi, "$1[redacted]")
    .replace(
      /("(?:access_token|refresh_token|id_token|client_secret|password|secret|token|api[_-]?key|authorization|PRISMA_SERVICE_TOKEN|AUTH_SECRET|AUTH_MICROSOFT_ENTRA_ID_SECRET)"\s*:\s*)"[^"\\]+"/gi,
      '$1"[redacted]"',
    )
    .replace(
      /(\\"(?:access_token|refresh_token|id_token|client_secret|password|secret|token|api[_-]?key|authorization|PRISMA_SERVICE_TOKEN|AUTH_SECRET|AUTH_MICROSOFT_ENTRA_ID_SECRET)\\"\s*:\s*)\\"[^"\\]+\\"/gi,
      '$1\\"[redacted]\\"',
    )
    .replace(
      /(\b(?:access_token|refresh_token|client_secret|api_?key|password|secret)\s*=\s*)(?:"([^"\\]{4,})"|'([^'\\]{4,})'|([^\s"'&;\\]{8,}))/gi,
      (match, prefix: string, doubleQuoted: string | undefined, singleQuoted: string | undefined, bare: string | undefined) => {
        const val = doubleQuoted ?? singleQuoted ?? bare ?? "";
        if (val.startsWith("[redacted")) return match;
        if (doubleQuoted !== undefined) return `${prefix}"[redacted]"`;
        if (singleQuoted !== undefined) return `${prefix}'[redacted]'`;
        return `${prefix}[redacted]`;
      },
    );

  const secrets = envSecrets ?? collectSensitiveEnvValues();
  for (const secretVal of secrets) {
    if (result.includes(secretVal)) {
      result = result.split(secretVal).join("[redacted]");
    }
  }
  return result;
}

export function serializeRedactedSessionEvent(
  event: unknown,
  indent?: number,
  envSecrets?: readonly string[],
): string {
  const secrets = envSecrets ?? collectSensitiveEnvValues();
  const json = JSON.stringify(
    event,
    (key, item) => {
      if (key && SECRET_OBJECT_KEY_PATTERN.test(key)) {
        return "[redacted]";
      }
      if (typeof item === "string") {
        return redactSensitiveToolOutput(item, secrets);
      }
      return item;
    },
    indent,
  );
  return json ?? "";
}

export function redactJsonlLine(rawLine: string, envSecrets?: readonly string[]): string {
  const trimmed = rawLine.trim();
  if (!trimmed) return rawLine;
  const secrets = envSecrets ?? collectSensitiveEnvValues();
  try {
    return serializeRedactedSessionEvent(JSON.parse(trimmed), undefined, secrets);
  } catch {
    return redactSensitiveToolOutput(rawLine, secrets);
  }
}

const PEM_PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PEM_PRIVATE_KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;
// Match any valid base64 PEM body line (including short-wrapped or final padded lines),
// blank lines, or RFC 1421 header lines (Proc-Type, DEK-Info, etc.), while rejecting
// normal prose (contains spaces/punctuation) or JSON lines (starts with `{`).
const PEM_BODY_LINE = /^(?:[A-Za-z0-9+/=]{1,128}|(?:Proc-Type|DEK-Info|Version|Comment)\s*:.*)?$/;
const MAX_PEM_BLOCK_LINES = 256;

/**
 * Stateful per-stream line redactor that redacts multi-line PEM private key blocks
 * even when output is split and processed one line at a time in plain-text mode.
 * Exits private-key suppression automatically if non-PEM content appears or line bound is reached.
 */
export function createLineStreamRedactor(): (rawLine: string) => string {
  let inPrivateKeyBlock = false;
  let pemBlockLines = 0;
  return (rawLine: string): string => {
    const secrets = collectSensitiveEnvValues();
    if (inPrivateKeyBlock) {
      if (PEM_PRIVATE_KEY_END.test(rawLine)) {
        inPrivateKeyBlock = false;
        pemBlockLines = 0;
        return "";
      }
      const trimmed = rawLine.trim();
      if (pemBlockLines < MAX_PEM_BLOCK_LINES && !trimmed.startsWith("{") && PEM_BODY_LINE.test(trimmed)) {
        pemBlockLines++;
        return "";
      }
      // Unterminated header followed by normal output: exit PEM block and process this line normally.
      inPrivateKeyBlock = false;
      pemBlockLines = 0;
    }
    if (PEM_PRIVATE_KEY_BEGIN.test(rawLine) && !PEM_PRIVATE_KEY_END.test(rawLine)) {
      const trimmed = rawLine.trim();
      if (trimmed.startsWith("{")) {
        return redactJsonlLine(rawLine, secrets);
      }
      inPrivateKeyBlock = true;
      pemBlockLines = 0;
      return redactSensitiveToolOutput(
        rawLine.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/, "[redacted-private-key]"),
        secrets,
      );
    }
    return redactJsonlLine(rawLine, secrets);
  };
}
