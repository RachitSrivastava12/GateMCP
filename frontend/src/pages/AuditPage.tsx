import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight, LoaderCircle, RefreshCw, ScrollText, X } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { EventTypeBadge, ExecutionStatusBadge, PolicyActionBadge } from '@/components/StatusBadge';
import { describeEntry, EVENT_LABELS, policyActionLabel } from '@/lib/labels';
import { EmptyState, ErrorState, InlineError, TableSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, formatLatency, humanize } from '@/lib/format';
import { queryKeys, useAgents, useServers } from '@/lib/queries';
import type { AuditEntry, AuditEventType, ExecutionStatus, PolicyAction } from '@/lib/types';
import { cn } from '@/lib/utils';

const ALL = '__all__';
const EVENT_TYPES = Object.keys(EVENT_LABELS) as AuditEventType[];
const DECISIONS: PolicyAction[] = ['ALLOW', 'REQUIRE_APPROVAL', 'DENY'];
const EXECUTION: ExecutionStatus[] = ['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'NOT_EXECUTED'];
const SOURCES = ['GATEWAY', 'PLAYGROUND', 'DASHBOARD'] as const;
const FILTER_KEYS = [
  'eventType',
  'decision',
  'executionStatus',
  'source',
  'agentId',
  'serverId',
  'toolName',
  'approvalRequestId',
  'from',
  'to',
] as const;

/** datetime-local value (local time) → ISO string with offset, or undefined. */
function localToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Select
      value={value || ALL}
      onValueChange={(v) => {
        onChange(v === ALL ? '' : v);
      }}
    >
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All {label.toLowerCase()}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-3 py-1 text-[13px]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

function EntryDetails({ entry }: { entry: AuditEntry }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 px-5 py-3 md:grid-cols-2">
      <DetailRow label="Event ID">
        <code className="font-mono text-xs">{entry.id}</code>
      </DetailRow>
      <DetailRow label="Timestamp">{new Date(entry.createdAt).toISOString()}</DetailRow>
      <DetailRow label="Source">{humanize(entry.source)}</DetailRow>
      {entry.admin && <DetailRow label="Administrator">{entry.admin.email}</DetailRow>}
      {entry.action && (
        <DetailRow label="Action">
          <code className="font-mono text-xs">{entry.action}</code>
        </DetailRow>
      )}
      {entry.agentName && <DetailRow label="Agent">{entry.agentName}</DetailRow>}
      {entry.serverName && <DetailRow label="Server">{entry.serverName}</DetailRow>}
      {entry.toolName && (
        <DetailRow label="Tool">
          <code className="font-mono text-xs">{entry.toolName}</code>
        </DetailRow>
      )}
      {entry.policyDecision && (
        <DetailRow label="Decision">{policyActionLabel(entry.policyDecision)}</DetailRow>
      )}
      {entry.decisionReason && (
        <DetailRow label="Reason">
          <code className="font-mono text-xs">{entry.decisionReason}</code>
        </DetailRow>
      )}
      <DetailRow label="Execution">{humanize(entry.executionStatus)}</DetailRow>
      {entry.latencyMs !== null && (
        <DetailRow label="Latency">{formatLatency(entry.latencyMs)}</DetailRow>
      )}
      {entry.argumentsHash && (
        <DetailRow label="Arguments hash">
          <code className="font-mono text-xs">{entry.argumentsHash}</code>
        </DetailRow>
      )}
      {entry.approvalRequestId && (
        <DetailRow label="Approval request">
          <Link
            className="font-mono text-xs text-primary hover:underline"
            to={`/approvals?status=ALL&id=${entry.approvalRequestId}`}
          >
            {entry.approvalRequestId}
          </Link>
        </DetailRow>
      )}
      {entry.targetId && (
        <DetailRow label="Target ID">
          <code className="font-mono text-xs">{entry.targetId}</code>
        </DetailRow>
      )}
      {entry.errorCode && (
        <DetailRow label="Error code">
          <code className="font-mono text-xs text-[oklch(0.75_0.15_25)]">{entry.errorCode}</code>
        </DetailRow>
      )}
      {entry.errorMessage && <DetailRow label="Error">{entry.errorMessage}</DetailRow>}
    </dl>
  );
}

export function AuditPage() {
  const [params, setParams] = useSearchParams();
  const agents = useAgents();
  const servers = useServers();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [toolDraft, setToolDraft] = useState(params.get('toolName') ?? '');

  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Record<
    (typeof FILTER_KEYS)[number],
    string
  >;
  const activeCount = FILTER_KEYS.filter((k) => filters[k]).length;

  const setFilter = (key: (typeof FILTER_KEYS)[number], value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };

  const query = {
    ...Object.fromEntries(FILTER_KEYS.map((k) => [k, filters[k] || undefined])),
    from: localToIso(filters.from),
    to: localToIso(filters.to),
  };

  const audit = useInfiniteQuery({
    queryKey: [...queryKeys.audit, query],
    queryFn: ({ pageParam, signal }) =>
      api.listAuditLogs({ ...query, limit: '50', ...(pageParam && { cursor: pageParam }) }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  });
  const rows = audit.data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <>
      <PageHeader
        title="Audit logs"
        description="Every gateway decision, approval and administrator action. Arguments, results and credentials are never stored here, only hashes."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void audit.refetch()}
            disabled={audit.isFetching}
          >
            <RefreshCw className={cn(audit.isFetching && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <Card className="overflow-hidden">
        <div className="grid gap-2 border-b p-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          <FilterSelect
            label="Events"
            value={filters.eventType}
            onChange={(v) => {
              setFilter('eventType', v);
            }}
            options={EVENT_TYPES.map((t) => ({ value: t, label: EVENT_LABELS[t] }))}
          />
          <FilterSelect
            label="Decisions"
            value={filters.decision}
            onChange={(v) => {
              setFilter('decision', v);
            }}
            options={DECISIONS.map((d) => ({ value: d, label: policyActionLabel(d) }))}
          />
          <FilterSelect
            label="Outcomes"
            value={filters.executionStatus}
            onChange={(v) => {
              setFilter('executionStatus', v);
            }}
            options={EXECUTION.map((e) => ({ value: e, label: humanize(e) }))}
          />
          <FilterSelect
            label="Agents"
            value={filters.agentId}
            onChange={(v) => {
              setFilter('agentId', v);
            }}
            options={(agents.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
          />
          <FilterSelect
            label="Servers"
            value={filters.serverId}
            onChange={(v) => {
              setFilter('serverId', v);
            }}
            options={(servers.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          />
          <FilterSelect
            label="Sources"
            value={filters.source}
            onChange={(v) => {
              setFilter('source', v);
            }}
            options={SOURCES.map((s) => ({ value: s, label: humanize(s) }))}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setFilter('toolName', toolDraft.trim());
            }}
          >
            <Input
              className="h-8 font-mono text-[13px]"
              placeholder="Exact tool name ↵"
              aria-label="Tool name"
              value={toolDraft}
              maxLength={255}
              onChange={(e) => {
                setToolDraft(e.target.value);
              }}
              onBlur={() => {
                setFilter('toolName', toolDraft.trim());
              }}
            />
          </form>
          <Input
            type="datetime-local"
            className="h-8 text-[13px]"
            aria-label="From"
            title="From"
            value={filters.from}
            onChange={(e) => {
              setFilter('from', e.target.value);
            }}
          />
          <Input
            type="datetime-local"
            className="h-8 text-[13px]"
            aria-label="To"
            title="To"
            value={filters.to}
            onChange={(e) => {
              setFilter('to', e.target.value);
            }}
          />
          {activeCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-start"
              onClick={() => {
                setToolDraft('');
                setParams(new URLSearchParams(), { replace: true });
              }}
            >
              <X /> Clear {activeCount} filter{activeCount === 1 ? '' : 's'}
            </Button>
          )}
        </div>
        {filters.approvalRequestId && (
          <div className="flex items-center gap-2 border-b bg-primary/[0.05] px-4 py-2 text-xs">
            <span className="text-muted-foreground">Approval request</span>
            <code className="font-mono">{filters.approvalRequestId}</code>
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto"
              onClick={() => {
                setFilter('approvalRequestId', '');
              }}
            >
              <X /> Remove
            </Button>
          </div>
        )}

        {audit.isError && rows.length > 0 && !audit.isFetchNextPageError && (
          <div className="border-b p-3">
            <InlineError error={audit.error} />
          </div>
        )}
        {audit.isPending ? (
          <TableSkeleton rows={8} columns={5} />
        ) : audit.isError && rows.length === 0 ? (
          <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title={activeCount > 0 ? 'No events match these filters' : 'No audit events yet'}
            description={
              activeCount > 0
                ? undefined
                : 'Gateway calls and administrator actions are recorded here.'
            }
          />
        ) : (
          <>
            <Table
              className={cn(
                audit.isFetching && !audit.isFetchingNextPage && 'opacity-70 transition-opacity',
              )}
            >
              <TableHeader>
                <TableRow>
                  <TableHead className="w-0 pr-0">
                    <span className="sr-only">Expand</span>
                  </TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Subject</TableHead>
                  <TableHead>Decision</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead className="text-right">Latency</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((entry) => {
                  const open = expanded === entry.id;
                  return (
                    <Fragment key={entry.id}>
                      <TableRow
                        className={cn('cursor-pointer', open && 'bg-white/[0.025]')}
                        onClick={() => {
                          setExpanded(open ? null : entry.id);
                        }}
                      >
                        <TableCell className="pr-0">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={open ? 'Collapse event' : 'Expand event'}
                            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                          >
                            <ChevronRight
                              className={cn('size-4 transition-transform', open && 'rotate-90')}
                            />
                          </button>
                        </TableCell>
                        <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular">
                          {formatDateTime(entry.createdAt)}
                        </TableCell>
                        <TableCell>
                          <EventTypeBadge type={entry.eventType} />
                        </TableCell>
                        <TableCell className="max-w-[320px]">
                          <p className="truncate text-[13px]">{describeEntry(entry)}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {entry.eventType === 'ADMIN_ACTION'
                              ? (entry.admin?.email ?? 'Administrator')
                              : (entry.agentName ?? '—')}
                          </p>
                        </TableCell>
                        <TableCell>
                          {entry.policyDecision ? (
                            <PolicyActionBadge action={entry.policyDecision} />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {entry.eventType === 'ADMIN_ACTION' ? (
                            <Badge>{humanize(entry.source)}</Badge>
                          ) : (
                            <ExecutionStatusBadge status={entry.executionStatus} />
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs text-muted-foreground tabular">
                          {formatLatency(entry.latencyMs)}
                        </TableCell>
                      </TableRow>
                      {open && (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={7} className="bg-black/20 p-0">
                            <EntryDetails entry={entry} />
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
            {(audit.hasNextPage || audit.isFetchNextPageError) && (
              <div className="flex flex-col items-center gap-1 border-t p-3">
                {audit.isFetchNextPageError && (
                  <p className="text-xs text-[oklch(0.75_0.15_25)]">{errorMessage(audit.error)}</p>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={audit.isFetchingNextPage}
                  onClick={() => void audit.fetchNextPage()}
                >
                  {audit.isFetchingNextPage && <LoaderCircle className="animate-spin" />}
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
