import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectWorkCapabilities,
  parseCatalogSkillMarkdown,
  sanitizeMcpUrl,
  summarizeStdioCommand,
} from "./work-capabilities";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeSkill(skillDir: string, frontmatter: string, body = "Body details") {
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    `---\n${frontmatter.trim()}\n---\n\n${body}\n`,
    "utf8",
  );
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("work capabilities helpers", () => {
  it("strips credentials, query strings, and fragments from MCP URLs", () => {
    expect(
      sanitizeMcpUrl("https://user:super-secret@supportiq.example.test/supportiq/mcp?token=abc#frag"),
    ).toBe("https://supportiq.example.test/supportiq/mcp");
  });

  it("summarizes stdio MCP commands without leaking flags or environment secrets", () => {
    expect(
      summarizeStdioCommand(
        "C:\\Program Files\\nodejs\\node.exe",
        ["C:\\Users\\user\\.copilot\\mcp-bridges\\supportiq-mcp-bridge.mjs", "--api-key=secret"],
        { API_SECRET: "top-secret", SUPPORTIQ_MCP_URL: "https://supportiq.example.test/supportiq/mcp" },
      ),
    ).toEqual({
      transport: "wam-bridge",
      transportLabel: "Windows WAM TSE Bridge",
      targetSummary: "https://supportiq.example.test/supportiq/mcp (via supportiq-mcp-bridge.mjs)",
    });

    const generic = summarizeStdioCommand(
      "npx",
      ["-y", "@modelcontextprotocol/server-memory", "--token=secret-value"],
      { SECRET_TOKEN: "hidden" },
    );
    expect(generic).toEqual({
      transport: "stdio",
      transportLabel: "Local stdio",
      targetSummary: "npx @modelcontextprotocol/server-memory",
    });
    expect(JSON.stringify(generic)).not.toContain("secret");
    expect(JSON.stringify(generic)).not.toContain("hidden");
  });

  it("accepts mixed-case Skill names and rejects template placeholders with spaces", () => {
    expect(
      parseCatalogSkillMarkdown(
        "---\nname: OneNotePilot\ndescription: >\n  Drive OneNote\n  cleanly.\n---\n",
        "OneNotePilot",
      ),
    ).toEqual({
      name: "OneNotePilot",
      description: "Drive OneNote cleanly.",
    });

    expect(
      parseCatalogSkillMarkdown(
        "---\nname: Skill Name\ndescription: Template placeholder\n---\n",
        "_template",
      ),
    ).toBeNull();
  });
});

describe("inspectWorkCapabilities", () => {
  it("discovers Copilot CLI Skills and sanitized MCP servers while honoring disabled entries", async () => {
    const root = await makeTempDir("wb-cap-cli-");
    const workDir = path.join(root, "work");
    const copilotHome = path.join(root, "copilot-home");
    const extraSkillsDir = path.join(root, "SkillsCenter", "skills");
    await mkdir(workDir, { recursive: true });
    await mkdir(copilotHome, { recursive: true });

    await writeSkill(
      path.join(workDir, ".agents", "skills", "prisma-cli"),
      "name: prisma-cli\ndescription: Prisma CLI helper",
    );
    await writeSkill(
      path.join(copilotHome, "skills", "OneNotePilot"),
      "name: OneNotePilot\ndescription: OneNote IPC bridge",
    );
    await writeSkill(
      path.join(extraSkillsDir, "triage-helper"),
      "name: triage-helper\ndescription: Shared triage skill",
    );
    await writeSkill(
      path.join(extraSkillsDir, "_template"),
      "name: Skill Name\ndescription: Ignored template",
    );

    await writeFile(
      path.join(copilotHome, "settings.json"),
      JSON.stringify({
        skillDirectories: [extraSkillsDir, path.join(root, "missing-skills-dir")],
        disabledMcpServers: ["disabled-from-settings"],
        disabledSkills: ["triage-helper"],
      }),
      "utf8",
    );

    await writeFile(
      path.join(copilotHome, "mcp-config.json"),
      JSON.stringify({
        mcpServers: {
          SupportIQ: {
            type: "http",
            url: "https://supportiq.example.test/supportiq/mcp?secret=123",
            headers: { Authorization: "Bearer secret-token" },
          },
          kusto: {
            type: "local",
            command: "kusto-mcp",
            args: ["--secret=do-not-echo"],
            env: { KUSTO_TOKEN: "sensitive-token" },
          },
          "disabled-from-settings": {
            type: "http",
            url: "https://example.com/mcp",
          },
        },
      }),
      "utf8",
    );

    const result = await inspectWorkCapabilities(
      {
        workId: "work-1",
        userId: "user-1",
        directoryPath: workDir,
        workHostname: "local-box",
        defaultEngine: "CLI",
        sessionPair: null,
        runs: [],
      },
      {
        environment: { COPILOT_HOME: copilotHome },
        localHostname: "local-box",
        platform: "win32",
      },
    );

    expect(result.availableOnHost).toBe(true);
    expect(result.activeScopes).toEqual([
      { scope: "COPILOT", label: "Copilot CLI", sessionId: null },
    ]);
    expect(result.skills.map((skill) => ({ name: skill.name, enabled: skill.enabled }))).toEqual([
      { name: "prisma-cli", enabled: true },
      { name: "OneNotePilot", enabled: true },
      { name: "triage-helper", enabled: false },
    ]);
    expect(result.warnings).toEqual([
      "Configured skillDirectory was not found: missing-skills-dir",
    ]);

    const supportIq = result.mcpServers.find((item) => item.name === "SupportIQ");
    expect(supportIq).toMatchObject({
      transport: "wam-bridge",
      transportLabel: "Windows WAM TSE Bridge",
      targetSummary:
        "https://supportiq.example.test/supportiq/mcp (routed via supportiq-mcp-bridge.mjs)",
      enabled: true,
    });
    const disabledMcp = result.mcpServers.find((item) => item.name === "disabled-from-settings");
    expect(disabledMcp?.enabled).toBe(false);
    expect(JSON.stringify(result)).not.toContain("secret-token");
    expect(JSON.stringify(result)).not.toContain("sensitive-token");
    expect(JSON.stringify(result)).not.toContain("do-not-echo");
    expect(JSON.stringify(result)).not.toContain("?secret=123");
  });

  it("merges shared workspace Skills and discovers CaseIQ runtime/pack capabilities in paired Works", async () => {
    const root = await makeTempDir("wb-cap-pair-");
    const workDir = path.join(root, "paired-work");
    const copilotHome = path.join(root, "copilot-home");
    const caseIqRoot = path.join(root, "CaseIQ");
    await mkdir(workDir, { recursive: true });
    await mkdir(copilotHome, { recursive: true });

    await writeSkill(
      path.join(workDir, ".github", "skills", "shared-repo-skill"),
      "name: shared-repo-skill\ndescription: Shared workspace skill",
    );
    await writeSkill(
      path.join(caseIqRoot, "runtime", "skills", "sxg"),
      "name: sxg\ndescription: Core CaseIQ SupportIQ troubleshooting skill",
    );
    await writeSkill(
      path.join(caseIqRoot, "support-packs", "platform", "skills", "triage"),
      "name: triage\ndescription: CaseIQ triage workflow",
    );
    await writeFile(
      path.join(caseIqRoot, "mcp-config.json"),
      JSON.stringify({
        mcpServers: {
          SupportIQ: {
            type: "http",
            url: "https://supportiq.example.test/supportiq/mcp",
          },
        },
      }),
      "utf8",
    );
    await writeFile(
      path.join(caseIqRoot, "support-packs", "platform", ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "conductor-dataverse": {
            type: "local",
            command: "conductor-dataverse",
          },
        },
      }),
      "utf8",
    );

    const result = await inspectWorkCapabilities(
      {
        workId: "work-pair",
        userId: "user-1",
        directoryPath: workDir,
        workHostname: "local-box",
        defaultEngine: "CLI",
        sessionPair: {
          cliSessionId: "11111111-1111-4111-8111-111111111111",
          caseIqSessionId: "22222222-2222-4222-8222-222222222222",
        },
        runs: [],
      },
      {
        environment: { COPILOT_HOME: copilotHome },
        localHostname: "local-box",
        platform: "win32",
        caseIqRoot,
      },
    );

    expect(result.paired).toBe(true);
    expect(result.hasCaseIqMcpConfigTab).toBe(true);
    const sharedSkill = result.skills.find((item) => item.name === "shared-repo-skill");
    expect(sharedSkill?.scopes).toEqual(["COPILOT", "CASEIQ"]);
    expect(result.skills.find((item) => item.name === "sxg")?.scopes).toEqual(["CASEIQ"]);
    expect(result.skills.find((item) => item.name === "triage")?.scopes).toEqual(["CASEIQ"]);

    const dataverse = result.mcpServers.find((item) => item.name === "conductor-dataverse");
    expect(dataverse?.enabled).toBe(false);
    expect(dataverse?.disabledReason).toContain("Disabled by CaseIQ launcher");
  });

  it("refuses to read the wrong machine's files when the Work belongs to another host", async () => {
    const result = await inspectWorkCapabilities(
      {
        workId: "remote-work",
        userId: "user-1",
        directoryPath: "C:\\nonexistent\\remote",
        workHostname: "other-workstation",
        defaultEngine: "CLI",
        sessionPair: null,
        runs: [],
      },
      { localHostname: "this-workstation" },
    );

    expect(result.availableOnHost).toBe(false);
    expect(result.unavailableReason).toContain("other-workstation");
    expect(result.skills).toEqual([]);
    expect(result.mcpServers).toEqual([]);
  });
});
