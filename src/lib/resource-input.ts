export type ResourceSourceType = "LOCAL_PATH" | "GIT_URL";

const SCP_GIT_REMOTE_PATTERN =
  /^[a-zA-Z0-9._-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?:(?![-/])[a-zA-Z0-9._/-]+$/;

export function isAllowedGitRemoteUrl(location: string): boolean {
  const value = location.trim();
  if (!value || value.length > 1000) return false;
  if (value.startsWith("-") || /[\u0000-\u0020\u007f]/.test(value)) return false;

  if (SCP_GIT_REMOTE_PATTERN.test(value)) {
    return !value.includes("..");
  }

  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" &&
      parsed.protocol !== "http:" &&
      parsed.protocol !== "ssh:"
    ) {
      return false;
    }
    if (!parsed.hostname || parsed.hostname.startsWith("-")) return false;
    return parsed.pathname.length > 1 && !parsed.pathname.includes("..");
  } catch {
    return false;
  }
}

export function isValidGitBranchName(branch: string): boolean {
  const value = branch.trim();
  if (!value || value.length > 200) return false;
  if (
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.startsWith(".") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock")
  ) {
    return false;
  }
  if (
    value.includes("..") ||
    value.includes("@{") ||
    value.includes("//") ||
    /[\u0000-\u0020\u007f~^:?*[\\]/.test(value)
  ) {
    return false;
  }
  return true;
}

export function inferResourceSourceType(location: string): ResourceSourceType {
  const value = location.trim();
  return isAllowedGitRemoteUrl(value) ? "GIT_URL" : "LOCAL_PATH";
}

export function inferResourceName(location: string): string {
  const value = location.trim().replace(/[\\/]+$/, "");
  return (value.split(/[\\/:]/).pop() ?? value).replace(/\.git$/i, "") || "resource";
}