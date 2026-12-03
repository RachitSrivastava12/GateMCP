import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const TOKEN = 'header.payload.signature';
const HASH = 'a'.repeat(64);
const now = new Date().toISOString();
const later = new Date(Date.now() + 30 * 60_000).toISOString();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const emptyStats = {
  generatedAt: now,
  range: '24h',
  bucket: 'hour',
  agents: { total: 0, active: 0 },
  servers: { total: 0, active: 0 },
  policies: { total: 0, allow: 0, deny: 0, requireApproval: 0 },
  approvals: {
    pending: 1,
    approved: 0,
    rejected: 0,
    expired: 0,
    executing: 0,
    executed: 0,
    failed: 0,
  },
  activity: {
    toolCalls: 0,
    allowed: 0,
    denied: 0,
    approvalRequested: 1,
    executions: { succeeded: 0, failed: 0, timedOut: 0, notExecuted: 0 },
    executionFailures: 0,
  },
  latency: { count: 0, avgMs: null, p50Ms: null, p95Ms: null, maxMs: null },
  series: [],
  recentActivity: [],
};

const approval = {
  id: '11111111-1111-4111-8111-111111111111',
  status: 'PENDING',
  toolName: 'send_email',
  gatewayToolName: 'mail__send_email',
  argumentsHash: HASH,
  expiresAt: later,
  createdAt: now,
  decidedAt: null,
  decisionNote: null,
  claimedAt: null,
  completedAt: null,
  executionOutcome: null,
  errorCode: null,
  errorMessage: null,
  agent: { id: '22222222-2222-4222-8222-222222222222', name: 'support-bot' },
  server: { id: '33333333-3333-4333-8333-333333333333', name: 'Mail', namespace: 'mail' },
  decidedBy: null,
};

type Handler = (url: URL, init: RequestInit) => Response | undefined;

function mockBackend(extra: Handler = () => undefined) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input, init = {}) => {
    const url = new URL(urlOf(input));
    const custom = extra(url, init);
    if (custom) return Promise.resolve(custom);
    switch (url.pathname) {
      case '/health':
        return Promise.resolve(json({ status: 'ok', timestamp: now, database: 'ok' }));
      case '/api/auth/login':
        return Promise.resolve(
          json({
            token: TOKEN,
            tokenType: 'Bearer',
            expiresAt: later,
            admin: { id: 'a', email: 'admin@example.com', lastLoginAt: null, createdAt: now },
          }),
        );
      case '/api/stats':
        return Promise.resolve(json({ stats: emptyStats }));
      case '/api/approvals':
        return Promise.resolve(json({ approvals: [approval], nextCursor: null }));
      default:
        return Promise.resolve(json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));
    }
  });
}

async function signIn() {
  fireEvent.change(await screen.findByLabelText('Email'), {
    target: { value: 'admin@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'correct horse battery staple' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Overview' });
}

function urlOf(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : input.toString();
}

function authHeader(init: RequestInit | undefined): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

beforeEach(() => {
  window.history.pushState({}, '', '/login');
  localStorage.clear();
  sessionStorage.clear();
});

describe('authentication', () => {
  it('shows a public landing page without a session', async () => {
    window.history.pushState({}, '', '/');
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: /Every agent tool call/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Try interactive demo/i })).toHaveAttribute('href', '/demo');
    expect(screen.getByRole('link', { name: /Open console/i })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
  });

  it('shows the sign-in page and backend health when signed out', async () => {
    mockBackend();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in to GateMCP' })).toBeInTheDocument();
    expect(await screen.findByText('Backend online')).toBeInTheDocument();
  });

  it('keeps the session token in memory only and sends it as a bearer token', async () => {
    const fetchMock = mockBackend();
    render(<App />);
    await signIn();

    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i) ?? '';
        expect(`${key}=${storage.getItem(key) ?? ''}`).not.toContain(TOKEN);
      }
    }
    expect(document.cookie).not.toContain(TOKEN);

    const statsCall = fetchMock.mock.calls.find(([u]) => urlOf(u).includes('/api/stats'));
    expect(authHeader(statsCall?.[1])).toBe(`Bearer ${TOKEN}`);
    const loginCall = fetchMock.mock.calls.find(([u]) => urlOf(u).includes('/api/auth/login'));
    expect(authHeader(loginCall?.[1])).toBeUndefined();
  });

  it('shows the backend error for invalid credentials', async () => {
    mockBackend((url) =>
      url.pathname === '/api/auth/login'
        ? json(
            { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } },
            401,
          )
        : undefined,
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
  });

  it('signs out when an authenticated request is rejected with 401', async () => {
    mockBackend((url) =>
      url.pathname === '/api/stats'
        ? json(
            { error: { code: 'UNAUTHORIZED', message: 'Administrator authentication required' } },
            401,
          )
        : undefined,
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'a@b.co' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Your session has ended')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in to GateMCP' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
  });
});

describe('public simulation', () => {
  it('runs allow, deny and approval decisions without a backend request', async () => {
    window.history.pushState({}, '', '/demo');
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected request'));
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'See the gateway decide.' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run read request' }));
    expect(screen.getByText('Allowed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run denied request' }));
    expect(screen.getByText('Denied')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Run approval request' }));
    expect(screen.getByRole('heading', { name: 'Approval required' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByText('The customer record was left unchanged.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Run approval request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve simulated request' }));
    const customerRow = screen.getByText('Ben Okafor').closest('tr');
    if (!customerRow) throw new Error('Synthetic customer row missing');
    expect(within(customerRow).getByText('enterprise')).toBeInTheDocument();
    expect(screen.getByText('Approved and executed')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('approvals', () => {
  it('submits the reviewed argumentsHash and renders arguments as text', async () => {
    const decisions: unknown[] = [];
    const fetchMock = mockBackend((url, init) => {
      if (url.pathname === `/api/approvals/${approval.id}`) {
        return json({
          approval: {
            ...approval,
            arguments: { to: 'x@example.com', body: '<img src=x onerror="alert(1)">' },
            result: null,
            executionId: null,
            binding: {
              boundToAgentKey: true,
              serverConfigHash: 'b'.repeat(64),
              toolSchemaHash: 'c'.repeat(64),
              executable: true,
            },
          },
        });
      }
      if (url.pathname === `/api/approvals/${approval.id}/approve`) {
        decisions.push(JSON.parse(init.body as string));
        return json({ approval: { ...approval, status: 'APPROVED' } });
      }
      return undefined;
    });

    render(<App />);
    await signIn();
    fireEvent.click(screen.getByRole('link', { name: /Approvals/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/<img src=x onerror=/)).toBeInTheDocument();
    expect(dialog.querySelector('img')).toBeNull();

    fireEvent.change(within(dialog).getByLabelText('Note (optional)'), {
      target: { value: 'Looks fine' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve' }));

    await waitFor(() => {
      expect(decisions).toEqual([{ argumentsHash: HASH, note: 'Looks fine' }]);
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('playground', () => {
  const AGENT_KEY = `gmcp_${'k'.repeat(43)}`;
  const sessionId = '22222222-2222-4222-8222-222222222222';
  const baseSession = {
    id: sessionId,
    agent: { id: 'agent-1', name: 'demo-agent' },
    model: 'anthropic/claude-haiku-5.5',
    offerUnauthorizedTools: true,
    status: 'IDLE',
    items: [],
    tools: [
      { name: 'demo_crm__list_customers', access: 'ALLOW' },
      { name: 'demo_crm__delete_customer', access: 'DENY' },
    ],
    createdAt: now,
    updatedAt: now,
  };
  const paused = {
    ...baseSession,
    status: 'AWAITING_APPROVAL',
    items: [
      { kind: 'user', id: 'u1', at: now, text: 'Delete cus_006 and export' },
      {
        kind: 'tool',
        id: 't1',
        at: now,
        toolCallId: 'c1',
        name: 'demo_crm__delete_customer',
        arguments: { id: 'cus_006' },
        decision: 'DENY',
        status: 'DENIED',
        code: 'DENIED_BY_POLICY',
        message: 'A policy denies this tool',
        latencyMs: 12,
      },
      {
        kind: 'tool',
        id: 't2',
        at: now,
        toolCallId: 'c2',
        name: 'demo_crm__export_customers',
        arguments: { format: 'csv' },
        decision: 'REQUIRE_APPROVAL',
        status: 'PENDING_APPROVAL',
        approvalRequestId: approval.id,
        latencyMs: 30,
      },
      {
        kind: 'assistant',
        id: 'a1',
        at: now,
        text: '<b>Deletion was blocked</b>',
        model: 'anthropic/claude-haiku-5.5',
      },
    ],
  };

  it('acts with the agent key, shows gateway decisions as text, and resumes on request', async () => {
    const sent: { path: string; key: string | undefined; body: unknown }[] = [];
    mockBackend((url, init) => {
      const headers = init.headers as Record<string, string> | undefined;
      const record = () =>
        sent.push({
          path: url.pathname,
          key: headers?.['X-Agent-Key'],
          body: init.body ? JSON.parse(init.body as string) : undefined,
        });
      if (url.pathname === '/api/playground/config') {
        return json({
          enabled: true,
          models: {
            default: 'anthropic/claude-haiku-5.5',
            available: ['anthropic/claude-haiku-5.5'],
          },
        });
      }
      if (url.pathname === '/api/playground/sessions') {
        record();
        return json({ session: baseSession }, 201);
      }
      if (url.pathname === `/api/playground/sessions/${sessionId}/messages`) {
        record();
        return json({ session: paused }, 202);
      }
      if (url.pathname === `/api/playground/sessions/${sessionId}/resume`) {
        record();
        return json({ session: { ...paused, status: 'RUNNING' } }, 202);
      }
      if (url.pathname === `/api/playground/sessions/${sessionId}`) {
        return json({ session: paused });
      }
      if (url.pathname === `/api/approvals/${approval.id}`) {
        return json({ approval: { ...approval, status: 'APPROVED' } });
      }
      return undefined;
    });

    render(<App />);
    await signIn();
    fireEvent.click(screen.getByRole('link', { name: /Playground/ }));
    fireEvent.change(await screen.findByLabelText('Agent API key'), {
      target: { value: AGENT_KEY },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    fireEvent.change(await screen.findByLabelText('Message'), {
      target: { value: 'Delete cus_006 and export' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('DENIED_BY_POLICY')).toBeInTheDocument();
    expect(screen.getByText('Blocked')).toBeInTheDocument();
    expect(screen.getByText('Held for human approval. Not executed.')).toBeInTheDocument();
    // Model output is text, never HTML.
    expect(screen.getByText('<b>Deletion was blocked</b>')).toBeInTheDocument();
    expect(document.querySelector('ol b')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Resume agent' }));
    await waitFor(() => {
      expect(sent.map((s) => s.path)).toEqual([
        '/api/playground/sessions',
        `/api/playground/sessions/${sessionId}/messages`,
        `/api/playground/sessions/${sessionId}/resume`,
      ]);
    });
    expect(sent.every((s) => s.key === AGENT_KEY)).toBe(true);
    expect(sent[0]?.body).toEqual({
      model: 'anthropic/claude-haiku-5.5',
      offerUnauthorizedTools: true,
    });
    expect(sent[1]?.body).toEqual({ content: 'Delete cus_006 and export' });
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
});
