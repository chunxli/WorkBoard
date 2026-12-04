import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_EXECUTION_DEFAULTS, newWorkExecutionSettingsValue } from "@/lib/execution-defaults";
import WorkBoard from "./WorkBoard";
import WorkLaunchSessionsEditor from "./WorkLaunchSessionsEditor";

const mocks = vi.hoisted(() => ({
  files: [] as { id: string; file: File; thumbnail: string | null; progress: number }[],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/WorkMessageAttachments", async (original) => ({
  ...await original<typeof import("@/components/WorkMessageAttachments")>(),
  useMessageAttachments: () => ({
    files: mocks.files, add: vi.fn(), remove: vi.fn(), clear: vi.fn(), upload: vi.fn(), error: null,
  }),
}));

beforeEach(() => { mocks.files = []; });
const render = () => renderToStaticMarkup(<WorkBoard
  userId="synthetic-user" works={[]} resources={[]} shortcuts={[]}
  executionDefaults={BUILT_IN_EXECUTION_DEFAULTS} canOpenExplorer
/>);

describe("New Work Prompt attachment controls", () => {
  it.each(["CLI", "SDK"] as const)("offers both runtimes and respects the saved %s creation default", (defaultEngine) => {
    const markup = renderToStaticMarkup(<WorkBoard
      userId="synthetic-user" works={[]} resources={[]} shortcuts={[]}
      executionDefaults={{ ...BUILT_IN_EXECUTION_DEFAULTS, defaultEngine }} canOpenExplorer
    />);
    expect(markup).toContain("Copilot CLI");
    expect(markup).toContain("Copilot SDK");
    expect(markup).toContain(`value="${defaultEngine}" selected=""`);
    expect(markup).not.toContain("Fallback model (CLI)");
  });
  it("offers a multi-file picker, paste/drop guidance and ordered create actions with accented paired launch second from right", () => {
    const markup = render();
    expect(markup).toContain('aria-label="Choose message attachments"');
    expect(markup).toContain('type="file" multiple=""');
    expect(markup).toContain("Add files");
    expect(markup).toContain("Paste images, drop files");
    expect(markup).toContain("Create only");
    expect(markup).toContain("Create &amp; Open Terminal");
    expect(markup).toContain("Create &amp; Run Both (CLI + CaseIQ)");
    expect(markup).toContain("Create &amp; Run");
    expect(markup).toMatch(/<button[^>]*value="create"[^>]*class="[^"]*\border-1\b/);
    expect(markup).toMatch(/<button[^>]*value="terminal"[^>]*class="[^"]*\border-2\b/);
    expect(markup).toMatch(/<button[^>]*value="paired"[^>]*class="[^"]*\bui-paired-button\b[^"]*\border-3\b/);
    expect(markup).toMatch(/<button[^>]*value="run"[^>]*class="[^"]*\border-4\b/);
    expect(markup).toContain("Interactive Terminal receives file paths");
    expect(markup.match(/<textarea[^>]*id="work-prompt"[^>]*>/)?.[0]).toContain("required");
  });

  it("uses a stretchable folder column and omits the redundant display-name field", () => {
    const markup = render();
    expect(markup).toContain("flex min-h-0 min-w-0 flex-col gap-4");
    expect(markup).toContain('aria-label="Root directory folders"');
    expect(markup).not.toContain("max-h-44");
    expect(markup).not.toMatch(/<label[^>]*>\s*Name\s*</);
  });

  it("allows an attachment-only Prompt and keeps selected files visible and removable", () => {
    mocks.files = [{
      id: "synthetic-draft", file: new File(["synthetic evidence"], "evidence.txt"), thumbnail: null, progress: 0,
    }];
    const markup = render();
    expect(markup.match(/<textarea[^>]*id="work-prompt"[^>]*>/)?.[0]).not.toContain("required");
    expect(markup).toContain('aria-label="Attachments to send"');
    expect(markup).toContain("evidence.txt");
    expect(markup).toContain('aria-label="Remove evidence.txt"');
  });
});

describe("Work Card quick renaming", () => {
  const work: ComponentProps<typeof WorkBoard>["works"][number] = {
    id: "synthetic-work",
    name: "Example Work",
    directoryPath: "C:\\work\\example",
    promptFileName: "PROMPT.md",
    status: "REVIEW",
    defaultEngine: "CLI",
    updatedAt: "2026-11-03T00:00:00.000Z",
    updatedAtLabel: "2026/11/3 08:00:00",
    automationCount: 0,
    latestRunStatus: "SUCCESS",
    latestRunId: null,
    latestModels: [],
    latestTokenUsage: null,
    terminalResumeState: "unavailable",
  };

  it("uses the global CaseIQ brand for a Work's default runtime badge", () => {
    const markup = renderToStaticMarkup(<WorkBoard
      userId="synthetic-user" works={[{ ...work, defaultEngine: "CASEIQ" }]} resources={[]} shortcuts={[]}
      executionDefaults={BUILT_IN_EXECUTION_DEFAULTS} canOpenExplorer={false}
    />);
    expect(markup).toContain('class="caseiq-runtime-tag"');
    expect(markup).toContain('title="Default runtime: CaseIQ"');
  });

  it.each([true, false])("offers an accessible rename control with local actions available=%s", (canOpenExplorer) => {
    const markup = renderToStaticMarkup(<WorkBoard
      userId="synthetic-user" works={[work]} resources={[]} shortcuts={[]}
      executionDefaults={BUILT_IN_EXECUTION_DEFAULTS} canOpenExplorer={canOpenExplorer}
    />);
    expect(markup).toContain('aria-label="Rename Example Work"');
    expect(markup).toContain('title="Rename Work"');
    expect(markup).toContain('href="/work/synthetic-work"');
    expect(markup).toContain('aria-label="Open Example Work"');
    expect(markup).toContain('aria-label="Archive Example Work"');
    expect(markup).toContain(work.directoryPath);
    expect(markup).not.toContain('aria-label="Work name"');
  });

  it("bounds cards and wraps long unbroken names instead of growing the mobile grid", () => {
    const name = "W".repeat(200);
    const markup = renderToStaticMarkup(<WorkBoard
      userId="synthetic-user" works={[{ ...work, name }]} resources={[]} shortcuts={[]}
      executionDefaults={BUILT_IN_EXECUTION_DEFAULTS} canOpenExplorer
    />);
    expect(markup).toContain("group relative flex min-h-56 min-w-0 flex-col");
    expect(markup).toContain("line-clamp-2 min-w-0 flex-1 break-words");
    expect(markup).toContain(`aria-label="Rename ${name}"`);
  });

  it("renders multi-session launch controls and enforces the 5-session maximum", () => {
    const defaultBoard = render();
    expect(defaultBoard).toContain("1 / 5");
    expect(defaultBoard).toContain("Add Copilot CLI");
    expect(defaultBoard).toContain("Add CaseIQ");

    const base = newWorkExecutionSettingsValue(BUILT_IN_EXECUTION_DEFAULTS);
    const fiveSessions = [
      { id: "s1", label: "", settings: { ...base, defaultEngine: "CLI" as const, model: "gpt-5.4", reasoningEffort: "high" as const } },
      { id: "s2", label: "", settings: { ...base, defaultEngine: "CLI" as const, model: "claude-sonnet-4" } },
      { id: "s3", label: "", settings: { ...base, defaultEngine: "CASEIQ" as const, model: "claude-opus-4.6" } },
      { id: "s4", label: "", settings: { ...base, defaultEngine: "CASEIQ" as const } },
      { id: "s5", label: "", settings: { ...base, defaultEngine: "CLI" as const } },
    ];
    const editorMarkup = renderToStaticMarkup(
      <WorkLaunchSessionsEditor
        sessions={fiveSessions}
        defaultSettings={base}
        canMultiSession
        disabled={false}
        onChange={() => {}}
      />,
    );
    expect(editorMarkup).toContain("5 / 5");
    expect(editorMarkup).toContain("3 Copilot CLI + 2 CaseIQ");
    expect(editorMarkup).toContain("effort: high");
    expect(editorMarkup).toMatch(/<button[^>]*disabled=""[^>]*>.*Add Copilot CLI/);
    expect(editorMarkup).toMatch(/<button[^>]*disabled=""[^>]*>.*Add CaseIQ/);
    expect(editorMarkup).not.toContain("Copilot SDK");
  });
});
