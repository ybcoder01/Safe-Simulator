export interface PublicSummaryError {
  readonly code?: string;
  readonly message?: string;
  readonly details?: {
    readonly providerStatus?: number | null;
    readonly stage?: string | null;
  };
}

export function publicSummaryProviderError(input: {
  readonly code: "timeout" | "provider_rejected" | "invalid_response";
  readonly providerStatus: number | null;
  readonly stage: string | null;
}): Required<Pick<PublicSummaryError, "code" | "message" | "details">> {
  const details = {
    providerStatus: input.providerStatus,
    stage: input.stage,
  };

  if (input.code === "timeout") {
    return {
      code: input.code,
      message: "OpenRouter did not answer before the request timed out.",
      details,
    };
  }

  if (input.code === "provider_rejected") {
    const message =
      input.providerStatus === 401 || input.providerStatus === 403
        ? "OpenRouter rejected the configured API key. Check OPENROUTER_API_KEY for this deployment."
        : input.providerStatus === 402
          ? "OpenRouter rejected the request for billing or credit reasons. Check the account and key used by this deployment."
          : input.providerStatus === 429
            ? "OpenRouter rate-limited the request. Try again shortly."
            : input.providerStatus !== null && input.providerStatus >= 500
              ? "OpenRouter is temporarily unavailable. Try again shortly."
              : "OpenRouter rejected the AI summary request.";
    return { code: input.code, message, details };
  }

  const message =
    input.stage === "content"
      ? "OpenRouter returned an incomplete answer twice. Try again."
      : input.stage === "schema" || input.stage === "envelope"
        ? "OpenRouter answered, but its response did not match the required summary format."
        : input.stage === "amount_language"
          ? "The AI answer failed the transaction amount accuracy check."
          : input.stage === "verdict_consistency"
            ? "The AI answer contradicted the deterministic transaction findings and was rejected."
            : "The AI answer failed the required evidence checks.";
  return { code: input.code, message, details };
}

export function formatPublicSummaryError(
  error: PublicSummaryError | undefined,
) {
  const message =
    error?.message?.trim() || "The AI explanation could not be generated.";
  if (!error?.code) return message;

  const diagnostics = [error.code];
  if (error.details?.providerStatus) {
    diagnostics.push(`HTTP ${error.details.providerStatus}`);
  }
  if (error.details?.stage) diagnostics.push(error.details.stage);
  return `${message} (${diagnostics.join(" · ")})`;
}
