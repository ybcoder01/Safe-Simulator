import { describe, expect, it, vi } from "vitest";

import {
  buildManualSimulationSummaryEvidence,
  TRANSACTION_SUMMARY_PROMPT_VERSION,
  requestTransactionSummary,
  sanitizePublicTransactionEvidence,
  TransactionSummaryProviderError,
} from "@/lib/api/transaction-summary";
import type { ManualSimulationView } from "@/lib/api/manual-simulation";

const validSummary = {
  headline: "Review this approval",
  plainLanguage: "The transaction changes a token allowance.",
  stance: "manual-review",
  keyActions: ["Sets an allowance for a spender."],
  risks: ["The spender must be independently confirmed."],
  checksBeforeSigning: ["Confirm the token, amount, and spender."],
  limitations: ["Pending state can change before execution."],
} as const;

const approvalAmountEvidence = {
  deterministicApprovalAmounts: [
    {
      kind: "receipt-proven",
      token: "0xfa2958cb79b0491cc627c1557f441ef849ca8eb1",
      spender: "0x941acf4e2df51bf43c3c4167631dbefa268bc9d7",
      baseUnits: "1000000",
      decimals: 6,
      symbol: "USDC",
      displayAmount: "1",
      displayLabel: "1 USDC",
    },
  ],
} as const;

const clearDeterministicEvidence = {
  deterministicVerdict: {
    verdict: "known",
    findings: [
      {
        code: "partial-analysis-coverage",
        severity: "info",
        title: "Analysis coverage is bounded",
      },
    ],
  },
} as const;

function providerResponse(
  summary: Readonly<Record<string, unknown>>,
): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(summary) } }],
    }),
    { status: 200 },
  );
}

describe("transaction summary privacy and provider boundary", () => {
  it("builds bounded Safe App evidence without raw approval amounts", () => {
    const evidence = buildManualSimulationSummaryEvidence({
      request: {
        safe: "0x0000000000000000000000000000000000000001",
        to: "0x0000000000000000000000000000000000000002",
        value: "0",
        data: "0x095ea7b3",
      },
      target: {
        label: "Fathom Pool",
        verified: true,
        source: "registry",
        implementationChain: [],
      },
      decoded: null,
      protocols: [],
      execution: {
        success: true,
        error: null,
        gasUsed: null,
        blockNumber: null,
        blockHash: null,
        internalCallCount: 0,
        delegateCallCount: 0,
        storageChangeCount: 0,
        namedStorageChangeCount: 0,
        coverage: "complete",
        warnings: [],
      },
      approvals: [
        {
          method: "approve",
          standard: "erc20",
          token: "0x0000000000000000000000000000000000000003",
          tokenLabel: "USDC",
          tokenSymbol: "USDC",
          tokenDecimals: 6,
          spender: "0x0000000000000000000000000000000000000004",
          spenderLabel: "Fathom Pool",
          spenderProtocol: "Fathom",
          spenderReviewed: true,
          amount: "50000",
          infinite: false,
          priorAmount: "0",
          newSpenderAtAnchor: true,
          warning: null,
        },
      ],
      verdict: {
        verdict: "unverified",
        headline: "Review the token approval",
        findings: [],
        coverage: {
          complete: true,
          missing: [],
        },
        trustBoundary: [],
      },
    } as unknown as ManualSimulationView);

    const serialized = JSON.stringify(evidence);
    expect(serialized).toContain("Fathom Pool");
    expect(serialized).toContain("Fathom");
    expect(serialized).not.toContain('"amount"');
    expect(serialized).not.toContain('"priorAmount"');
    expect(evidence.deterministicApprovalAmounts).toEqual([
      expect.objectContaining({
        baseUnits: "50000",
        decimals: 6,
        displayAmount: "0.05",
        displayLabel: "0.05 USDC",
      }),
    ]);
    expect(evidence.decodedCall).toBeNull();
    expect(evidence.evidencePolicy).toMatchObject({
      currentDecodeIsConfirmed: false,
      observedEffectsAreConfirmed: false,
    });
  });

  it("removes signing and profile fields while bounding public values", () => {
    const evidence = sanitizePublicTransactionEvidence({
      calldata: "0x" + "ab".repeat(2_000),
      confirmations: [{ signature: "0xsecret" }],
      profileId: "private",
      nested: {
        cookie: "private",
        publicAddress: "0x0000000000000000000000000000000000000001",
      },
      items: Array.from({ length: 40 }, (_, index) => index),
    });
    const serialized = JSON.stringify(evidence);

    expect(serialized).not.toContain("0xsecret");
    expect(serialized).not.toContain("private");
    expect((evidence.items as readonly number[]).length).toBe(24);
    expect(String(evidence.calldata)).toContain("[truncated]");
  });

  it("requires private routing controls and strict structured output", async () => {
    const fetcher = vi.fn(
      async (_input: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          messages: Array<{ role: string; content: string }>;
          provider: Record<string, unknown>;
          reasoning?: Record<string, unknown>;
          response_format: { type: string; json_schema: { strict: boolean } };
          temperature?: unknown;
          max_tokens?: unknown;
          max_completion_tokens?: unknown;
        };

        expect(body.provider).toEqual({
          data_collection: "deny",
          zdr: true,
          require_parameters: true,
        });
        expect(body.reasoning).toEqual({ effort: "low", exclude: true });
        expect(body.response_format.type).toBe("json_schema");
        expect(body.response_format.json_schema.strict).toBe(true);
        expect(body).not.toHaveProperty("temperature");
        expect(body).not.toHaveProperty("max_tokens");
        expect(body.max_completion_tokens).toBe(1_800);
        expect(body.messages[0]?.content).toContain(
          "Address replacement requires a comparison with an independent expected address",
        );
        expect(body.messages[0]?.content).toContain(
          "the zero address normally means minting or burning",
        );
        expect(body.messages[0]?.content).toContain("Never guess");
        expect(body.messages[0]?.content).toContain(
          "safe-service and signature-database decodes are unverified hints",
        );
        expect(body.messages[0]?.content).toContain(
          "known or trusted means appears-consistent",
        );
        expect(init?.signal).toBeInstanceOf(AbortSignal);

        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(validSummary) } }],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 40,
              total_tokens: 140,
            },
          }),
          { status: 200 },
        );
      },
    );

    const result = await requestTransactionSummary(
      { transaction: { safeTxHash: "0x1" } },
      { apiKey: "test-key", model: "openai/gpt-5.4-mini", fetcher },
    );

    expect(result.summary).toEqual(validSummary);
    expect(result.usage.totalTokens).toBe(140);
    expect(fetcher).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/chat/completions",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("keeps provider rejection diagnostics bounded to the HTTP status", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { message: "untrusted detail" } }),
          { status: 404 },
        ),
    );

    await expect(
      requestTransactionSummary(
        {},
        { apiKey: "test-key", model: "openai/gpt-5.4-mini", fetcher },
      ),
    ).rejects.toMatchObject({
      code: "provider_rejected",
      message: "The summary provider returned HTTP 404.",
      providerStatus: 404,
    } satisfies Partial<TransactionSummaryProviderError>);
  });

  it("rejects provider content outside the required schema", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: JSON.stringify({ headline: "Only" }) } },
            ],
          }),
          { status: 200 },
        ),
    );

    await expect(
      requestTransactionSummary(
        {},
        { apiKey: "test-key", model: "openai/gpt-5.4-mini", fetcher },
      ),
    ).rejects.toMatchObject({
      code: "invalid_response",
      stage: "schema",
    } satisfies Partial<TransactionSummaryProviderError>);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retries malformed output once and accepts the corrected summary", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: "length", message: { content: "" } }],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(providerResponse(validSummary));

    await expect(
      requestTransactionSummary(
        {},
        { apiKey: "test-key", model: "openai/gpt-5.4-mini", fetcher },
      ),
    ).resolves.toMatchObject({ summary: validSummary });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(retryBody.messages[1]?.content).toContain(
      "previous response could not be validated",
    );
  });

  it("accepts text-block content and fenced JSON defensively", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: [
                    {
                      type: "text",
                      text: `\`\`\`json\n${JSON.stringify(validSummary)}\n\`\`\``,
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
    );

    await expect(
      requestTransactionSummary(
        {},
        { apiKey: "test-key", model: "openai/gpt-5.4-mini", fetcher },
      ),
    ).resolves.toMatchObject({ summary: validSummary });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("uses a new prompt version for the consolidated signer verdict", () => {
    expect(TRANSACTION_SUMMARY_PROMPT_VERSION).toBe("transaction-summary-v11");
  });

  it("rejects a manual-review stance when deterministic evidence is clear", async () => {
    const fetcher = vi.fn(async () => providerResponse(validSummary));

    await expect(
      requestTransactionSummary(clearDeterministicEvidence, {
        apiKey: "test-key",
        model: "openai/gpt-5.4-mini",
        fetcher,
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
      stage: "verdict_consistency",
    } satisfies Partial<TransactionSummaryProviderError>);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects invented unresolved-address claims for an informational verdict", async () => {
    const fetcher = vi.fn(async () =>
      providerResponse({
        ...validSummary,
        stance: "appears-consistent",
        plainLanguage:
          "The Fathom call is identified, but one traced address is still unverified.",
      }),
    );

    await expect(
      requestTransactionSummary(clearDeterministicEvidence, {
        apiKey: "test-key",
        model: "openai/gpt-5.4-mini",
        fetcher,
      }),
    ).rejects.toMatchObject({
      stage: "verdict_consistency",
    } satisfies Partial<TransactionSummaryProviderError>);
  });

  it("rejects raw base units mislabeled as whole-token units", async () => {
    const fetcher = vi.fn(async () =>
      providerResponse({
        ...validSummary,
        plainLanguage: "Approves 1,000,000 USDC for the spender.",
      }),
    );

    await expect(
      requestTransactionSummary(approvalAmountEvidence, {
        apiKey: "test-key",
        model: "openai/gpt-5.4-mini",
        fetcher,
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
    } satisfies Partial<TransactionSummaryProviderError>);
  });

  it("rejects an unqualified raw approval amount", async () => {
    const fetcher = vi.fn(async () =>
      providerResponse({
        ...validSummary,
        plainLanguage: "The allowance changed from 0 to 1,000,000.",
      }),
    );

    await expect(
      requestTransactionSummary(approvalAmountEvidence, {
        apiKey: "test-key",
        model: "openai/gpt-5.4-mini",
        fetcher,
      }),
    ).rejects.toMatchObject({
      code: "invalid_response",
    } satisfies Partial<TransactionSummaryProviderError>);
  });

  it("accepts the exact normalized token label without raw-unit output", async () => {
    const summary = {
      ...validSummary,
      plainLanguage: "Approves 1 USDC for the spender.",
    };
    const fetcher = vi.fn(async () => providerResponse(summary));

    await expect(
      requestTransactionSummary(approvalAmountEvidence, {
        apiKey: "test-key",
        model: "openai/gpt-5.4-mini",
        fetcher,
      }),
    ).resolves.toMatchObject({ summary });
  });
});
