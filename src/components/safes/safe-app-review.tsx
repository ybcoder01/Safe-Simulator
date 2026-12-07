"use client";

import SafeAppsSDK from "@safe-global/safe-apps-sdk";
import { Core } from "@walletconnect/core";
import { buildApprovedNamespaces, getSdkError } from "@walletconnect/utils";
import { WalletKit } from "@reown/walletkit";
import Link from "next/link";
import { parseUnits } from "viem";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { EvidenceFindings } from "@/components/shared/evidence-findings";
import styles from "./safe-app-review.module.css";
import type { ManualSimulationView } from "@/lib/api/manual-simulation";
import {
  formatPublicSummaryError,
  type PublicSummaryError,
} from "@/lib/api/summary-error";
import { findingReviewSummary } from "@/lib/finding-guidance";
import {
  executionPayloadFromSafeAppsDetails,
  executionPayloadMatchesReviewedIntent,
  verifySafeTransactionHash,
} from "@/lib/api/transaction-integrity";
import {
  normalizeWalletConnectPairingUri,
  walletConnectPairingFailureMessage,
} from "@/lib/walletconnect-pairing";
import {
  selectWalletConnectSession,
  walletConnectSessionStorageKey,
} from "@/lib/walletconnect-session";

interface SafeContext {
  readonly address: string;
  readonly chainId: number;
  readonly owners: readonly string[];
  readonly threshold: number;
}

interface ApiResponse {
  readonly data?: ManualSimulationView;
  readonly error?: { readonly message?: string };
}

interface AiSummary {
  readonly headline: string;
  readonly plainLanguage: string;
  readonly stance: "avoid" | "manual-review" | "appears-consistent";
  readonly keyActions: readonly string[];
  readonly risks: readonly string[];
  readonly checksBeforeSigning: readonly string[];
  readonly limitations: readonly string[];
}

interface SummaryApiResponse {
  readonly data?: {
    readonly model: string;
    readonly summary: AiSummary;
  };
  readonly error?: PublicSummaryError;
}

interface CapturedTransaction {
  readonly to: string;
  readonly value: string;
  readonly data: string;
}

interface PendingWalletRequest {
  readonly topic: string;
  readonly id: number;
  readonly chainId: string;
  readonly transaction: CapturedTransaction;
}

interface ConnectedDapp {
  readonly topic: string;
  readonly name: string;
  readonly url?: string;
  readonly icon?: string;
}

type ProposalIntegrityState =
  | { readonly status: "verifying"; readonly safeTxHash: string }
  | {
      readonly status: "verified";
      readonly safeTxHash: string;
      readonly signaturesCollected: number;
      readonly signaturesRequired: number;
    }
  | {
      readonly status: "mismatch";
      readonly safeTxHash: string;
      readonly reason: string;
    }
  | { readonly status: "unavailable"; readonly safeTxHash: string };

const SAFE_CONTEXT_TIMEOUT_MS = 8_000;
const WALLETCONNECT_HANDSHAKE_TIMEOUT_MS = 20_000;
const REOWN_PROJECT_ID = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID;
// This wallet gateway receives the request but never signs or broadcasts it.
// eslint-disable-next-line safety/read-only-boundary
const SUPPORTED_METHODS = ["eth_sendTransaction"] as const;
const SUPPORTED_EVENTS = ["accountsChanged", "chainChanged"] as const;

let walletKitPromise: ReturnType<typeof WalletKit.init> | null = null;

function shorten(value: string) {
  return value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
}

function lastProposalStorageKey(
  safe: Pick<SafeContext, "address" | "chainId">,
) {
  return `safe-inspector:last-proposal:${safe.chainId}:${safe.address.toLowerCase()}`;
}

function storedSafeTxHash(value: string | null) {
  return value && /^0x[a-fA-F0-9]{64}$/.test(value) ? value : null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(
        () => reject(new Error("Safe did not provide an account context.")),
        timeoutMs,
      );
    }),
  ]);
}

function nativeSymbol(chainId: number) {
  return chainId === 1 ? "ETH" : chainId === 50 ? "XDC" : "native token";
}

async function verifyHandedOffProposal(
  sdk: SafeAppsSDK,
  safe: SafeContext,
  request: ManualSimulationView["request"],
  safeTxHash: string,
): Promise<ProposalIntegrityState> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const details = await sdk.txs.getBySafeTxHash(safeTxHash);
      const execution = details.detailedExecutionInfo;
      const payload = executionPayloadFromSafeAppsDetails(
        details,
        safe.chainId,
      );
      if (!payload) {
        return { status: "unavailable", safeTxHash };
      }

      const hash = verifySafeTransactionHash(
        payload,
        safeTxHash as `0x${string}`,
      );
      if (hash.status !== "verified") {
        return {
          status: "mismatch",
          safeTxHash,
          reason:
            "The proposal fields do not reproduce the Safe transaction hash.",
        };
      }
      if (
        !executionPayloadMatchesReviewedIntent(payload, {
          safe: request.safe,
          to: request.to,
          value: request.value,
          data: request.data,
          operation: "call",
        })
      ) {
        return {
          status: "mismatch",
          safeTxHash,
          reason:
            "The proposal Safe created does not match the target, value, calldata, or operation Inspector reviewed.",
        };
      }
      return {
        status: "verified",
        safeTxHash,
        signaturesCollected:
          execution && "confirmations" in execution
            ? execution.confirmations.length
            : 0,
        signaturesRequired:
          execution && "confirmationsRequired" in execution
            ? execution.confirmationsRequired
            : safe.threshold,
      };
    } catch {
      if (attempt < 4) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      }
    }
  }

  return { status: "unavailable", safeTxHash };
}

function getWalletKit() {
  if (!REOWN_PROJECT_ID) {
    throw new Error(
      "WalletConnect is not configured for this Preview deployment.",
    );
  }
  walletKitPromise ??= WalletKit.init({
    core: new Core({
      projectId: REOWN_PROJECT_ID,
      customStoragePrefix: "safe-inspector-preview-v1",
    }) as Parameters<typeof WalletKit.init>[0]["core"],
    name: "safe-inspector-preview",
    metadata: {
      name: "Safe Inspector",
      description: "Review transactions before opening Safe confirmation.",
      url: window.location.origin,
      icons: [`${window.location.origin}/icon.png`],
    },
  });
  return walletKitPromise;
}

function parseCapturedTransaction(value: unknown): CapturedTransaction {
  if (!value || typeof value !== "object") {
    throw new Error("The connected app sent an invalid transaction.");
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.to !== "string" ||
    !/^0x[a-fA-F0-9]{40}$/.test(candidate.to)
  ) {
    throw new Error(
      "The connected app did not provide a valid target address.",
    );
  }
  const rawValue =
    typeof candidate.value === "string" && candidate.value.length > 0
      ? candidate.value
      : "0x0";
  let normalizedValue: string;
  try {
    normalizedValue = BigInt(rawValue).toString();
  } catch {
    throw new Error("The connected app provided an invalid native value.");
  }
  const data =
    typeof candidate.data === "string" && candidate.data.length > 0
      ? candidate.data
      : "0x";
  if (!/^0x(?:[a-fA-F0-9]{2})*$/.test(data)) {
    throw new Error("The connected app provided invalid calldata.");
  }
  return {
    to: candidate.to,
    value: normalizedValue,
    data,
  };
}

function jsonRpcResult(id: number, result: unknown) {
  return { id, jsonrpc: "2.0" as const, result };
}

function jsonRpcError(id: number, message: string) {
  return {
    id,
    jsonrpc: "2.0" as const,
    error: { code: 5000, message },
  };
}

function dappFromSession(session: {
  readonly topic: string;
  readonly peer?: {
    readonly metadata?: {
      readonly name?: string;
      readonly url?: string;
      readonly icons?: readonly string[];
    };
  };
}): ConnectedDapp {
  const metadata = session.peer?.metadata;
  return {
    topic: session.topic,
    name: metadata?.name ?? "Connected dApp",
    ...(metadata?.url ? { url: metadata.url } : {}),
    ...(metadata?.icons?.[0] ? { icon: metadata.icons[0] } : {}),
  };
}

function findingAddressLabels(
  result: ManualSimulationView,
): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {};

  if (result.target.label) {
    labels[result.request.to.toLowerCase()] = result.target.label;
  }

  for (const protocol of result.protocols) {
    for (const contract of protocol.contracts) {
      labels[contract.address.toLowerCase()] = [
        contract.label,
        protocol.label,
        protocol.reviewed ? "reviewed deployment" : null,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }

  for (const approval of result.approvals) {
    if (approval.token && approval.tokenLabel) {
      labels[approval.token.toLowerCase()] = approval.tokenLabel;
    }
    if (approval.spender && approval.spenderLabel) {
      labels[approval.spender.toLowerCase()] = [
        approval.spenderLabel,
        approval.spenderProtocol,
        approval.spenderReviewed ? "reviewed deployment" : null,
      ]
        .filter(Boolean)
        .join(" · ");
    }
  }

  return labels;
}

export function SafeAppReview() {
  const sdkRef = useRef<SafeAppsSDK | null>(null);
  const walletKitRef = useRef<Awaited<
    ReturnType<typeof WalletKit.init>
  > | null>(null);
  const pendingRequestRef = useRef<PendingWalletRequest | null>(null);
  const activeTopicRef = useRef<string | null>(null);
  const pairingTimeoutRef = useRef<number | null>(null);
  const summaryRequestRef = useRef(0);
  const [safe, setSafe] = useState<SafeContext | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [pairingUri, setPairingUri] = useState("");
  const [pairing, setPairing] = useState(false);
  const [waitingForProposal, setWaitingForProposal] = useState(false);
  const [connectedDapp, setConnectedDapp] = useState<ConnectedDapp | null>(
    null,
  );
  const [waitingForRequest, setWaitingForRequest] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [pendingRequest, setPendingRequest] =
    useState<PendingWalletRequest | null>(null);
  const [to, setTo] = useState("");
  const [nativeValue, setNativeValue] = useState("0");
  const [data, setData] = useState("0x");
  const [result, setResult] = useState<ManualSimulationView | null>(null);
  const [aiSummary, setAiSummary] = useState<AiSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [proposalHash, setProposalHash] = useState<string | null>(null);
  const [proposalIntegrity, setProposalIntegrity] =
    useState<ProposalIntegrityState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resetSummary = useCallback(() => {
    summaryRequestRef.current += 1;
    setAiSummary(null);
    setSummaryError(null);
    setSummaryLoading(false);
  }, []);

  const clearPairingTimeout = useCallback(() => {
    if (pairingTimeoutRef.current !== null) {
      window.clearTimeout(pairingTimeoutRef.current);
      pairingTimeoutRef.current = null;
    }
  }, []);

  const finishPairingAttempt = useCallback(() => {
    clearPairingTimeout();
    setPairing(false);
    setWaitingForProposal(false);
  }, [clearPairingTimeout]);

  useEffect(() => {
    let active = true;
    const sdk = new SafeAppsSDK();
    sdkRef.current = sdk;

    void withTimeout(sdk.safe.getInfo(), SAFE_CONTEXT_TIMEOUT_MS)
      .then((info) => {
        if (!active) return;
        const selectedSafe = {
          address: info.safeAddress,
          chainId: Number(info.chainId),
          owners: info.owners,
          threshold: info.threshold,
        };
        setSafe(selectedSafe);
        setProposalHash(
          storedSafeTxHash(
            window.localStorage.getItem(lastProposalStorageKey(selectedSafe)),
          ),
        );
      })
      .catch((cause) => {
        if (!active) return;
        setContextError(
          cause instanceof Error
            ? cause.message
            : "Open this Preview URL as a Custom App inside Safe Global.",
        );
      });

    return () => {
      active = false;
    };
  }, []);

  const generateSummary = useCallback(
    async (payload: {
      readonly chainId: number;
      readonly safeAddress: string;
      readonly to: string;
      readonly value: string;
      readonly data: string;
    }) => {
      const requestId = summaryRequestRef.current + 1;
      summaryRequestRef.current = requestId;
      setAiSummary(null);
      setSummaryError(null);
      setSummaryLoading(true);

      try {
        const response = await fetch("/api/v1/safe-app/summary", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await response.json()) as SummaryApiResponse;
        if (!response.ok || !body.data?.summary) {
          throw new Error(formatPublicSummaryError(body.error));
        }
        if (summaryRequestRef.current === requestId) {
          setAiSummary(body.data.summary);
        }
      } catch (cause) {
        if (summaryRequestRef.current === requestId) {
          setSummaryError(
            cause instanceof Error
              ? cause.message
              : "The AI explanation is temporarily unavailable.",
          );
        }
      } finally {
        if (summaryRequestRef.current === requestId) {
          setSummaryLoading(false);
        }
      }
    },
    [],
  );

  const analyzeTransaction = useCallback(
    async (
      transaction: CapturedTransaction,
      chainId: number,
      safeAddress: string,
    ) => {
      setReviewing(true);
      setResult(null);
      resetSummary();
      setAcknowledged(false);
      setProposalHash(null);
      setProposalIntegrity(null);
      setError(null);

      try {
        const payload = {
          chainId,
          safeAddress,
          to: transaction.to,
          value: transaction.value,
          data: transaction.data,
        };
        const response = await fetch("/api/v1/safe-app/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = (await response.json()) as ApiResponse;
        if (!response.ok || !body.data) {
          throw new Error(body.error?.message ?? "The draft review failed.");
        }
        setResult(body.data);
        void generateSummary(payload);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "The draft review is temporarily unavailable.",
        );
      } finally {
        setReviewing(false);
      }
    },
    [generateSummary, resetSummary],
  );

  useEffect(() => {
    if (!safe || !REOWN_PROJECT_ID) return;
    let active = true;
    let removeListeners = () => {};

    void getWalletKit()
      .then((initializedKit) => {
        if (!active) return;
        walletKitRef.current = initializedKit;

        const sessionStorageKey = walletConnectSessionStorageKey(safe);
        const persistedTopic = window.localStorage.getItem(sessionStorageKey);
        const session = selectWalletConnectSession(
          Object.values(initializedKit.getActiveSessions()),
          persistedTopic,
          safe,
        );
        if (session) {
          activeTopicRef.current = session.topic;
          window.localStorage.setItem(sessionStorageKey, session.topic);
          setConnectedDapp(dappFromSession(session));
          setWaitingForRequest(true);
        } else {
          activeTopicRef.current = null;
          if (persistedTopic) {
            window.localStorage.removeItem(sessionStorageKey);
          }
        }

        const handleProposal = async (
          proposal: Parameters<
            Parameters<typeof initializedKit.on<"session_proposal">>[1]
          >[0],
        ) => {
          try {
            const chain = `eip155:${safe.chainId}`;
            const account = `${chain}:${safe.address.toLowerCase()}`;
            const namespaces = buildApprovedNamespaces({
              proposal: proposal.params,
              supportedNamespaces: {
                eip155: {
                  chains: [chain],
                  methods: [...SUPPORTED_METHODS],
                  events: [...SUPPORTED_EVENTS],
                  accounts: [account],
                },
              },
            });
            const session = await initializedKit.approveSession({
              id: proposal.id,
              namespaces,
            });
            if (!active) return;
            activeTopicRef.current = session.topic;
            window.localStorage.setItem(sessionStorageKey, session.topic);
            setConnectedDapp(dappFromSession(session));
            setWaitingForRequest(true);
            finishPairingAttempt();
            setPairingUri("");
            setError(null);
          } catch (cause) {
            await initializedKit.rejectSession({
              id: proposal.id,
              reason: getSdkError("USER_REJECTED_METHODS"),
            });
            if (!active) return;
            finishPairingAttempt();
            setError(
              cause instanceof Error
                ? cause.message
                : "The dApp requested unsupported wallet permissions.",
            );
          }
        };

        const handleRequest = async (
          event: Parameters<
            Parameters<typeof initializedKit.on<"session_request">>[1]
          >[0],
        ) => {
          const { topic, params, id } = event;
          if (topic !== activeTopicRef.current) {
            await initializedKit.respondSessionRequest({
              topic,
              response: jsonRpcError(
                id,
                "This transaction belongs to a different dApp session. Reconnect that dApp to Safe Inspector.",
              ),
            });
            return;
          }
          if (pendingRequestRef.current) {
            await initializedKit.respondSessionRequest({
              topic,
              response: jsonRpcError(
                id,
                "Another transaction is already awaiting review.",
              ),
            });
            return;
          }
          try {
            if (params.chainId !== `eip155:${safe.chainId}`) {
              throw new Error("The request targets a different network.");
            }
            if (params.request.method !== SUPPORTED_METHODS[0]) {
              throw new Error("Only transaction requests are supported.");
            }
            const transaction = parseCapturedTransaction(
              Array.isArray(params.request.params)
                ? params.request.params[0]
                : undefined,
            );
            const raw = params.request.params as readonly unknown[];
            const sender =
              raw[0] && typeof raw[0] === "object"
                ? (raw[0] as Record<string, unknown>).from
                : undefined;
            if (
              typeof sender !== "string" ||
              sender.toLowerCase() !== safe.address.toLowerCase()
            ) {
              throw new Error(
                "The transaction sender is not the Safe currently open.",
              );
            }
            const request = {
              topic,
              id,
              chainId: params.chainId,
              transaction,
            };
            pendingRequestRef.current = request;
            if (!active) return;
            setPendingRequest(request);
            setWaitingForRequest(false);
            await analyzeTransaction(transaction, safe.chainId, safe.address);
          } catch (cause) {
            const message =
              cause instanceof Error
                ? cause.message
                : "The wallet request could not be reviewed.";
            await initializedKit.respondSessionRequest({
              topic,
              response: jsonRpcError(id, message),
            });
            if (!active) return;
            setError(message);
          }
        };

        const handleDelete = (
          event: Parameters<
            Parameters<typeof initializedKit.on<"session_delete">>[1]
          >[0],
        ) => {
          if (!active || event.topic !== activeTopicRef.current) return;
          activeTopicRef.current = null;
          window.localStorage.removeItem(sessionStorageKey);
          setConnectedDapp(null);
          setWaitingForRequest(false);
          setPendingRequest(null);
          pendingRequestRef.current = null;
          setResult(null);
          resetSummary();
          setAcknowledged(false);
          setProposalHash(null);
          setProposalIntegrity(null);
          setPairingUri("");
          setDisconnecting(false);
        };

        initializedKit.on("session_proposal", handleProposal);
        initializedKit.on("session_request", handleRequest);
        initializedKit.on("session_delete", handleDelete);

        removeListeners = () => {
          initializedKit.off("session_proposal", handleProposal);
          initializedKit.off("session_request", handleRequest);
          initializedKit.off("session_delete", handleDelete);
        };
      })
      .catch((cause) => {
        if (!active) return;
        setError(
          cause instanceof Error
            ? cause.message
            : "WalletConnect could not be initialized.",
        );
      });

    return () => {
      active = false;
      clearPairingTimeout();
      removeListeners();
    };
  }, [
    analyzeTransaction,
    clearPairingTimeout,
    finishPairingAttempt,
    resetSummary,
    safe,
  ]);

  function invalidateReview() {
    setResult(null);
    resetSummary();
    setAcknowledged(false);
    setProposalHash(null);
    setProposalIntegrity(null);
    setError(null);
  }

  async function pairDapp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const kit = walletKitRef.current;
    if (!kit) {
      setError("WalletConnect is not ready yet.");
      return;
    }
    let uri: string;
    try {
      uri = normalizeWalletConnectPairingUri(pairingUri);
    } catch (cause) {
      setError(walletConnectPairingFailureMessage(cause));
      return;
    }

    clearPairingTimeout();
    setPairing(true);
    setWaitingForProposal(false);
    setError(null);
    pairingTimeoutRef.current = window.setTimeout(() => {
      pairingTimeoutRef.current = null;
      setPairing(false);
      setWaitingForProposal(false);
      setPairingUri("");
      setError(
        "The dApp did not complete the WalletConnect handshake. Keep its WalletConnect window open, generate a fresh pairing link, and try again.",
      );
    }, WALLETCONNECT_HANDSHAKE_TIMEOUT_MS);

    try {
      await kit.pair({ uri });
      if (pairingTimeoutRef.current !== null) {
        setWaitingForProposal(true);
      }
    } catch (cause) {
      finishPairingAttempt();
      setPairingUri("");
      setError(walletConnectPairingFailureMessage(cause));
    }
  }

  async function disconnectDapp() {
    const kit = walletKitRef.current;
    if (!kit || !connectedDapp) return;

    setDisconnecting(true);
    setError(null);
    const request = pendingRequestRef.current;

    try {
      if (request?.topic === connectedDapp.topic) {
        try {
          await kit.respondSessionRequest({
            topic: request.topic,
            response: jsonRpcError(
              request.id,
              "The dApp was disconnected before this transaction was approved.",
            ),
          });
        } catch {
          // The peer may already have closed the request or session.
        }
      }

      await kit.disconnectSession({
        topic: connectedDapp.topic,
        reason: getSdkError("USER_DISCONNECTED"),
      });

      activeTopicRef.current = null;
      if (safe) {
        window.localStorage.removeItem(walletConnectSessionStorageKey(safe));
      }
      pendingRequestRef.current = null;
      setPendingRequest(null);
      setConnectedDapp(null);
      setWaitingForRequest(false);
      setResult(null);
      resetSummary();
      setAcknowledged(false);
      setProposalHash(null);
      setProposalIntegrity(null);
      setPairingUri("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The dApp could not be disconnected.",
      );
    } finally {
      setDisconnecting(false);
    }
  }

  async function reviewManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!safe) return;
    try {
      const value = parseUnits(nativeValue.trim() || "0", 18).toString();
      await analyzeTransaction(
        { to: to.trim(), value, data: data.trim() },
        safe.chainId,
        safe.address,
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "The draft review failed.",
      );
    }
  }

  async function rejectPendingRequest() {
    const request = pendingRequestRef.current;
    const kit = walletKitRef.current;
    if (!request || !kit) return;
    await kit.respondSessionRequest({
      topic: request.topic,
      response: jsonRpcError(
        request.id,
        "Transaction rejected by Safe Inspector user.",
      ),
    });
    pendingRequestRef.current = null;
    setPendingRequest(null);
    setResult(null);
    resetSummary();
    setAcknowledged(false);
    setWaitingForRequest(true);
    setError(null);
  }

  async function propose() {
    if (
      !result ||
      !safe ||
      !sdkRef.current ||
      result.verdict.verdict === "flagged"
    ) {
      return;
    }
    if (result.verdict.verdict === "unverified" && !acknowledged) {
      setError("Acknowledge the unresolved checks before continuing to Safe.");
      return;
    }

    setProposing(true);
    setError(null);
    try {
      const response = await sdkRef.current.txs.send({
        txs: [
          {
            to: result.request.to,
            value: result.request.value,
            data: result.request.data,
          },
        ],
      });
      setProposalHash(response.safeTxHash);
      window.localStorage.setItem(
        lastProposalStorageKey(safe),
        response.safeTxHash,
      );
      setProposalIntegrity({
        status: "verifying",
        safeTxHash: response.safeTxHash,
      });

      const integrity = await verifyHandedOffProposal(
        sdkRef.current,
        safe,
        result.request,
        response.safeTxHash,
      );
      setProposalIntegrity(integrity);
      if (integrity.status === "mismatch") {
        setError(
          "Do not sign this proposal. Its Safe transaction identity does not match the transaction Inspector reviewed.",
        );
      }

      const request = pendingRequestRef.current;
      const kit = walletKitRef.current;
      if (request && kit) {
        await kit.respondSessionRequest({
          topic: request.topic,
          response:
            integrity.status === "mismatch"
              ? jsonRpcError(
                  request.id,
                  "Safe transaction identity did not match the Inspector review.",
                )
              : jsonRpcResult(request.id, response.safeTxHash),
        });
        pendingRequestRef.current = null;
        setPendingRequest(null);
        setWaitingForRequest(true);
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Safe did not open the transaction confirmation.",
      );
    } finally {
      setProposing(false);
    }
  }

  if (contextError) {
    return (
      <section className="safe-app-state" role="alert">
        <p className="eyebrow">Review before signing</p>
        <h1>Open Safe Inspector from Safe</h1>
        <p>
          This pre-signature review uses the Safe account currently selected in
          Safe Global. Open Safe Inspector from Safe Apps to continue.
        </p>
        <div className={styles.actions}>
          <a
            className="button"
            href="https://app.safe.global/"
            rel="noreferrer"
            target="_blank"
          >
            Open Safe Global
          </a>
          <Link className="button button-secondary" href="/safes">
            Go to Safe Inspector
          </Link>
        </div>
      </section>
    );
  }

  if (!safe) {
    return (
      <section className="safe-app-state" role="status">
        <p className="eyebrow">Connecting securely</p>
        <h1>Reading the selected Safe…</h1>
      </section>
    );
  }

  const blocked = result?.verdict.verdict === "flagged";
  const needsAcknowledgement = result?.verdict.verdict === "unverified";
  const hasReviewedUnlimitedAllowance =
    result?.verdict.findings.some(
      (finding) =>
        (finding.code === "requested-infinite-allowance" ||
          finding.code === "infinite-allowance") &&
        finding.severity === "warning",
    ) ?? false;
  const decision = result
    ? findingReviewSummary(result.verdict.findings, { executed: false })
    : null;

  return (
    <div className="safe-app-layout">
      <section className="safe-app-context" aria-label="Selected Safe">
        <div>
          <span>Selected Safe</span>
          <strong>{shorten(safe.address)}</strong>
        </div>
        <div>
          <span>Network</span>
          <strong>
            {safe.chainId === 50 ? "XDC Network" : `Chain ${safe.chainId}`}
          </strong>
        </div>
        <div>
          <span>Signing policy</span>
          <strong>
            {safe.threshold} of {safe.owners.length}
          </strong>
        </div>
      </section>

      <section className="safe-app-intro">
        <p className="eyebrow">Review before signing</p>
        <h1>Connect a dApp once</h1>
        <p>
          Choose WalletConnect in the dApp that creates the transaction and
          paste its pairing link here once. Future transaction requests arrive
          with the target, value, and calldata already attached.
        </p>
      </section>

      <section className={styles.gateway} aria-live="polite">
        {connectedDapp ? (
          <div className={styles.connected}>
            <div>
              <span>Connected dApp</span>
              <strong>{connectedDapp.name}</strong>
              {connectedDapp.url ? <small>{connectedDapp.url}</small> : null}
            </div>
            <div className={styles.sessionActions}>
              <span className={styles.live}>
                {waitingForRequest
                  ? "Waiting for a transaction"
                  : "Transaction captured"}
              </span>
              <button
                className="button button-secondary"
                disabled={disconnecting}
                onClick={disconnectDapp}
                type="button"
              >
                {disconnecting ? "Disconnecting…" : "Disconnect dApp"}
              </button>
              <Link
                className="button button-secondary"
                href={`/safe/${safe.chainId}/${safe.address}`}
              >
                Review pending transactions
              </Link>
            </div>
          </div>
        ) : REOWN_PROJECT_ID ? (
          <form className={styles.pairing} onSubmit={pairDapp}>
            <label>
              WalletConnect pairing link
              <input
                autoComplete="off"
                onChange={(event) => setPairingUri(event.target.value)}
                placeholder="wc:…"
                required
                spellCheck={false}
                value={pairingUri}
              />
            </label>
            <button className="button" disabled={pairing} type="submit">
              {waitingForProposal
                ? "Waiting for dApp…"
                : pairing
                  ? "Connecting to relay…"
                  : "Connect dApp"}
            </button>
          </form>
        ) : (
          <div className="safe-app-stop" role="alert">
            <strong>WalletConnect needs one environment setting.</strong>
            <p>
              Add NEXT_PUBLIC_REOWN_PROJECT_ID to the Preview environment, then
              redeploy this branch.
            </p>
          </div>
        )}
        <p className={styles.note}>
          Safe Inspector accepts only <code>eth_sendTransaction</code> for the
          Safe and network shown above. It never receives a private key.
          {connectedDapp ? (
            <>
              {" "}
              After Safe opens its signing screen, reopen Safe Inspector from
              Apps → My custom apps; this dApp connection resumes automatically.
            </>
          ) : null}
        </p>
      </section>

      {reviewing ? (
        <section className="safe-app-state" role="status">
          <p className="eyebrow">Transaction captured</p>
          <h2>Running the security review…</h2>
          <p>Nothing has been sent to Safe for signature yet.</p>
        </section>
      ) : null}

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      {!result && proposalHash ? (
        <section className={styles.resumeCard} aria-live="polite">
          <div>
            <p className="eyebrow">Continue your review</p>
            <h2>Resume the last Safe transaction report</h2>
            <p>
              The transaction reference is preserved for this Safe after a
              refresh or owner-wallet switch. Reopen the report and confirm that
              it says &ldquo;Hash verified&rdquo; before another owner signs.
            </p>
          </div>
          <Link
            className="button"
            href={`/safe/${safe.chainId}/${safe.address}/tx/${proposalHash}`}
          >
            Resume pending transaction report
          </Link>
        </section>
      ) : null}

      {result ? (
        <section className="safe-app-result" aria-live="polite">
          <div className="safe-app-result-heading">
            <div>
              <p className="eyebrow">
                {pendingRequest ? "Transaction received" : "Direct review"}
              </p>
              <h2>{result.verdict.headline}</h2>
            </div>
            <span
              className={`analysis-verdict analysis-verdict-${result.verdict.verdict}`}
            >
              {result.verdict.verdict}
            </span>
          </div>

          {decision ? (
            <div className={`review-guidance review-guidance-${decision.tone}`}>
              <span>Decision</span>
              <div>
                <strong>{decision.title}</strong>
                <p>{decision.detail}</p>
              </div>
            </div>
          ) : null}

          <section
            className={`${styles.integrityCard} ${
              proposalIntegrity?.status === "mismatch"
                ? styles.integrityMismatch
                : proposalIntegrity?.status === "verified"
                  ? styles.integrityVerified
                  : ""
            }`}
            aria-live="polite"
          >
            <div className={styles.integrityHeading}>
              <div>
                <span>Transaction identity</span>
                <h3>Independent Safe hash verification</h3>
              </div>
              <strong>
                {!proposalIntegrity
                  ? "Awaiting Safe hash"
                  : proposalIntegrity.status === "verifying"
                    ? "Safe hash received"
                    : proposalIntegrity.status === "verified"
                      ? "Hash verified"
                      : proposalIntegrity.status === "mismatch"
                        ? "Hash mismatch"
                        : "Awaiting first signature"}
              </strong>
            </div>

            {!proposalIntegrity ? (
              <p>
                Safe has not created the proposal yet. After the draft is handed
                to Safe, Inspector will independently recompute its EIP-712 hash
                and compare the exact target, value, calldata, and operation
                with this review.
              </p>
            ) : proposalIntegrity.status === "verifying" ? (
              <p>
                Safe returned the transaction hash, but the complete published
                proposal is not available yet. After the first owner signs,
                reopen the pending transaction report so Inspector can
                independently recompute and verify the hash.
              </p>
            ) : proposalIntegrity.status === "verified" ? (
              <>
                <p>
                  The proposal hash was independently recomputed and the
                  proposal exactly matches the transaction Inspector reviewed.
                </p>
                <p className={styles.signatureProgress}>
                  {proposalIntegrity.signaturesCollected} of{" "}
                  {proposalIntegrity.signaturesRequired} owner signatures
                  collected. Signature count does not affect hash verification.
                </p>
              </>
            ) : proposalIntegrity.status === "mismatch" ? (
              <p className={styles.integrityAlert}>
                {proposalIntegrity.reason} Do not add another signature.
              </p>
            ) : (
              <p>
                Safe returned the transaction hash, but has not exposed the
                complete published proposal payload yet. This is expected before
                the first owner signature. After that signature, open the
                pending transaction report and confirm that it says &ldquo;Hash
                verified&rdquo; before another owner signs.
              </p>
            )}

            {proposalHash ? (
              <Link
                className={styles.integrityLink}
                href={`/safe/${safe.chainId}/${safe.address}/tx/${proposalHash}`}
              >
                Open the pending transaction report
              </Link>
            ) : null}
          </section>

          <section className={styles.summaryCard} aria-busy={summaryLoading}>
            <div className={styles.summaryHeading}>
              <div>
                <span>Plain-language explanation</span>
                <h3>AI summary</h3>
              </div>
              <span className={styles.advisoryBadge}>Advisory</span>
            </div>

            {summaryLoading ? (
              <p className={styles.summaryStatus} role="status">
                Explaining what this transaction does…
              </p>
            ) : aiSummary ? (
              <div className={styles.summaryBody}>
                <h4>{aiSummary.headline}</h4>
                <p>{aiSummary.plainLanguage}</p>
                {aiSummary.checksBeforeSigning.length > 0 ? (
                  <div className={styles.summaryChecks}>
                    <strong>Before you continue</strong>
                    <ul>
                      {aiSummary.checksBeforeSigning
                        .slice(0, 3)
                        .map((check) => (
                          <li key={check}>{check}</li>
                        ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className={styles.summaryUnavailable} role="status">
                <strong>AI explanation unavailable</strong>
                <p>
                  {summaryError ??
                    "The deterministic security review above is still complete."}
                </p>
                <button
                  className="button button-secondary"
                  onClick={() =>
                    void generateSummary({
                      chainId: safe.chainId,
                      safeAddress: safe.address,
                      to: result.request.to,
                      value: result.request.value,
                      data: result.request.data,
                    })
                  }
                  type="button"
                >
                  Try AI summary again
                </button>
              </div>
            )}

            <p className={styles.summaryAdvisory}>
              AI explains the result but cannot change it. The deterministic
              decision above controls whether this transaction can continue.
            </p>
          </section>

          <details className={styles.technicalDetails}>
            <summary>
              <span>View technical details</span>
              <small>Calldata, calls, approvals, and analysis coverage</small>
            </summary>
            <div className={styles.technicalContent}>
              <div className="simulation-metrics">
                <div>
                  <span>
                    {result.protocols.length === 1 ? "Protocol" : "Protocols"}
                  </span>
                  <strong>
                    {result.protocols.length > 0
                      ? result.protocols
                          .map((protocol) => protocol.label)
                          .join(", ")
                      : (result.target.label ?? shorten(result.request.to))}
                  </strong>
                </div>
                <div>
                  <span>Action</span>
                  <strong>{result.decoded?.method ?? "Raw calldata"}</strong>
                </div>
                <div>
                  <span>Internal calls</span>
                  <strong>{result.execution.internalCallCount}</strong>
                </div>
                <div>
                  <span>Delegate calls</span>
                  <strong>{result.execution.delegateCallCount}</strong>
                </div>
              </div>

              <EvidenceFindings
                addressLabels={findingAddressLabels(result)}
                findings={result.verdict.findings}
                showAddresses
                showRecommendation={false}
              />
            </div>
          </details>

          {blocked ? (
            <div className="safe-app-stop" role="alert">
              <strong>Do not propose this transaction.</strong>
              <p>
                Critical evidence must be resolved before Safe Inspector will
                hand this draft to Safe.
              </p>
              {pendingRequest ? (
                <button
                  className="button button-secondary"
                  onClick={rejectPendingRequest}
                  type="button"
                >
                  Reject dApp request
                </button>
              ) : null}
            </div>
          ) : (
            <div className="safe-app-propose">
              {needsAcknowledgement ? (
                <label className="safe-app-acknowledgement">
                  <input
                    checked={acknowledged}
                    onChange={(event) => setAcknowledged(event.target.checked)}
                    type="checkbox"
                  />
                  <span>
                    {hasReviewedUnlimitedAllowance
                      ? "I understand this grants persistent unlimited token spending access, and I independently confirmed the token, reviewed protocol contract, and intended action."
                      : "I reviewed the unresolved checks and independently confirmed the intended target and recipients."}
                  </span>
                </label>
              ) : null}
              <div className={styles.actions}>
                <button
                  className="button"
                  disabled={
                    proposing || (needsAcknowledgement && !acknowledged)
                  }
                  onClick={propose}
                  type="button"
                >
                  {proposing
                    ? "Opening Safe confirmation…"
                    : "Continue to Safe confirmation"}
                </button>
                {pendingRequest ? (
                  <button
                    className="button button-secondary"
                    disabled={proposing}
                    onClick={rejectPendingRequest}
                    type="button"
                  >
                    Reject request
                  </button>
                ) : null}
              </div>
              <p>
                Safe Inspector does not sign. Safe Global will show the final
                native confirmation and collect owner signatures.
              </p>
            </div>
          )}

          {proposalHash ? (
            <p className="form-status" role="status">
              Draft handed to Safe. Safe transaction:{" "}
              <code>{shorten(proposalHash)}</code>
            </p>
          ) : null}
        </section>
      ) : null}

      <details className={styles.manual}>
        <summary>Advanced: enter transaction details</summary>
        <p>
          Use this fallback only when a transaction source cannot connect
          through WalletConnect.
        </p>
        <form className="safe-app-form" onSubmit={reviewManual}>
          <label>
            Target address
            <input
              autoComplete="off"
              onChange={(event) => {
                setTo(event.target.value);
                invalidateReview();
              }}
              placeholder="0x…"
              required
              spellCheck={false}
              value={to}
            />
          </label>
          <label>
            Native value ({nativeSymbol(safe.chainId)})
            <input
              inputMode="decimal"
              onChange={(event) => {
                setNativeValue(event.target.value);
                invalidateReview();
              }}
              placeholder="0"
              required
              value={nativeValue}
            />
          </label>
          <label>
            Calldata
            <textarea
              onChange={(event) => {
                setData(event.target.value);
                invalidateReview();
              }}
              required
              rows={6}
              spellCheck={false}
              value={data}
            />
          </label>
          <button className="button" disabled={reviewing} type="submit">
            {reviewing ? "Running security review…" : "Review transaction"}
          </button>
        </form>
      </details>
    </div>
  );
}
