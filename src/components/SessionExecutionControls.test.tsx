import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SessionExecutionControls, {
  computeSessionControlsFloatingStyle,
} from "@/components/SessionExecutionControls";
import {
  formatSessionSettingsLabel,
  normalizeSessionExecutionSettings,
  type SessionExecutionSettings,
} from "@/lib/session-execution-settings";

describe("SessionExecutionControls", () => {
  const baseline: SessionExecutionSettings = {
    model: "claude-opus-4.6",
    fallbackModel: null,
    contextTier: null,
    reasoningEffort: "high",
    agent: null,
  };

  it("renders the compact session bar switcher with current model and think effort, and shows Reset when modified", () => {
    const unmodified = renderToStaticMarkup(
      <SessionExecutionControls
        variant="bar"
        engine="CLI"
        baseline={baseline}
        value={baseline}
        onChange={() => {}}
        onReset={() => {}}
      />,
    );
    expect(unmodified).toContain("claude-opus-4.6 · high");
    expect(unmodified).toContain('aria-haspopup="dialog"');
    expect(unmodified).not.toContain('aria-label="Reset session settings"');

    const modified = renderToStaticMarkup(
      <SessionExecutionControls
        variant="bar"
        engine="CLI"
        baseline={baseline}
        value={{
          ...baseline,
          model: "gpt-5.4",
          reasoningEffort: "xhigh",
          contextTier: "long_context",
          agent: "reviewer",
        }}
        onChange={() => {}}
        onReset={() => {}}
      />,
    );
    expect(modified).toContain("gpt-5.4 · xhigh · long_context · @reviewer");
    expect(modified).toContain('aria-label="Reset session settings"');
  });

  it("renders the paired lane switcher chip with Auto label and modified indicator", () => {
    const autoBase = normalizeSessionExecutionSettings(null);
    const markup = renderToStaticMarkup(
      <SessionExecutionControls
        variant="lane"
        engine="CASEIQ"
        sessionLabel="CaseIQ"
        baseline={autoBase}
        value={{ ...autoBase, model: "claude-sonnet-4.6", reasoningEffort: "medium" }}
        onChange={() => {}}
        onReset={() => {}}
      />,
    );
    expect(markup).toContain("work-paired-model-chip");
    expect(markup).toContain("is-modified");
    expect(markup).toContain("claude-sonnet-4.6 · medium");
    expect(markup).toContain("Switch CaseIQ model");
  });

  it("formats SDK summaries without CLI-only agent suffix and opens upward/downward within viewport bounds", () => {
    expect(
      formatSessionSettingsLabel(
        {
          model: "gpt-5.4",
          fallbackModel: null,
          contextTier: "long_context",
          reasoningEffort: "high",
          agent: "ignored-in-sdk",
        },
        "SDK",
      ),
    ).toBe("gpt-5.4 · high · long_context");

    const barStyle = computeSessionControlsFloatingStyle(
      { top: 700, bottom: 728, left: 900, right: 1120 },
      1280,
      800,
      "up",
    );
    expect(barStyle.position).toBe("fixed");
    expect(barStyle.bottom).toBeDefined();

    const laneStyle = computeSessionControlsFloatingStyle(
      { top: 80, bottom: 104, left: 100, right: 240 },
      1280,
      800,
      "down",
    );
    expect(laneStyle.position).toBe("fixed");
    expect(laneStyle.top).toBeDefined();
  });
});

