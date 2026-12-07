import { z } from "zod";

export interface ModelPricingRate {
  inputPer1MTokensUsd: number;
  outputPer1MTokensUsd: number;
  sourceLabel: string;
}

const PricingRateInputSchema = z.object({
  inputPer1MTokensUsd: z.number().nonnegative(),
  outputPer1MTokensUsd: z.number().nonnegative(),
  sourceLabel: z.string().min(1).optional(),
});

const PricingOverrideMapSchema = z.record(z.string().min(1), PricingRateInputSchema);

/**
 * Default configurable Gemini pricing table (USD per 1M tokens).
 * Operators can override or extend any model via `GEMINI_PRICING_JSON` without code changes.
 */
export const DEFAULT_GEMINI_PRICING: Record<string, ModelPricingRate> = {
  "gemini-3.5-flash-lite": {
    inputPer1MTokensUsd: 0.3,
    outputPer1MTokensUsd: 2.5,
    sourceLabel: "google-gemini-pricing-2026-12-05 (ai.google.dev/gemini-api/docs/pricing)",
  },
  "gemini-2.5-flash": {
    inputPer1MTokensUsd: 0.3,
    outputPer1MTokensUsd: 2.5,
    sourceLabel: "configured-default-gemini-2.5-flash",
  },
  "gemini-2.5-flash-lite": {
    inputPer1MTokensUsd: 0.1,
    outputPer1MTokensUsd: 0.4,
    sourceLabel: "configured-default-gemini-2.5-flash-lite",
  },
  "gemini-2.5-pro": {
    inputPer1MTokensUsd: 1.25,
    outputPer1MTokensUsd: 10.0,
    sourceLabel: "configured-default-gemini-2.5-pro",
  },
};

export function parseCustomModelPricing(rawJson: string): Record<string, ModelPricingRate> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch {
    throw new Error("Invalid environment configuration: GEMINI_PRICING_JSON must be valid JSON");
  }

  const parsed = PricingOverrideMapSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new Error(
      "Invalid environment configuration: GEMINI_PRICING_JSON must map model names to { inputPer1MTokensUsd, outputPer1MTokensUsd }",
    );
  }

  const out: Record<string, ModelPricingRate> = {};
  for (const [model, rate] of Object.entries(parsed.data)) {
    out[model] = {
      inputPer1MTokensUsd: rate.inputPer1MTokensUsd,
      outputPer1MTokensUsd: rate.outputPer1MTokensUsd,
      sourceLabel: rate.sourceLabel ?? "env-override",
    };
  }
  return out;
}

export function resolveModelPricing(
  modelName: string,
  overrides: Record<string, ModelPricingRate> = {},
): ModelPricingRate | null {
  const exactOverride = overrides[modelName];
  if (exactOverride) return exactOverride;
  const exactDefault = DEFAULT_GEMINI_PRICING[modelName];
  if (exactDefault) return exactDefault;

  // Match versioned variants such as gemini-2.5-flash-001 if explicitly configured as base prefix
  for (const [key, rate] of Object.entries({ ...DEFAULT_GEMINI_PRICING, ...overrides })) {
    if (modelName.startsWith(`${key}-`)) {
      return rate;
    }
  }
  return null;
}

export function estimateTokenCountFromText(text: string): number {
  const normalized = text.trim();
  if (!normalized) return 0;
  // Conservative ~4 chars/token approximation used strictly for pre-flight budget & fallback estimation
  return Math.ceil(normalized.length / 4);
}

export function computeEstimatedCostUsd(input: {
  modelName: string;
  inputTokens: number | null;
  outputTokens: number | null;
  pricingOverrides?: Record<string, ModelPricingRate>;
}): { estimatedCostUsd: string | null; pricingConfigured: boolean } {
  const rate = resolveModelPricing(input.modelName, input.pricingOverrides);
  if (!rate) {
    return { estimatedCostUsd: null, pricingConfigured: false };
  }
  if (input.inputTokens === null && input.outputTokens === null) {
    return { estimatedCostUsd: null, pricingConfigured: true };
  }

  const inTokens = input.inputTokens ?? 0;
  const outTokens = input.outputTokens ?? 0;
  const usd =
    (inTokens / 1_000_000) * rate.inputPer1MTokensUsd +
    (outTokens / 1_000_000) * rate.outputPer1MTokensUsd;

  return {
    estimatedCostUsd: usd.toFixed(6),
    pricingConfigured: true,
  };
}
