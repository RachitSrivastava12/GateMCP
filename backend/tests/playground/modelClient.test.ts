import { describe, expect, it, vi } from 'vitest';
import {
  createBudgetedModelClient,
  createOpenRouterClient,
  ModelError,
  OPENROUTER_ENDPOINT,
  type ModelRequest,
} from '../../src/playground/modelClient.js';

const API_KEY = 'sk-or-v1-test-Hk2Lw9Qz7Xc4Vb8Nm1';

const REQUEST: ModelRequest = {
  model: 'anthropic/claude-haiku-5.5',
  messages: [{ role: 'user', content: 'List customers' }],
  tools: [
    {
      type: 'function',
      function: {
        name: 'demo_crm__list_customers',
        description: 'Lists customers',
        parameters: { type: 'object', properties: {} },
      },
    },
  ],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function failure(promise: Promise<unknown>): Promise<ModelError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof ModelError))
    throw new Error(`expected a ModelError, got ${String(error)}`);
  // The key must never appear in anything an error carries.
  expect(JSON.stringify([error.message, error.detail, error.code, error.stack])).not.toContain(
    API_KEY,
  );
  return error;
}

describe('OpenRouter model client', () => {
  it('sends the conversation and tools with the key only in the Authorization header', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(200, {
        model: 'anthropic/claude-haiku-5.5',
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'demo_crm__list_customers', arguments: '{"limit":5}' },
                },
              ],
            },
          },
        ],
      }),
    );
    const client = createOpenRouterClient({ apiKey: API_KEY, fetch: fetchMock });

    const reply = await client.complete(REQUEST);

    expect(reply).toEqual({
      content: null,
      toolCalls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'demo_crm__list_customers', arguments: '{"limit":5}' },
        },
      ],
      finishReason: 'tool_calls',
      model: 'anthropic/claude-haiku-5.5',
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(OPENROUTER_ENDPOINT);
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_KEY}`);
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: REQUEST.model,
      messages: REQUEST.messages,
      tools: REQUEST.tools,
      tool_choice: 'auto',
    });
    expect(init?.body).not.toContain(API_KEY);
  });

  it('maps HTTP failures to fixed codes and keeps only a scrubbed provider detail', async () => {
    const cases: [number, unknown, string][] = [
      [401, { error: { message: 'No auth credentials found' } }, 'MODEL_AUTH_REJECTED'],
      [402, { error: { message: 'Insufficient credits' } }, 'MODEL_RATE_LIMITED'],
      [429, { error: { message: 'Rate limit exceeded' } }, 'MODEL_RATE_LIMITED'],
      [503, { error: { message: 'Provider down' } }, 'MODEL_UNAVAILABLE'],
    ];
    for (const [status, body, code] of cases) {
      const client = createOpenRouterClient({
        apiKey: API_KEY,
        fetch: () => Promise.resolve(jsonResponse(status, body)),
      });
      const error = await failure(client.complete(REQUEST));
      expect(error.code, String(status)).toBe(code);
      expect(error.detail).toBeUndefined();
    }

    const rejected = createOpenRouterClient({
      apiKey: API_KEY,
      fetch: () =>
        Promise.resolve(
          jsonResponse(400, {
            error: { message: `No endpoints found that support tool use (key ${API_KEY})` },
          }),
        ),
    });
    const error = await failure(rejected.complete(REQUEST));
    expect(error.code).toBe('MODEL_REQUEST_REJECTED');
    expect(error.detail).toBe('No endpoints found that support tool use (key [redacted])');
  });

  it('treats an error body sent with HTTP 200, malformed JSON and network failures as failures', async () => {
    const withError = createOpenRouterClient({
      apiKey: API_KEY,
      fetch: () => Promise.resolve(jsonResponse(200, { error: { message: 'upstream failed' } })),
    });
    expect((await failure(withError.complete(REQUEST))).code).toBe('MODEL_UNAVAILABLE');

    const malformed = createOpenRouterClient({
      apiKey: API_KEY,
      fetch: () => Promise.resolve(new Response('<html>oops</html>', { status: 200 })),
    });
    expect((await failure(malformed.complete(REQUEST))).code).toBe('MODEL_INVALID_RESPONSE');

    const noChoices = createOpenRouterClient({
      apiKey: API_KEY,
      fetch: () => Promise.resolve(jsonResponse(200, { choices: [] })),
    });
    expect((await failure(noChoices.complete(REQUEST))).code).toBe('MODEL_INVALID_RESPONSE');

    const offline = createOpenRouterClient({
      apiKey: API_KEY,
      fetch: () => Promise.reject(new TypeError(`fetch failed for ${API_KEY}`)),
    });
    expect((await failure(offline.complete(REQUEST))).code).toBe('MODEL_UNAVAILABLE');
  });

  it('times out a model that does not answer', async () => {
    const hanging = createOpenRouterClient({
      apiKey: API_KEY,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    });
    expect((await failure(hanging.complete(REQUEST))).code).toBe('MODEL_TIMEOUT');
  });
});

describe('budgeted model client', () => {
  it('stops contacting the model once the rolling budget is used', async () => {
    let clock = 0;
    const inner = {
      complete: vi
        .fn()
        .mockResolvedValue({ content: 'ok', toolCalls: [], finishReason: 'stop', model: null }),
    };
    const client = createBudgetedModelClient(inner, {
      maxCalls: 2,
      windowMs: 1000,
      now: () => clock,
    });
    await client.complete(REQUEST);
    await client.complete(REQUEST);
    await expect(client.complete(REQUEST)).rejects.toMatchObject({
      code: 'MODEL_BUDGET_EXHAUSTED',
    });
    expect(inner.complete).toHaveBeenCalledTimes(2);
    clock = 1001;
    await client.complete(REQUEST);
    expect(inner.complete).toHaveBeenCalledTimes(3);
  });
});
