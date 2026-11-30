import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  filterAvailableMcpServers,
  filterAvailableSkills,
  groupSkillsBySource,
  WorkCapabilitiesView,
} from "./WorkCapabilitiesPanel";
import type { WorkCapabilitiesResponse } from "@/lib/work-capabilities-types";

const sampleData: WorkCapabilitiesResponse = {
  workId: "work-1",
  availableOnHost: true,
  unavailableReason: null,
  paired: true,
  activeScopes: [
    { scope: "COPILOT", label: "Copilot CLI", sessionId: "cli-session" },
    { scope: "CASEIQ", label: "CaseIQ", sessionId: "caseiq-session" },
  ],
  hasCaseIqMcpConfigTab: true,
  skills: [
    {
      id: "project:COPILOT:prisma-cli:0",
      name: "prisma-cli",
      description: "Prisma ORM CLI workflow guide",
      source: "project",
      sourceLabel: "Workspace (.agents/skills)",
      scopes: ["COPILOT", "CASEIQ"],
      locationLabel: ".agents/skills/prisma-cli/SKILL.md",
      enabled: true,
      disabledReason: null,
    },
    {
      id: "caseiq-pack:CASEIQ:triage:1",
      name: "triage",
      description: "CaseIQ support triage skill",
      source: "caseiq-pack",
      sourceLabel: "CaseIQ pack (platform)",
      scopes: ["CASEIQ"],
      locationLabel: "CaseIQ/support-packs/platform/skills/triage/SKILL.md",
      enabled: true,
      disabledReason: null,
    },
  ],
  mcpServers: [
    {
      id: "COPILOT:SupportIQ",
      name: "SupportIQ",
      transport: "wam-bridge",
      transportLabel: "Windows WAM TSE Bridge",
      targetSummary: "https://api.support.microsoft.com/supportiq/mcp (via supportiq-mcp-bridge.mjs)",
      sourceLabel: "Personal (~/.copilot/mcp-config.json)",
      scopes: ["COPILOT"],
      enabled: true,
      disabledReason: null,
      tools: ["*"],
      caseIqApproval: null,
    },
    {
      id: "CASEIQ:SupportIQ",
      name: "SupportIQ",
      transport: "wam-bridge",
      transportLabel: "HTTP / WAM TSE Bridge",
      targetSummary: "https://api.support.microsoft.com/supportiq/mcp (WAM TSE Bridge on task runs)",
      sourceLabel: "CaseIQ session",
      scopes: ["CASEIQ"],
      enabled: true,
      disabledReason: null,
      tools: ["*"],
      caseIqApproval: { mode: "automatic", approvedToolCount: 0 },
    },
  ],
  warnings: [],
};

describe("WorkCapabilitiesPanel", () => {
  it("filters and groups Skills by runtime scope and query", () => {
    expect(filterAvailableSkills(sampleData.skills, "COPILOT", "")).toHaveLength(1);
    expect(filterAvailableSkills(sampleData.skills, "CASEIQ", "")).toHaveLength(2);
    expect(filterAvailableSkills(sampleData.skills, "ALL", "triage")).toEqual([sampleData.skills[1]]);
    expect(groupSkillsBySource(sampleData.skills).map((group) => group.sourceLabel)).toEqual([
      "Workspace (.agents/skills)",
      "CaseIQ pack (platform)",
    ]);
  });

  it("filters MCP servers by runtime scope and query", () => {
    expect(filterAvailableMcpServers(sampleData.mcpServers, "COPILOT", "")).toHaveLength(1);
    expect(filterAvailableMcpServers(sampleData.mcpServers, "ALL", "caseiq session")).toEqual([
      sampleData.mcpServers[1],
    ]);
  });

  it("renders grouped Skills with runtime badges and Follow Up insertion controls", () => {
    const markup = renderToStaticMarkup(
      <WorkCapabilitiesView
        kind="skills"
        data={sampleData}
        loading={false}
        error={null}
        scopeFilter="ALL"
        query=""
        onScopeFilterChange={vi.fn()}
        onQueryChange={vi.fn()}
        onRefresh={vi.fn()}
        onInsertToken={vi.fn()}
      />,
    );

    expect(markup).toContain('aria-label="Available Skills"');
    expect(markup).toContain("2 available");
    expect(markup).toContain('aria-label="Runtime filter"');
    expect(markup).toContain(">/prisma-cli</code>");
    expect(markup).toContain(">/triage</code>");
    expect(markup).toContain("Use in Follow Up");
    expect(markup).toContain("Workspace (.agents/skills)");
    expect(markup).toContain("CaseIQ pack (platform)");
  });

  it("renders MCP servers with WAM bridge status, CaseIQ approval summary, and shortcut to CaseIQ tool approvals", () => {
    const markup = renderToStaticMarkup(
      <WorkCapabilitiesView
        kind="mcp"
        data={sampleData}
        loading={false}
        error={null}
        scopeFilter="ALL"
        query=""
        onScopeFilterChange={vi.fn()}
        onQueryChange={vi.fn()}
        onRefresh={vi.fn()}
        onInsertToken={vi.fn()}
        onOpenCaseIqMcpConfig={vi.fn()}
      />,
    );

    expect(markup).toContain('aria-label="Available MCP servers"');
    expect(markup).toContain("Windows WAM TSE Bridge");
    expect(markup).toContain("CaseIQ auto-approve");
    expect(markup).toContain("CaseIQ tool approvals");
  });
});
