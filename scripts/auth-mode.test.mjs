import { describe, expect, it } from "vitest";
import { nextHostnameArgs, resolveRuntimeAuthMode } from "./auth-mode.mjs";

describe("Next.js runtime auth mode", () => {
  it("binds login-free local mode to loopback", () => {
    expect(resolveRuntimeAuthMode({})).toBe("local");
    expect(nextHostnameArgs({})).toEqual(["-H", "127.0.0.1"]);
  });

  it("binds Entra mode to loopback by default and requires HTTPS AUTH_URL for non-loopback bind", () => {
    const environment = {
      AUTH_MICROSOFT_ENTRA_ID_ID: "client-id",
      AUTH_MICROSOFT_ENTRA_ID_SECRET: "client-secret",
    };
    expect(resolveRuntimeAuthMode(environment)).toBe("entra");
    expect(nextHostnameArgs(environment)).toEqual(["-H", "127.0.0.1"]);

    expect(() =>
      nextHostnameArgs({ ...environment, WORKBOARD_BIND_HOST: "0.0.0.0", AUTH_URL: "http://example.com:3100" }),
    ).toThrow("HTTPS AUTH_URL");

    expect(
      nextHostnameArgs({ ...environment, WORKBOARD_BIND_HOST: "0.0.0.0", AUTH_URL: "https://workboard.example.com" }),
    ).toEqual(["-H", "0.0.0.0"]);
  });

  it("rejects partial Entra credentials", () => {
    expect(() =>
      nextHostnameArgs({ AUTH_MICROSOFT_ENTRA_ID_ID: "client-id" }),
    ).toThrow("Set both");
  });
});
