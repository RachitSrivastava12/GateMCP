import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  ChevronRight,
  CircleAlert,
  FlaskConical,
  Hourglass,
  KeyRound,
  LoaderCircle,
  Play,
  Plus,
  SendHorizontal,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { CodeBlock } from '@/components/CodeBlock';
import { Field } from '@/components/Field';
import { ModelIdentity } from '@/components/ModelIdentity';
import { PageHeader } from '@/components/PageHeader';
import { ApprovalStatusBadge, PolicyActionBadge } from '@/components/StatusBadge';
import { EmptyState, ErrorState, InlineError } from '@/components/states';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { formatLatency, formatRelative, humanize, prettyJson } from '@/lib/format';
import { queryKeys } from '@/lib/queries';
import type {
  PlaygroundItem,
  PlaygroundSession,
  PlaygroundToolCall,
  PlaygroundToolStatus,
} from '@/lib/types';
import { cn } from '@/lib/utils';
import { ApprovalDialog } from './ApprovalsPage';

const MAX_MESSAGE_LENGTH = 4000;

const SUGGESTIONS = [
  'List our enterprise customers.',
  'Show me the details of customer cus_004.',
  'Delete customer cus_006.',
  'Upgrade cus_002 to the enterprise plan.',
  'Export all customers as CSV.',
];

const STATUS_TONES: Record<PlaygroundToolStatus, BadgeTone> = {
  EXECUTED: 'success',
  TOOL_ERROR: 'danger',
  DENIED: 'danger',
  PENDING_APPROVAL: 'warning',
  NOT_EXECUTED: 'neutral',
  OUTCOME_UNKNOWN: 'warning',
  RESULT_WITHHELD: 'warning',
  REJECTED: 'danger',
  EXPIRED: 'neutral',
};

const STATUS_LABELS: Record<PlaygroundToolStatus, string> = {
  EXECUTED: 'Executed',
  TOOL_ERROR: 'Tool error',
  DENIED: 'Blocked',
  PENDING_APPROVAL: 'Awaiting approval',
  NOT_EXECUTED: 'Not executed',
  OUTCOME_UNKNOWN: 'Outcome unknown',
  RESULT_WITHHELD: 'Result withheld',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired',
};

const playgroundKey = (id: string) => ['playground', id] as const;

// ─── Transcript ─────────────────────────────────────────────────────────────

function ApprovalControl({ call, onReview }: { call: PlaygroundToolCall; onReview: () => void }) {
  const id = call.approvalRequestId ?? '';
  const approval = useQuery({
    queryKey: queryKeys.approval(id),
    queryFn: ({ signal }) => api.getApproval(id, signal).then((r) => r.approval),
    enabled: id !== '' && call.status === 'PENDING_APPROVAL',
    refetchInterval: (query) => (query.state.data?.status === 'PENDING' ? 3000 : false),
    gcTime: 0,
  });
  if (call.status !== 'PENDING_APPROVAL') return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-warning/20 bg-warning/[0.035] px-4 py-3">
      <Hourglass className="size-3.5 text-warning" aria-hidden="true" />
      <span className="text-[13px]">Held for human approval. Not executed.</span>
      {approval.data && <ApprovalStatusBadge status={approval.data.status} />}
      <Button size="xs" variant="outline" className="ml-auto" onClick={onReview}>
        <ShieldCheck /> Review request
      </Button>
    </div>
  );
}

function ToolCallCard({
  call,
  onReview,
}: {
  call: PlaygroundToolCall;
  onReview: (approvalId: string) => void;
}) {
  const [open, setOpen] = useState(call.status !== 'EXECUTED');
  const blocked = call.status === 'DENIED';
  return (
    <div
      className={cn(
        'overflow-hidden rounded-md border bg-card',
        blocked && 'border-destructive/35',
        call.status === 'PENDING_APPROVAL' && 'border-warning/40',
        call.status === 'EXECUTED' && 'border-l-2 border-l-success',
      )}
      data-testid="tool-call"
      data-tool={call.name}
      data-decision={call.decision ?? ''}
      data-status={call.status}
    >
      <button
        type="button"
        className="flex min-h-12 w-full flex-wrap items-center gap-2 px-4 py-3 text-left transition-colors hover:bg-white/[0.025] focus-visible:outline-2 focus-visible:outline-ring"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <ChevronRight
          className={cn('size-3.5 text-muted-foreground transition-transform', open && 'rotate-90')}
          aria-hidden="true"
        />
        <Wrench className="size-3.5 text-foreground/75" aria-hidden="true" />
        <span className="min-w-0 truncate font-mono text-[13px]">{call.name}</span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {call.decision && <PolicyActionBadge action={call.decision} />}
          <Badge tone={STATUS_TONES[call.status]} dot>
            {STATUS_LABELS[call.status]}
          </Badge>
          <span className="text-xs text-muted-foreground tabular">
            {formatLatency(call.latencyMs)}
          </span>
        </span>
      </button>
      {open && (
        <div className="space-y-3 border-t bg-black/[0.09] px-4 py-4">
          {(call.code ?? call.message) && (
            <p className="text-[13px] text-muted-foreground">
              {call.code && (
                <code className="mr-1.5 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-xs text-foreground/90">
                  {call.code}
                </code>
              )}
              {call.message}
            </p>
          )}
          {call.resumedAt && (
            <p className="text-xs text-muted-foreground">
              Resumed {formatRelative(call.resumedAt)} after the approval decision.
            </p>
          )}
          <CodeBlock label="Arguments" code={prettyJson(call.arguments)} maxHeight="max-h-48" />
          {call.result !== undefined && (
            <CodeBlock
              label="Result · untrusted upstream output"
              code={prettyJson(call.result)}
              maxHeight="max-h-64"
            />
          )}
        </div>
      )}
      <ApprovalControl
        call={call}
        onReview={() => {
          if (call.approvalRequestId) onReview(call.approvalRequestId);
        }}
      />
    </div>
  );
}

function Transcript({
  items,
  running,
  onReview,
}: {
  items: PlaygroundItem[];
  running: boolean;
  onReview: (approvalId: string) => void;
}) {
  return (
    <ol className="space-y-6" aria-label="Conversation">
      {items.map((item) => (
        <li key={item.id}>
          {item.kind === 'user' ? (
            <div className="flex justify-end">
              <p className="max-w-[88%] rounded-lg border bg-white/[0.065] px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap sm:max-w-[78%]">
                {item.text}
              </p>
            </div>
          ) : item.kind === 'assistant' ? (
            <div className="flex gap-3">
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border bg-white/[0.035]">
                <Bot className="size-4 text-muted-foreground" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <p
                  className="max-w-3xl text-sm leading-7 whitespace-pre-wrap"
                  data-testid="assistant-text"
                >
                  {item.text}
                </p>
                {item.model && (
                  <ModelIdentity model={item.model} className="mt-2 text-muted-foreground" />
                )}
              </div>
            </div>
          ) : item.kind === 'tool' ? (
            <div className="pl-0 sm:pl-11">
              <ToolCallCard call={item} onReview={onReview} />
            </div>
          ) : (
            <div className="pl-10" role="alert">
              <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-[oklch(0.8_0.12_25)]">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <p>
                    <code className="mr-1.5 font-mono text-xs">{item.code}</code>
                    {item.message}
                  </p>
                  {item.detail && <p className="mt-1 text-xs opacity-80">{item.detail}</p>}
                </div>
              </div>
            </div>
          )}
        </li>
      ))}
      {running && (
        <li
          className="flex items-center gap-3 pl-1 text-[13px] text-muted-foreground"
          role="status"
        >
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          The agent is working…
        </li>
      )}
    </ol>
  );
}

// ─── Session ────────────────────────────────────────────────────────────────

function Composer({
  disabled,
  pending,
  onSend,
}: {
  disabled: boolean;
  pending: boolean;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const submit = (event?: SyntheticEvent) => {
    event?.preventDefault();
    const value = text.trim();
    if (!value || disabled) return;
    onSend(value);
    setText('');
  };
  return (
    <form
      onSubmit={submit}
      className="flex items-end gap-2 rounded-lg border bg-white/[0.025] p-2 focus-within:border-white/25"
    >
      <Textarea
        aria-label="Message"
        rows={2}
        className="min-h-11 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0"
        maxLength={MAX_MESSAGE_LENGTH}
        placeholder={disabled ? 'Waiting…' : 'Ask the agent to use the CRM tools…'}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) submit(e);
        }}
      />
      <Button type="submit" size="icon" disabled={disabled || text.trim() === ''} aria-label="Send">
        {pending ? <LoaderCircle className="animate-spin" /> : <SendHorizontal />}
      </Button>
    </form>
  );
}

function SessionView({
  sessionId,
  agentKey,
  onEnd,
}: {
  sessionId: string;
  agentKey: string;
  onEnd: () => void;
}) {
  const queryClient = useQueryClient();
  const [reviewing, setReviewing] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const session = useQuery({
    queryKey: playgroundKey(sessionId),
    queryFn: ({ signal }) =>
      api.playgroundSession(sessionId, agentKey, signal).then((r) => r.session),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'RUNNING' ? 800 : status === 'AWAITING_APPROVAL' ? 5000 : false;
    },
    refetchOnWindowFocus: false,
    retry: false,
  });
  const setSession = (next: PlaygroundSession) => {
    queryClient.setQueryData(playgroundKey(sessionId), next);
  };

  const send = useMutation({
    mutationFn: (text: string) => api.sendPlaygroundMessage(sessionId, agentKey, text),
    onSuccess: ({ session: next }) => {
      setSession(next);
    },
  });
  const resume = useMutation({
    mutationFn: () => api.resumePlaygroundSession(sessionId, agentKey),
    onSuccess: ({ session: next }) => {
      setSession(next);
    },
  });

  const data = session.data;
  const itemCount = data?.items.length ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [itemCount, data?.status]);

  // A finished turn may have changed approvals, statistics and the audit log.
  const status = data?.status;
  useEffect(() => {
    if (status && status !== 'RUNNING') {
      void queryClient.invalidateQueries({ queryKey: ['stats'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.audit });
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals, exact: true });
    }
  }, [status, queryClient]);

  if (session.isPending) {
    return (
      <Card className="space-y-3 p-5">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-24 w-full" />
      </Card>
    );
  }
  if (session.isError) {
    const gone = session.error instanceof ApiError && session.error.code === 'SESSION_NOT_FOUND';
    return (
      <Card>
        <ErrorState
          error={session.error}
          title={gone ? 'This session has ended' : 'Could not load the session'}
          onRetry={gone ? onEnd : () => void session.refetch()}
        />
      </Card>
    );
  }

  const current = session.data;
  const running = current.status === 'RUNNING' || send.isPending || resume.isPending;
  const paused = current.items.filter(
    (i): i is PlaygroundToolCall => i.kind === 'tool' && i.status === 'PENDING_APPROVAL',
  );

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
      <Card className="flex min-h-[620px] min-w-0 flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
              Live session
            </p>
            <ModelIdentity model={current.model} className="mt-1 text-foreground" />
          </div>
          <Badge
            tone={
              current.status === 'AWAITING_APPROVAL'
                ? 'warning'
                : current.status === 'RUNNING'
                  ? 'info'
                  : 'success'
            }
            dot
          >
            {humanize(current.status)}
          </Badge>
        </div>
        <div
          ref={scroller}
          className="min-h-[360px] flex-1 overflow-y-auto px-4 py-6 sm:px-6"
          style={{ maxHeight: 'calc(100vh - 320px)' }}
        >
          {current.items.length === 0 ? (
            <EmptyState
              icon={Bot}
              title={`Chatting as ${current.agent.name}`}
              description="Every tool call the model makes is authorized by GateMCP. Try one of these:"
              action={
                <div className="flex max-w-xl flex-wrap justify-center gap-2">
                  {SUGGESTIONS.map((s) => (
                    <Button
                      key={s}
                      variant="outline"
                      size="xs"
                      disabled={running}
                      onClick={() => {
                        send.mutate(s);
                      }}
                    >
                      {s}
                    </Button>
                  ))}
                </div>
              }
            />
          ) : (
            <Transcript
              items={current.items}
              running={running}
              onReview={(id) => {
                setReviewing(id);
              }}
            />
          )}
        </div>

        <div className="space-y-3 border-t bg-card px-4 py-4">
          {current.status === 'AWAITING_APPROVAL' && (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/25 bg-warning/[0.06] px-3.5 py-2.5 sm:flex-row sm:items-center">
              <Hourglass
                className="hidden size-4 shrink-0 text-warning sm:block"
                aria-hidden="true"
              />
              <p className="flex-1 text-[13px]">
                The agent is paused:{' '}
                {paused.length === 1 ? 'one call needs' : `${paused.length} calls need`} a decision.
                Approve or reject, then resume. Approved calls run once, exactly as reviewed.
              </p>
              <Button
                size="sm"
                disabled={resume.isPending}
                onClick={() => {
                  resume.mutate();
                }}
              >
                {resume.isPending ? <LoaderCircle className="animate-spin" /> : <Play />}
                Resume agent
              </Button>
            </div>
          )}
          <InlineError error={send.error ?? resume.error} />
          <Composer
            disabled={running || current.status !== 'IDLE'}
            pending={send.isPending}
            onSend={(text) => {
              resume.reset();
              send.mutate(text);
            }}
          />
        </div>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Session</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2.5 text-[13px]">
              <SideDetail label="Agent">{current.agent.name}</SideDetail>
              <SideDetail label="Model">
                <ModelIdentity model={current.model} />
              </SideDetail>
              <SideDetail label="Status">
                <Badge
                  tone={
                    current.status === 'RUNNING'
                      ? 'primary'
                      : current.status === 'AWAITING_APPROVAL'
                        ? 'warning'
                        : 'neutral'
                  }
                  dot
                >
                  {humanize(current.status)}
                </Badge>
              </SideDetail>
              <SideDetail label="Started">{formatRelative(current.createdAt)}</SideDetail>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={onEnd}>
                <Plus /> New session
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <Link to={`/audit?agentId=${current.agent.id}`}>Audit trail</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>Tools offered to the model</CardTitle>
          </CardHeader>
          <CardContent>
            {current.tools.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">
                No tools: this agent has no policies that allow or require approval for any tool on
                an active server.
              </p>
            ) : (
              <ul className="space-y-2">
                {current.tools.map((tool) => (
                  <li
                    key={tool.name}
                    className="flex items-center justify-between gap-2 border-b border-border/60 py-1.5 last:border-0"
                  >
                    <span className="min-w-0 truncate font-mono text-xs" title={tool.name}>
                      {tool.name}
                    </span>
                    <PolicyActionBadge action={tool.access} />
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              {current.offerUnauthorizedTools
                ? 'Denied tools are offered on purpose, to show that the gateway refuses them whatever the model decides.'
                : 'Only tools this agent may call (or request) are offered.'}{' '}
              Access shown as of session start; every call is checked again.
            </p>
          </CardContent>
        </Card>
      </div>

      {reviewing && (
        <ApprovalDialog
          id={reviewing}
          onClose={() => {
            setReviewing(null);
          }}
        />
      )}
    </div>
  );
}

function SideDetail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </div>
  );
}

// ─── Setup ──────────────────────────────────────────────────────────────────

function StartSession({
  models,
  defaultModel,
  onStarted,
}: {
  models: string[];
  defaultModel: string;
  onStarted: (session: PlaygroundSession, agentKey: string) => void;
}) {
  const [agentKey, setAgentKey] = useState('');
  const [model, setModel] = useState(defaultModel);
  const [offerDenied, setOfferDenied] = useState(true);
  const start = useMutation({
    mutationFn: () =>
      api.createPlaygroundSession(agentKey.trim(), { model, offerUnauthorizedTools: offerDenied }),
    onSuccess: ({ session }) => {
      onStarted(session, agentKey.trim());
    },
  });

  return (
    <Card className="mx-auto max-w-xl overflow-hidden">
      <CardHeader>
        <div>
          <CardTitle>New agent session</CardTitle>
          <p className="mt-1 text-[13px] text-muted-foreground">
            The model acts as the agent whose API key you enter, through the same authorization,
            approval and audit pipeline as any MCP client.
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start.mutate();
          }}
        >
          <div className="flex items-center justify-between gap-3 rounded-md border bg-white/[0.025] px-3 py-2 text-xs text-muted-foreground">
            <span>Model provider</span>
            <span className="inline-flex items-center gap-2">
              <img src="/brands/openrouter.svg" alt="" className="size-4" /> OpenRouter
            </span>
          </div>
          <Field
            id="agent-key"
            label="Agent API key"
            hint="Kept only in this tab's memory and sent only to the GateMCP backend. Never sent to the model."
          >
            <div className="relative">
              <KeyRound
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="agent-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                className="pl-9 font-mono"
                placeholder="gmcp_…"
                value={agentKey}
                onChange={(e) => {
                  setAgentKey(e.target.value);
                }}
              />
            </div>
          </Field>
          <Field
            id="model"
            label="Model"
            hint="Configured on the backend; must support tool calling."
          >
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger id="model" className="font-mono text-[13px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {models.map((m) => (
                  <SelectItem key={m} value={m} className="font-mono text-[13px]">
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border bg-white/[0.015] p-3">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--color-primary)]"
              checked={offerDenied}
              onChange={(e) => {
                setOfferDenied(e.target.checked);
              }}
            />
            <span>
              <span className="block text-[13px] font-medium">Also offer denied tools</span>
              <span className="block text-xs text-muted-foreground">
                MCP clients never see tools a policy denies. Offering them here lets the model try,
                so you can watch the gateway block the call.
              </span>
            </span>
          </label>
          <InlineError error={start.error} />
          <Button type="submit" className="w-full" disabled={!agentKey.trim() || start.isPending}>
            {start.isPending ? <LoaderCircle className="animate-spin" /> : <Play />}
            Start session
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function PlaygroundPage() {
  const queryClient = useQueryClient();
  const [active, setActive] = useState<{ id: string; agentKey: string } | null>(null);
  const config = useQuery({
    queryKey: ['playground', 'config'],
    queryFn: ({ signal }) => api.playgroundConfig(signal),
  });

  return (
    <>
      <PageHeader
        title="Playground"
        description="An AI agent, your tools, and every policy decision in one live view."
      />
      {config.isPending ? (
        <Card className="mx-auto max-w-xl space-y-3 p-5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </Card>
      ) : config.isError ? (
        <Card>
          <ErrorState error={config.error} onRetry={() => void config.refetch()} />
        </Card>
      ) : !config.data.enabled ? (
        <Card>
          <EmptyState
            icon={FlaskConical}
            title="The playground is not configured"
            description={
              <>
                Set <code className="font-mono">OPENROUTER_API_KEY</code> in{' '}
                <code className="font-mono">backend/.env</code> and restart the backend. The key
                stays on the server.
              </>
            }
          />
        </Card>
      ) : active ? (
        <SessionView
          key={active.id}
          sessionId={active.id}
          agentKey={active.agentKey}
          onEnd={() => {
            queryClient.removeQueries({ queryKey: playgroundKey(active.id) });
            setActive(null);
          }}
        />
      ) : (
        <StartSession
          models={config.data.models.available}
          defaultModel={config.data.models.default}
          onStarted={(session, agentKey) => {
            queryClient.setQueryData(playgroundKey(session.id), session);
            setActive({ id: session.id, agentKey });
          }}
        />
      )}
    </>
  );
}
