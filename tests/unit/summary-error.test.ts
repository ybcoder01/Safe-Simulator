import { describe, expect, it } from "vitest";

import {
  formatPublicSummaryError,
  publicSummaryProviderError,
} from "@/lib/api/summary-error";

describe("public AI summary errors", () => {
  it("explains a rejected deployment key without exposing provider content", () => {
    const error = publicSummaryProviderError({
      code: "provider_rejected",
      providerStatus: 401,
      stage: "request",
    });

    expect(formatPublicSummaryError(error)).toBe(
      "OpenRouter rejected the configured API key. Check OPENROUTER_API_KEY for this deployment. (provider_rejected · HTTP 401 · request)",
    );
  });

  it("identifies deterministic evidence validation failures", () => {
    const error = publicSummaryProviderError({
      code: "invalid_response",
      providerStatus: null,
      stage: "verdict_consistency",
    });

    expect(formatPublicSummaryError(error)).toContain(
      "contradicted the deterministic transaction findings",
    );
    expect(formatPublicSummaryError(error)).toContain(
      "invalid_response · verdict_consistency",
    );
  });
});
