// OpenAI-compatible chat calls, always through receipts. One model is enough: `default` is whatever the
// deployment names in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL, and every capability uses it unless the
// site, an environment variable or the admin's model page picks one of the site's named presets
// (site/models.ts).
import type { z } from "zod";
import type { ModelPreset } from "@gamesnews/contracts/site-config";
import { PRESETS } from "@gamesnews/site/models";
import { config, credential } from "../config.ts";
import { usesHarnessPipeline } from "../editorial/engine.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import {
  assertAccepted, checkAnalysisReceipts, failureKind, logicalKeyFor, ModelOutputError, ModelUnavailableError, paidRequest, ProviderRejectedError, receiptState, rejectReceivedResponse,
  type ReceiptRequest,
} from "./receipts.ts";
import { enterModelCircuit, recordModelHealth, type CircuitPermit } from "./circuit.ts";

export interface ModelSpec extends ModelPreset {
  key: string;
}

function extraFromEnv(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    throw new Error("LLM_EXTRA_JSON must be a JSON object, e.g. {\"enable_thinking\": false}");
  }
}

function reasoningTokensFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error("LLM_REASONING_TOKENS must be a non-negative integer, e.g. 4000");
  return Number(value);
}

export const MODELS: Record<string, ModelSpec> = {
  // Read from the environment at call time.
  default: {
    key: "default", service: "llm", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    get model() { return process.env.LLM_MODEL ?? ""; },
    get extra() { return extraFromEnv(process.env.LLM_EXTRA_JSON); },
    get reasoningTokens() { return reasoningTokensFromEnv(process.env.LLM_REASONING_TOKENS); },
    get jsonMode() { return process.env.LLM_JSON_MODE !== "false"; },
    get vision() { return process.env.LLM_VISION === "true"; },
  },
  // The pack's named presets, each with its own address and key.
  ...Object.fromEntries(Object.entries(PRESETS).map(([key, preset]) => [key, { key, ...preset }])),
};

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatJsonOptions<S extends z.ZodType> {
  model: string;
  /** One independently operated, evaluated backup. Only availability failures switch providers. */
  fallbackModel?: string;
  purpose: string;
  subject: string;
  promptVersion: string;
  system: string;
  user: string | ContentPart[];
  schema: S;
  temperature?: number;
  maxTokens?: number;
  /** Optional minimum reasoning headroom for this call (never lowers the model's configured headroom). */
  minReasoningTokens?: number;
  /** Extra request-body fields merged after the model preset's `extra` (per-call override). */
  extra?: Record<string, unknown>;
  /** Do not add reasoningTokens headroom to max_tokens (used when thinking is disabled per request). */
  omitReasoningHeadroom?: boolean;
  attemptTag?: string;
  timeoutMs?: number;
  /** false: the model answers in its own text format (no JSON mode); `parse` turns it into the schema's input. */
  json?: boolean;
  parse?: (content: string) => unknown;
}

export interface ChatJsonResult<T> {
  data: T;
  receiptId: number;
  reused: boolean;
  model: string;
  usage: Record<string, unknown> | null;
}

export function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) throw new ModelOutputError("No JSON object in model output");
  const body = t.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return JSON.parse(escapeControlCharsInStrings(body));
  }
}

/** Models sometimes emit raw newlines or tabs inside JSON strings (multi-line posts); escape only those. */
export function escapeControlCharsInStrings(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

const CONNECT_FAILURE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED"]);

export function formatConnectFailure(error: unknown): ProviderRejectedError | null {
  const cause = (error as { cause?: unknown } | null)?.cause;
  const causeCode = (cause as { code?: unknown } | null)?.code;
  const selfCode = (error as { code?: unknown } | null)?.code;
  const target = typeof causeCode === "string" && causeCode ? cause : error;
  const code = typeof causeCode === "string" && causeCode ? causeCode : typeof selfCode === "string" ? selfCode : "";
  if (!CONNECT_FAILURE_CODES.has(code)) return null;
  const detail = target instanceof Error ? target.message : typeof (target as { message?: unknown } | null)?.message === "string" ? String((target as { message: unknown }).message) : "";
  return new ProviderRejectedError(`connect failed [${code}]: ${detail || String(error)}`, null, true, false, { cause: target });
}

function mergedExtra(spec: ModelSpec, extra?: Record<string, unknown>): Record<string, unknown> | undefined {
  return spec.extra || extra ? { ...(spec.extra ?? {}), ...(extra ?? {}) } : undefined;
}

/** Per-request `thinking: {type:"disabled"}` (or equivalent `reasoning_effort:"none"`). */
export function thinkingDisabled(extra: Record<string, unknown> | undefined): boolean {
  if (!extra) return false;
  const thinking = extra.thinking;
  return (!!thinking && typeof thinking === "object" && (thinking as { type?: unknown }).type === "disabled") || extra.reasoning_effort === "none";
}

function requestFor<S extends z.ZodType>(opts: ChatJsonOptions<S>, spec: ModelSpec) {
  const temperature = opts.temperature ?? 0.2;
  const extra = mergedExtra(spec, opts.extra);
  // Never below 512: a smaller cap cut short structured answers down to an empty response (production, 2026-06-19).
  const maxTokens = Math.max(opts.maxTokens ?? 1500, 512)
    + (opts.omitReasoningHeadroom ? 0 : Math.max(spec.reasoningTokens ?? 0, opts.minReasoningTokens ?? 0));
  const userText = typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user);
  const request: ReceiptRequest = {
    service: spec.service, model: spec.model, purpose: opts.purpose, subject: opts.subject,
    identity: { model: spec.model, promptVersion: opts.promptVersion, system: sha256(opts.system), user: sha256(userText), temperature, maxTokens, extra: extra ?? null },
    requestSummary: { promptVersion: opts.promptVersion, systemHash: sha256(opts.system), userHash: sha256(userText), userChars: userText.length, temperature, maxTokens },
    attemptTag: opts.attemptTag,
  };
  return { request, temperature, maxTokens, userText };
}

/** Look up exactly the requests chatOnce would reserve, without reserving a budget slot. */
export function checkSavedAnalysis(subject: string, steps: ChatJsonOptions<z.ZodType>[], onAnswer?: (id: number) => void) {
  const keys = steps.map(step => logicalKeyFor(requestFor(step, MODELS[step.model]!).request));
  return checkAnalysisReceipts(subject, keys, onAnswer);
}

/** A call without a backup waits this long for its answer. */
const TIMEOUT_MS = 120_000;
/**
 * A call with an evaluated backup gives up sooner: the backup takes over at once, and the primary's
 * receipt stays unknown (it may be billed as well). On the steps that have a backup, 6 of about 14,000
 * answers took longer than this (99.9% came within it, the slowest in 77 s), while in an outage every
 * call held its work for the full wait before failing.
 */
const FAILOVER_TIMEOUT_MS = 30_000;

/**
 * With a backup (fallbackModel: editorial/models.ts picks one at another provider), a primary whose
 * outcome is unknown, or that the provider turns away for now, is continued by the backup at once:
 * besides the one release in operations/recover.ts, the other place where an unknown outcome is
 * followed by a second paid request.
 */
/** Receipt purposes permitted through chatTurn when GAMESNEWS_PIPELINE_ENGINE=harness. */
export const HARNESS_TURN_PURPOSES: ReadonlySet<string> = new Set([
  "harness_turn",
  "harness_group",
  "harness_digest",
  "harness_report",
]);

/** Evaluation-only chatTurn purposes permitted when GAMESNEWS_PIPELINE_ENGINE=harness (isolated from prod stats). */
export const HARNESS_EVAL_PURPOSES: ReadonlySet<string> = new Set([
  "eval_harness_selection",
]);

/** Module background-job chatTurn purposes permitted when GAMESNEWS_PIPELINE_ENGINE=harness. */
export const HARNESS_MODULE_PURPOSES: ReadonlySet<string> = new Set([
  "release_summary_translate",
]);

export class HarnessNonTurnCallError extends Error {
  constructor(purpose: string) {
    super(`GAMESNEWS_PIPELINE_ENGINE=harness forbids non-harness model call (purpose=${purpose})`);
  }
}

export async function chatJson<S extends z.ZodType>(opts: ChatJsonOptions<S>): Promise<ChatJsonResult<z.infer<S>>> {
  if (usesHarnessPipeline()) throw new HarnessNonTurnCallError(opts.purpose);
  if (!opts.fallbackModel) return chatOnce(opts);
  const backupOpts = { ...opts, model: opts.fallbackModel };
  const fallbackFor = logicalKeyFor(requestFor(opts, MODELS[opts.model]!).request);
  const saved = await receiptState(requestFor(backupOpts, MODELS[opts.fallbackModel]!).request);
  // Finish an existing backup attempt before choosing a provider again, even after recovery/restart.
  if (saved && saved !== "failed") return chatOnce(backupOpts, true, fallbackFor);
  try {
    return await chatOnce(opts, true);
  } catch (error) {
    const kind = failureKind(error);
    if (kind !== "unknown" && kind !== "outage") throw error;
    return chatOnce(backupOpts, true, fallbackFor);
  }
}

async function chatOnce<S extends z.ZodType>(opts: ChatJsonOptions<S>, circuit = false, fallbackFor?: string): Promise<ChatJsonResult<z.infer<S>>> {
  const spec = MODELS[opts.model];
  if (!spec) throw new Error(`Unknown model ${opts.model}`);
  if (!config.modelCallsEnabled) throw new ModelUnavailableError("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const baseUrl = credential("models", spec.baseUrlEnv);
  const apiKey = credential("models", spec.apiKeyEnv);
  if (!baseUrl || !apiKey || !spec.model) throw new ModelUnavailableError(`Model ${opts.model} is not configured (${spec.baseUrlEnv}, ${spec.apiKeyEnv}${spec.key === "default" ? ", LLM_MODEL" : ""})`);

  const { request, temperature, maxTokens, userText } = requestFor(opts, spec);
  const timeoutMs = opts.timeoutMs ?? (circuit ? FAILOVER_TIMEOUT_MS : TIMEOUT_MS);
  let permit: CircuitPermit;
  const body: Record<string, unknown> = {
    model: spec.model,
    messages: [
      // A prompt given as one user message (the title/summary prompts) has no system message.
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      // Multimodal parts go through as parts; plain objects are sent as JSON text.
      { role: "user", content: typeof opts.user === "string" || Array.isArray(opts.user) ? opts.user : userText },
    ],
    temperature,
    max_tokens: maxTokens,
    ...(spec.jsonMode && opts.json !== false ? { response_format: { type: "json_object" } } : {}),
    ...(mergedExtra(spec, opts.extra) ?? {}),
  };

  const receipt = await paidRequest(
    { ...request, fallbackFor },
    async () => {
      const started = performance.now();
      let res: Response;
      let text: string;
      try {
        res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
        assertAccepted(spec.service, res.status, text);
      } catch (error) {
        const failure = formatConnectFailure(error) ?? error;
        // A refusal is the provider answering; any other failure counts against its availability.
        if (circuit) await recordModelHealth(spec.service, permit!, failureKind(failure) !== "refused");
        throw failure;
      }
      if (circuit) await recordModelHealth(spec.service, permit!, false);
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text);
        if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a response object");
      } catch {
        json = { unparsable: text.slice(0, 20000) };
      }
      const usage = (json.usage as Record<string, unknown> | undefined) ?? null;
      return {
        response: { ...json, _latencyMs: Math.round(performance.now() - started) },
        requestId: (json.id as string | undefined) ?? res.headers.get("x-request-id"),
        usage,
        cost: null,
      };
    },
    circuit ? async tx => { permit = await enterModelCircuit(tx, spec.service, timeoutMs); } : undefined,
  );

  const response = receipt.response as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }>; usage?: Record<string, unknown> };
  const content = response.choices?.[0]?.message?.content ?? "";
  let parsed: z.infer<S>;
  try {
    parsed = opts.schema.parse(opts.parse ? opts.parse(content) : extractJson(content));
  } catch (error) {
    // Unusable output: record it and let a later attempt pay for a fresh answer. A reasoning model that
    // reasoned up to the output limit leaves an empty or cut-off answer; say so, and where to give it room.
    const detail = response.choices?.[0]?.finish_reason === "length"
      ? `output token limit reached (finish_reason=length): a reasoning model may have spent it reasoning; give it room with ${spec.key === "default" ? "LLM_REASONING_TOKENS" : `reasoningTokens on preset ${spec.key}`}. ${String(error)}`
      : String(error);
    await rejectReceivedResponse(receipt.receiptId, `unusable output: ${detail.slice(0, 500)}`);
    throw new ModelOutputError(`Model ${opts.model} returned unusable output for ${opts.subject}: ${detail.slice(0, 300)}`, receipt.receiptId);
  }
  return { data: parsed, receiptId: receipt.receiptId, reused: receipt.reused, model: spec.key, usage: response.usage ?? null };
}

// Tool-calling / multi-turn requests for the editor harness. The old chatJson path above is unchanged;
// this path shares paidRequest, receipts and circuit helpers and sends the messages as given.

export interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ChatTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatTurnOptions {
  model: string;
  purpose: string;
  subject: string;
  promptVersion: string;
  messages: ChatMessage[];
  tools?: ChatTool[];
  toolChoice?: unknown;
  temperature?: number;
  maxTokens?: number;
  /** Do not add reasoningTokens headroom to max_tokens (per-request thinking disabled). */
  omitReasoningHeadroom?: boolean;
  /** Extra request-body fields merged after the model preset's `extra` (per-call override). */
  extra?: Record<string, unknown>;
  attemptTag?: string;
  timeoutMs?: number;
  /** false: do not send response_format json_object; default follows the model preset. */
  json?: boolean;
}

export interface ChatTurnResult {
  receiptId: number;
  reused: boolean;
  model: string;
  usage: Record<string, unknown> | null;
  latencyMs: number;
  finishReason: string | null;
  content: string;
  toolCalls: ChatToolCall[];
  /** The assistant message to append to the conversation. */
  message: ChatMessage;
}

function requestForTurn(opts: ChatTurnOptions, spec: ModelSpec) {
  const temperature = opts.temperature ?? 0.2;
  const extra = mergedExtra(spec, opts.extra);
  const maxTokens = Math.max(opts.maxTokens ?? 1500, 512)
    + (opts.omitReasoningHeadroom || thinkingDisabled(extra) ? 0 : Math.max(spec.reasoningTokens ?? 0, 0));
  const messagesJson = stableJson(opts.messages);
  const toolsJson = opts.tools?.length ? stableJson(opts.tools) : null;
  const request: ReceiptRequest = {
    service: spec.service, model: spec.model, purpose: opts.purpose, subject: opts.subject,
    identity: {
      model: spec.model, promptVersion: opts.promptVersion, messages: sha256(messagesJson), tools: toolsJson ? sha256(toolsJson) : null,
      toolChoice: opts.toolChoice ?? null, temperature, maxTokens, extra: extra ?? null,
    },
    requestSummary: {
      promptVersion: opts.promptVersion, systemHash: sha256(String(opts.messages.find((m) => m.role === "system")?.content ?? "")),
      messagesHash: sha256(messagesJson), toolsHash: toolsJson ? sha256(toolsJson) : null, messagesCount: opts.messages.length,
      temperature, maxTokens,
    },
    attemptTag: opts.attemptTag,
  };
  return { request, temperature, maxTokens, extra };
}

export async function chatTurn(opts: ChatTurnOptions): Promise<ChatTurnResult> {
  if (usesHarnessPipeline() && !HARNESS_TURN_PURPOSES.has(opts.purpose) && !HARNESS_EVAL_PURPOSES.has(opts.purpose) && !HARNESS_MODULE_PURPOSES.has(opts.purpose)) throw new HarnessNonTurnCallError(opts.purpose);
  const spec = MODELS[opts.model];
  if (!spec) throw new Error(`Unknown model ${opts.model}`);
  if (!config.modelCallsEnabled) throw new ModelUnavailableError("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const baseUrl = credential("models", spec.baseUrlEnv);
  const apiKey = credential("models", spec.apiKeyEnv);
  if (!baseUrl || !apiKey || !spec.model) throw new ModelUnavailableError(`Model ${opts.model} is not configured (${spec.baseUrlEnv}, ${spec.apiKeyEnv}${spec.key === "default" ? ", LLM_MODEL" : ""})`);

  const { request, temperature, maxTokens, extra } = requestForTurn(opts, spec);
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  let permit: CircuitPermit;
  const body: Record<string, unknown> = {
    model: spec.model,
    messages: opts.messages,
    temperature,
    max_tokens: maxTokens,
    ...(opts.tools?.length ? { tools: opts.tools } : {}),
    ...(opts.toolChoice !== undefined ? { tool_choice: opts.toolChoice } : {}),
    // Native tools are answered with tool_calls; forcing json_object would fight the tool protocol.
    ...(spec.jsonMode && opts.json !== false && !opts.tools?.length ? { response_format: { type: "json_object" } } : {}),
    ...(extra ?? {}),
  };

  // Strictly single-path: no backup/fallbackModel switching. Reuses circuit.ts inside paidRequest's
  // beforeRequest hook so cached answers and local/budget refusals never touch or clear the circuit.
  const receipt = await paidRequest(
    request,
    async () => {
      const started = performance.now();
      let res: Response;
      let text: string;
      try {
        res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
        assertAccepted(spec.service, res.status, text);
      } catch (error) {
        const failure = formatConnectFailure(error) ?? error;
        await recordModelHealth(spec.service, permit!, failureKind(failure) !== "refused");
        throw failure;
      }
      await recordModelHealth(spec.service, permit!, false);
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text);
        if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a response object");
      } catch {
        json = { unparsable: text.slice(0, 20000) };
      }
      const usage = (json.usage as Record<string, unknown> | undefined) ?? null;
      return {
        response: { ...json, _latencyMs: Math.round(performance.now() - started) },
        requestId: (json.id as string | undefined) ?? res.headers.get("x-request-id"),
        usage,
        cost: null,
      };
    },
    async (tx) => { permit = await enterModelCircuit(tx, spec.service, timeoutMs); },
  );

  const response = receipt.response as {
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }>;
    usage?: Record<string, unknown>;
    _latencyMs?: number;
    unparsable?: string;
  };
  const choice = response?.choices?.[0];
  if (!choice?.message || response.unparsable !== undefined) {
    const detail = response?.unparsable !== undefined ? "unparsable provider response" : "response has no choices[0].message";
    await rejectReceivedResponse(receipt.receiptId, `unusable chat turn: ${detail}`);
    throw new ModelOutputError(`Model ${opts.model} returned unusable output for ${opts.subject}: ${detail}`, receipt.receiptId);
  }
  const raw = choice.message;
  const content = typeof raw.content === "string" ? raw.content : "";
  const toolCalls: ChatToolCall[] = Array.isArray(raw.tool_calls)
    ? raw.tool_calls.flatMap((item, index) => {
        if (!item || typeof item !== "object") return [];
        const call = item as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown }; name?: unknown; arguments?: unknown };
        const fn = call.function ?? { name: call.name, arguments: call.arguments };
        const name = typeof fn.name === "string" ? fn.name : "";
        if (!name) return [];
        const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {});
        return [{ id: typeof call.id === "string" && call.id ? call.id : `call_${receipt.receiptId}_${index}`, type: "function" as const, function: { name, arguments: args } }];
      })
    : [];
  const assistant: ChatMessage = toolCalls.length
    ? { role: "assistant", content: raw.content === null ? null : content, tool_calls: toolCalls }
    : { role: "assistant", content };
  return {
    receiptId: receipt.receiptId,
    reused: receipt.reused,
    model: spec.key,
    usage: response.usage ?? null,
    latencyMs: Number(response._latencyMs ?? 0),
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    content,
    toolCalls,
    message: assistant,
  };
}
