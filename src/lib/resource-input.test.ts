import { describe, expect, it } from "vitest";
import {
  inferResourceName,
  inferResourceSourceType,
  isAllowedGitRemoteUrl,
  isValidGitBranchName,
} from "./resource-input";
import { escapeWindowsTerminalArg, isDisallowedUncPath } from "./native-runtime-paths";

describe("Resource input inference", () => {
  it("recognizes local Windows and POSIX paths", () => {
    expect(inferResourceSourceType("C:\\work\\codeboard")).toBe("LOCAL_PATH");
    expect(inferResourceSourceType("/work/codeboard")).toBe("LOCAL_PATH");
    expect(inferResourceName("C:\\work\\codeboard\\")).toBe("codeboard");
  });

  it("recognizes HTTPS and SSH Git locations", () => {
    expect(inferResourceSourceType("https://github.com/acme/app.git")).toBe("GIT_URL");
    expect(inferResourceSourceType("git@github.com:acme/app.git")).toBe("GIT_URL");
    expect(inferResourceName("https://github.com/acme/app.git")).toBe("app");
    expect(inferResourceName("git@github.com:acme/app.git")).toBe("app");
  });

  it("rejects Git option injection, ext:: remotes, file:// URLs, and invalid branch refs", () => {
    expect(isAllowedGitRemoteUrl("--upload-pack=calc.exe")).toBe(false);
    expect(isAllowedGitRemoteUrl("-u./payload.git")).toBe(false);
    expect(isAllowedGitRemoteUrl("ext::sh -c calc% ")).toBe(false);
    expect(isAllowedGitRemoteUrl("file:///C:/repo.git")).toBe(false);
    expect(inferResourceSourceType("-u./payload.git")).toBe("LOCAL_PATH");

    expect(isValidGitBranchName("main")).toBe(true);
    expect(isValidGitBranchName("feature/int-ciq")).toBe(true);
    expect(isValidGitBranchName("--upload-pack=calc")).toBe(false);
    expect(isValidGitBranchName("refs/../head")).toBe(false);
  });

  it("blocks UNC network paths by default and escapes Windows Terminal semicolons", () => {
    expect(isDisallowedUncPath("\\\\evil.example\\share\\folder", {})).toBe(true);
    expect(isDisallowedUncPath("//evil.example/share/folder", {})).toBe(true);
    expect(isDisallowedUncPath("\\\\?\\UNC\\evil.example\\share", {})).toBe(true);
    expect(isDisallowedUncPath("C:\\Users\\demo\\project", {})).toBe(false);
    expect(isDisallowedUncPath("\\\\?\\C:\\Users\\demo\\project", {})).toBe(false);
    expect(isDisallowedUncPath("\\\\corp\\share", { WORKBOARD_ALLOW_UNC_PATHS: "true" })).toBe(false);

    expect(escapeWindowsTerminalArg("C:\\work\\a;powershell -c calc")).toBe(
      "C:\\work\\a\\;powershell -c calc",
    );
    expect(() => escapeWindowsTerminalArg("C:\\work\npayload")).toThrow();
  });
});