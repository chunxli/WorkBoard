import { describe, expect, it } from "vitest";
import {
  adaptContextTierForModel,
  adaptReasoningEffortForModel,
  buildModelCatalog,
  modelOptionsForSelection,
  stepDownReasoningEffort,
  unverifiedModelCatalog,
} from "./copilot-model-catalog";

describe("account model availability", () => {
  it("disables unsupported account entries and explicit policy restrictions, not listed models without policy", () => {
    const catalog = buildModelCatalog(["auto", "missing", "enabled", "disabled", "unconfigured"], [
      { id: "auto" }, { id: "enabled", policy: { state: "enabled" } },
      { id: "disabled", policy: { state: "disabled" } },
      { id: "unconfigured", policy: { state: "unconfigured" } }, { id: "service-only" },
    ]);
    expect(catalog.models).toEqual(["enabled", "service-only"]);
    expect(catalog.modelOptions).toHaveLength(5);
    expect(catalog.modelOptions.filter((model) => model.availability === "unavailable").map((model) => model.id))
      .toEqual(["missing", "disabled", "unconfigured"]);
    expect(catalog.verified).toBe(true);
    expect(catalog.checkedAt).not.toBeNull();
  });

  it("retains all choices as unverified when availability lookup fails", () => {
    const catalog = buildModelCatalog(["model-a", "model-b"], null);
    expect(catalog.models).toEqual(["model-a", "model-b"]);
    expect(catalog.modelOptions.every((model) => model.availability === "unverified")).toBe(true);
    expect(catalog.verified).toBe(false);
    expect(catalog.checkedAt).toBeNull();
    expect(unverifiedModelCatalog(buildModelCatalog(["model-a"], [])).models).toEqual(["model-a"]);
  });

  it("preserves a saved unavailable or not-yet-verified value without changing Auto semantics", () => {
    const verified = buildModelCatalog(["available"], [{ id: "available" }]);
    expect(modelOptionsForSelection(verified, "saved-missing")[0]).toMatchObject({ id: "saved-missing", availability: "unavailable" });
    expect(modelOptionsForSelection(null, "saved-missing")[0]).toMatchObject({ id: "saved-missing", availability: "unverified" });
    expect(modelOptionsForSelection(verified, "auto")[0]).toMatchObject({ id: "auto", availability: "available" });
    expect(modelOptionsForSelection(verified, "")).toEqual(verified.modelOptions);
  });

  it("extracts per-model reasoning effort & long_context capabilities and adapts unsupported values downward", () => {
    const catalog = buildModelCatalog(["gpt-6.2-sol", "gemini-4-carbon", "gpt-5.3-codex", "no-reasoning"], [
      {
        id: "gpt-6.2-sol",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
        billing: { tokenPrices: { longContext: { maxPromptTokens: 1050000 } } },
      },
      {
        id: "gemini-4-carbon",
        supportedReasoningEfforts: ["low", "medium", "high"],
        billing: { tokenPrices: { longContext: { maxPromptTokens: 936000 } } },
      },
      {
        id: "gpt-5.3-codex",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        billing: { tokenPrices: {} },
      },
      {
        id: "no-reasoning",
        capabilities: { supports: { reasoningEffort: false } },
        billing: { tokenPrices: {} },
      },
    ]);

    expect(adaptReasoningEffortForModel(catalog, "gpt-6.2-sol", "max")).toEqual({
      effort: "max",
      adjusted: false,
      reason: null,
    });
    expect(adaptReasoningEffortForModel(catalog, "gemini-4-carbon", "max")).toMatchObject({
      effort: "high",
      adjusted: true,
    });
    expect(adaptReasoningEffortForModel(catalog, "gpt-5.3-codex", "max")).toMatchObject({
      effort: "xhigh",
      adjusted: true,
    });
    expect(adaptReasoningEffortForModel(catalog, "gemini-4-carbon", "none")).toMatchObject({
      effort: "low",
      adjusted: true,
    });
    expect(adaptReasoningEffortForModel(catalog, "no-reasoning", "high")).toMatchObject({
      effort: "",
      adjusted: true,
    });

    expect(adaptContextTierForModel(catalog, "gemini-4-carbon", "long_context")).toEqual({
      contextTier: "long_context",
      adjusted: false,
      reason: null,
    });
    expect(adaptContextTierForModel(catalog, "gpt-5.3-codex", "long_context")).toMatchObject({
      contextTier: "",
      adjusted: true,
    });

    expect(stepDownReasoningEffort("max")).toBe("high");
    expect(stepDownReasoningEffort("xhigh")).toBe("high");
    expect(stepDownReasoningEffort("high")).toBe("medium");
    expect(stepDownReasoningEffort("low")).toBeNull();
  });
});
