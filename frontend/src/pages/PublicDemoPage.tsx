import {
  ArrowLeft,
  ArrowRight,
  Check,
  CirclePause,
  CircleX,
  RotateCcw,
  ScrollText,
  ShieldCheck,
} from 'lucide-react';
import { useReducer } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';

type Decision = 'ALLOW' | 'DENY' | 'REQUIRE_APPROVAL';
type Outcome = 'SUCCEEDED' | 'NOT_EXECUTED' | 'PENDING' | 'REJECTED';
type DemoCustomer = { id: string; name: string; company: string; plan: 'pro' | 'enterprise' };
type AuditEntry = {
  id: number;
  event: string;
  tool: string;
  decision: Decision | null;
  outcome: Outcome;
  detail: string;
};
type DemoState = {
  customers: DemoCustomer[];
  pending: boolean;
  entries: AuditEntry[];
  result: { title: string; detail: string; tone: 'success' | 'warning' | 'danger' } | null;
};
type DemoAction = { type: 'read' | 'export' | 'update' | 'approve' | 'reject' | 'reset' };

// A small browser-only copy of the demo MCP server's invented customer records.
const INITIAL_CUSTOMERS: DemoCustomer[] = [
  { id: 'cus_001', name: 'Ada Moreno', company: 'Lumen Freight', plan: 'enterprise' },
  { id: 'cus_002', name: 'Ben Okafor', company: 'Quietpine Studio', plan: 'pro' },
  { id: 'cus_005', name: 'Elena Petrova', company: 'Saltmarsh Robotics', plan: 'enterprise' },
];

const initialState = (): DemoState => ({
  customers: INITIAL_CUSTOMERS.map((customer) => ({ ...customer })),
  pending: false,
  entries: [],
  result: null,
});

function append(state: DemoState, entries: Omit<AuditEntry, 'id'>[]): AuditEntry[] {
  const nextId = (state.entries[0]?.id ?? 0) + 1;
  return [
    ...entries.map((entry, index) => ({ ...entry, id: nextId + index })).reverse(),
    ...state.entries,
  ];
}

function reducer(state: DemoState, action: DemoAction): DemoState {
  switch (action.type) {
    case 'reset':
      return initialState();
    case 'read':
      return {
        ...state,
        entries: append(state, [
          {
            event: 'Tool call',
            tool: 'demo_crm__list_customers',
            decision: 'ALLOW',
            outcome: 'SUCCEEDED',
            detail: 'Returned synthetic customer records.',
          },
        ]),
        result: {
          title: 'Allowed',
          detail: `${state.customers.length} synthetic customers returned to the agent.`,
          tone: 'success',
        },
      };
    case 'export':
      return {
        ...state,
        entries: append(state, [
          {
            event: 'Tool call',
            tool: 'demo_crm__export_customers',
            decision: 'DENY',
            outcome: 'NOT_EXECUTED',
            detail: 'Bulk export was blocked before the MCP server was called.',
          },
        ]),
        result: {
          title: 'Denied',
          detail: 'The export did not run. No customer data left the simulated gateway.',
          tone: 'danger',
        },
      };
    case 'update':
      if (state.pending) return state;
      return {
        ...state,
        pending: true,
        entries: append(state, [
          {
            event: 'Tool call',
            tool: 'demo_crm__update_customer',
            decision: 'REQUIRE_APPROVAL',
            outcome: 'NOT_EXECUTED',
            detail: 'Requested plan change for cus_002.',
          },
          {
            event: 'Approval requested',
            tool: 'demo_crm__update_customer',
            decision: 'REQUIRE_APPROVAL',
            outcome: 'PENDING',
            detail: 'Exact simulated arguments are held for review.',
          },
        ]),
        result: {
          title: 'Waiting for approval',
          detail: 'The customer record has not changed.',
          tone: 'warning',
        },
      };
    case 'approve':
      if (!state.pending) return state;
      return {
        ...state,
        pending: false,
        customers: state.customers.map((customer) =>
          customer.id === 'cus_002' ? { ...customer, plan: 'enterprise' } : customer,
        ),
        entries: append(state, [
          {
            event: 'Approved',
            tool: 'demo_crm__update_customer',
            decision: 'REQUIRE_APPROVAL',
            outcome: 'SUCCEEDED',
            detail: 'Human approved the exact simulated arguments.',
          },
          {
            event: 'Approved call executed',
            tool: 'demo_crm__update_customer',
            decision: 'REQUIRE_APPROVAL',
            outcome: 'SUCCEEDED',
            detail: 'cus_002 plan changed to enterprise in browser memory.',
          },
        ]),
        result: {
          title: 'Approved and executed',
          detail: 'Ben Okafor’s plan is now enterprise in this browser simulation.',
          tone: 'success',
        },
      };
    case 'reject':
      if (!state.pending) return state;
      return {
        ...state,
        pending: false,
        entries: append(state, [
          {
            event: 'Rejected',
            tool: 'demo_crm__update_customer',
            decision: 'REQUIRE_APPROVAL',
            outcome: 'REJECTED',
            detail: 'Human rejected the simulated request. No change was made.',
          },
        ]),
        result: {
          title: 'Rejected',
          detail: 'The customer record was left unchanged.',
          tone: 'danger',
        },
      };
  }
}

const scenarios = [
  {
    type: 'read',
    icon: Check,
    decision: 'ALLOW',
    tool: 'list_customers',
    description: 'Read synthetic customer records.',
    button: 'Run read request',
    tone: 'text-success',
  },
  {
    type: 'export',
    icon: CircleX,
    decision: 'DENY',
    tool: 'export_customers',
    description: 'Attempt a blocked bulk export.',
    button: 'Run denied request',
    tone: 'text-destructive',
  },
  {
    type: 'update',
    icon: CirclePause,
    decision: 'REQUIRE_APPROVAL',
    tool: 'update_customer',
    description: 'Request a sensitive plan change.',
    button: 'Run approval request',
    tone: 'text-warning',
  },
] as const;

function DecisionLabel({ decision }: { decision: Decision }) {
  const tone =
    decision === 'ALLOW'
      ? 'text-success border-success/25 bg-success/10'
      : decision === 'DENY'
        ? 'text-destructive border-destructive/25 bg-destructive/10'
        : 'text-warning border-warning/25 bg-warning/10';
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[11px] ${tone}`}>
      {decision.replace('_', ' ')}
    </span>
  );
}

export function PublicDemoPage() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b">
        <nav
          className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8"
          aria-label="Demo navigation"
        >
          <Link
            to="/"
            aria-label="GateMCP home"
            className="rounded-md focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Logo />
          </Link>
          <Link
            to="/"
            className="inline-flex h-10 items-center gap-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowLeft className="size-4" aria-hidden="true" /> Back to home
          </Link>
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-5 py-12 sm:px-8 sm:py-16">
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-full border border-info/25 bg-info/10 px-2.5 py-1 font-mono text-[11px] tracking-wide text-info uppercase">
            Interactive simulation
          </span>
          <span className="text-xs text-muted-foreground">
            Browser-only · synthetic data · no account required
          </span>
        </div>
        <div className="mt-5 flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div>
            <h1 className="text-3xl font-semibold tracking-[-0.05em] sm:text-5xl">
              See the gateway decide.
            </h1>
            <p className="mt-4 max-w-2xl text-sm leading-7 text-muted-foreground sm:text-base">
              Send three simulated tool requests through a policy. Approve or reject a sensitive
              change, then inspect the resulting simulated audit trail.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              dispatch({ type: 'reset' });
            }}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md border px-4 text-sm text-muted-foreground transition-colors hover:bg-white/[0.05] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <RotateCcw className="size-4" aria-hidden="true" /> Reset simulation
          </button>
        </div>

        <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(340px,0.78fr)]">
          <section aria-labelledby="requests-heading">
            <h2
              id="requests-heading"
              className="mb-4 font-mono text-xs tracking-[0.1em] text-muted-foreground uppercase"
            >
              01 / Simulated tool requests
            </h2>
            <div className="grid gap-3">
              {scenarios.map(({ type, icon: Icon, decision, tool, description, button, tone }) => (
                <article key={type} className="rounded-lg border bg-card p-4 sm:p-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <Icon className={`size-5 ${tone}`} aria-hidden="true" />
                    <code className="font-mono text-[13px]">demo_crm__{tool}</code>
                    <span className="ml-auto">
                      <DecisionLabel decision={decision} />
                    </span>
                  </div>
                  <p className="mt-3 text-sm text-muted-foreground">{description}</p>
                  <button
                    type="button"
                    disabled={type === 'update' && state.pending}
                    onClick={() => {
                      dispatch({ type });
                    }}
                    className="mt-4 inline-flex h-10 items-center gap-2 rounded-md border border-white/15 px-3 text-sm font-medium transition-colors hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {button} <ArrowRight className="size-4" aria-hidden="true" />
                  </button>
                </article>
              ))}
            </div>
          </section>

          <div className="space-y-6">
            <section aria-labelledby="review-heading">
              <h2
                id="review-heading"
                className="mb-4 font-mono text-xs tracking-[0.1em] text-muted-foreground uppercase"
              >
                02 / Human review
              </h2>
              <div
                className={`rounded-lg border bg-card p-5 ${state.pending ? 'border-warning/40' : ''}`}
              >
                {state.pending ? (
                  <>
                    <div className="flex items-center gap-2 text-warning">
                      <CirclePause className="size-4" aria-hidden="true" />
                      <h3 className="text-sm font-semibold">Approval required</h3>
                    </div>
                    <p className="mt-3 text-sm leading-6 text-muted-foreground">
                      The tool is paused. Review the exact simulated arguments before deciding.
                    </p>
                    <dl className="mt-4 divide-y rounded-md border bg-background px-3 text-sm">
                      <div className="flex justify-between gap-4 py-2.5">
                        <dt className="text-muted-foreground">Customer</dt>
                        <dd className="font-mono">cus_002</dd>
                      </div>
                      <div className="flex justify-between gap-4 py-2.5">
                        <dt className="text-muted-foreground">Field</dt>
                        <dd className="font-mono">plan</dd>
                      </div>
                      <div className="flex justify-between gap-4 py-2.5">
                        <dt className="text-muted-foreground">New value</dt>
                        <dd className="font-mono">enterprise</dd>
                      </div>
                    </dl>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          dispatch({ type: 'approve' });
                        }}
                        className="inline-flex h-10 items-center gap-2 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <Check className="size-4" aria-hidden="true" /> Approve simulated request
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          dispatch({ type: 'reject' });
                        }}
                        className="inline-flex h-10 items-center gap-2 rounded-md border px-4 text-sm font-medium hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <CircleX className="size-4" aria-hidden="true" /> Reject
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex min-h-40 flex-col items-center justify-center text-center">
                    <ShieldCheck className="size-6 text-muted-foreground" aria-hidden="true" />
                    <h3 className="mt-3 text-sm font-medium">No request awaiting review</h3>
                    <p className="mt-1 max-w-xs text-[13px] text-muted-foreground">
                      Run the approval request to pause a sensitive tool call here.
                    </p>
                  </div>
                )}
              </div>
            </section>

            <section aria-labelledby="customers-heading">
              <h2
                id="customers-heading"
                className="mb-4 font-mono text-xs tracking-[0.1em] text-muted-foreground uppercase"
              >
                03 / Synthetic customers
              </h2>
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full min-w-80 text-left text-[13px]">
                  <thead className="border-b text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3 font-medium">Customer</th>
                      <th className="px-4 py-3 font-medium">Company</th>
                      <th className="px-4 py-3 font-medium">Plan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {state.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td className="px-4 py-3">
                          <span className="block font-medium">{customer.name}</span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {customer.id}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-muted-foreground">{customer.company}</td>
                        <td className="px-4 py-3 font-mono">{customer.plan}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>

        {state.result && (
          <div
            role="status"
            className={`mt-6 rounded-lg border px-5 py-4 ${state.result.tone === 'success' ? 'border-success/25 bg-success/[0.05]' : state.result.tone === 'warning' ? 'border-warning/25 bg-warning/[0.05]' : 'border-destructive/25 bg-destructive/[0.05]'}`}
          >
            <p className="text-sm font-semibold">{state.result.title}</p>
            <p className="mt-1 text-[13px] text-muted-foreground">{state.result.detail}</p>
          </div>
        )}

        <section aria-labelledby="audit-heading" className="mt-10">
          <div className="mb-4 flex items-center gap-2">
            <ScrollText className="size-4 text-muted-foreground" aria-hidden="true" />
            <h2
              id="audit-heading"
              className="font-mono text-xs tracking-[0.1em] text-muted-foreground uppercase"
            >
              04 / Simulated audit trail
            </h2>
          </div>
          <div className="overflow-hidden rounded-lg border bg-card">
            {state.entries.length === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-muted-foreground">
                Run a request to see its simulated policy and audit events.
              </p>
            ) : (
              <ol className="divide-y">
                {state.entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="grid gap-2 px-4 py-3 sm:grid-cols-[2.5rem_minmax(0,1fr)_auto] sm:items-center sm:gap-4 sm:px-5"
                  >
                    <span className="font-mono text-xs text-muted-foreground">
                      {String(entry.id).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium">
                        {entry.event}{' '}
                        <span className="font-normal text-muted-foreground">· {entry.detail}</span>
                      </p>
                      <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                        {entry.tool}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.decision && <DecisionLabel decision={entry.decision} />}
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {entry.outcome.replace('_', ' ')}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </section>

        <p className="mt-8 border-t pt-5 text-xs leading-5 text-muted-foreground">
          This is an interactive simulation. All customers, requests, approvals, and audit entries
          exist only in this browser tab and reset on reload. It does not call GateMCP, OpenRouter,
          or any production database.
        </p>
      </main>
    </div>
  );
}
