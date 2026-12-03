import { z } from 'zod';

/**
 * Chat messages in the OpenAI-compatible format that OpenRouter accepts.
 * Only the fields the playground uses are modelled.
 */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ModelToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ModelToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ModelTool {
  type: 'function';
  function: { name: string; description?: string; parameters: Record<string, unknown> };
}

export interface ModelRequest {
  model: string;
  messages: ChatMessage[];
  tools: ModelTool[];
  signal?: AbortSignal;
}

export interface ModelReply {
  content: string | null;
  toolCalls: ModelToolCall[];
  finishReason: string | null;
  /** The model that actually answered, as reported by OpenRouter. */
  model: string | null;
}

/** Talks to a chat-completions model. Replaced by a scripted fake in tests. */
export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelReply>;
}

export type ModelErrorCode =
  | 'MODEL_AUTH_REJECTED'
  | 'MODEL_RATE_LIMITED'
  | 'MODEL_REQUEST_REJECTED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_TIMEOUT'
  | 'MODEL_INVALID_RESPONSE'
  | 'MODEL_BUDGET_EXHAUSTED';

const MESSAGES: Record<ModelErrorCode, string> = {
  MODEL_AUTH_REJECTED: 'OpenRouter rejected the configured API key',
  MODEL_RATE_LIMITED: 'OpenRouter rate-limited the request or the account has no credit',
  MODEL_REQUEST_REJECTED: 'OpenRouter rejected the request',
  MODEL_UNAVAILABLE: 'OpenRouter or the model provider is unavailable',
  MODEL_TIMEOUT: 'The model did not answer in time',
  MODEL_INVALID_RESPONSE: 'OpenRouter returned a response the playground cannot use',
  MODEL_BUDGET_EXHAUSTED: "The playground's daily AI usage limit has been reached; try again later",
};

/**
 * A model failure with a fixed message. `detail` is OpenRouter's own short
 * explanation of a rejected request (for example, that a model does not
 * support tools), with the API key removed; it is shown to administrators.
 */
export class ModelError extends Error {
  override readonly name = 'ModelError';
  constructor(
    readonly code: ModelErrorCode,
    readonly detail?: string,
    readonly httpStatus?: number,
  ) {
    super(MESSAGES[code]);
  }
}

export const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_TOKENS = 1_024;

const toolCallSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.literal('function').optional(),
  function: z.object({
    name: z.string().max(200),
    arguments: z.string().max(100_000).nullish(),
  }),
});

const completionSchema = z.object({
  model: z.string().max(200).optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().max(50).nullish(),
        message: z.object({
          content: z.string().max(200_000).nullish(),
          tool_calls: z.array(toolCallSchema).max(64).nullish(),
        }),
      }),
    )
    .min(1),
});

const errorBodySchema = z.object({ error: z.object({ message: z.string() }) });

function errorCodeFor(status: number): ModelErrorCode {
  if (status === 401 || status === 403) return 'MODEL_AUTH_REJECTED';
  if (status === 402 || status === 429) return 'MODEL_RATE_LIMITED';
  if (status === 408) return 'MODEL_TIMEOUT';
  if (status >= 400 && status < 500) return 'MODEL_REQUEST_REJECTED';
  return 'MODEL_UNAVAILABLE';
}

async function readLimited(response: Response): Promise<string> {
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ModelError('MODEL_INVALID_RESPONSE');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * OpenRouter chat-completions client. The API key is sent only in the
 * Authorization header of requests to OpenRouter; it is never logged, never
 * part of an error and never returned to API clients.
 */
export function createOpenRouterClient(options: {
  apiKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}): ModelClient {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const scrub = (text: string) => text.split(options.apiKey).join('[redacted]').slice(0, 300);

  return {
    async complete({ model, messages, tools, signal }) {
      const timeout = AbortSignal.timeout(timeoutMs);
      let response: Response;
      try {
        response = await doFetch(OPENROUTER_ENDPOINT, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'GateMCP Playground',
          },
          body: JSON.stringify({
            model,
            messages,
            ...(tools.length > 0 && { tools, tool_choice: 'auto' }),
            max_tokens: MAX_OUTPUT_TOKENS,
          }),
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch {
        throw new ModelError(timeout.aborted ? 'MODEL_TIMEOUT' : 'MODEL_UNAVAILABLE');
      }

      let text: string;
      try {
        text = await readLimited(response);
      } catch (error) {
        if (error instanceof ModelError) throw error;
        throw new ModelError(timeout.aborted ? 'MODEL_TIMEOUT' : 'MODEL_UNAVAILABLE');
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }

      // OpenRouter reports some provider failures with HTTP 200 and an error body.
      const failure = errorBodySchema.safeParse(body);
      if (!response.ok || failure.success) {
        const status = response.ok ? 502 : response.status;
        const code = errorCodeFor(status);
        const detail =
          code === 'MODEL_REQUEST_REJECTED' && failure.success
            ? scrub(failure.data.error.message)
            : undefined;
        throw new ModelError(code, detail, status);
      }

      const parsed = completionSchema.safeParse(body);
      if (!parsed.success) throw new ModelError('MODEL_INVALID_RESPONSE');
      const choice = parsed.data.choices[0];
      if (!choice) throw new ModelError('MODEL_INVALID_RESPONSE');
      return {
        content: choice.message.content ?? null,
        toolCalls: (choice.message.tool_calls ?? []).map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.function.name, arguments: call.function.arguments ?? '' },
        })),
        finishReason: choice.finish_reason ?? null,
        model: parsed.data.model ?? null,
      };
    },
  };
}

/**
 * Caps the requests one process sends to the model in any rolling window
 * (default 24 hours), whoever triggers them. Over the cap, requests fail with
 * MODEL_BUDGET_EXHAUSTED without contacting the provider.
 */
export function createBudgetedModelClient(
  inner: ModelClient,
  options: { maxCalls: number; windowMs?: number; now?: () => number },
): ModelClient {
  const windowMs = options.windowMs ?? 24 * 60 * 60_000;
  const now = options.now ?? Date.now;
  const sent: number[] = [];
  return {
    complete(request) {
      const cutoff = now() - windowMs;
      while (sent.length > 0 && (sent[0] ?? 0) <= cutoff) sent.shift();
      if (sent.length >= options.maxCalls) {
        return Promise.reject(new ModelError('MODEL_BUDGET_EXHAUSTED'));
      }
      sent.push(now());
      return inner.complete(request);
    },
  };
}
