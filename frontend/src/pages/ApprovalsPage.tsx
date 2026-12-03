import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Clock,
  Fingerprint,
  Inbox,
  LoaderCircle,
  RefreshCw,
  ScrollText,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { CodeBlock } from '@/components/CodeBlock';
import { CopyButton } from '@/components/CopyButton';
import { PageHeader } from '@/components/PageHeader';
import { ApprovalStatusBadge } from '@/components/StatusBadge';
import { EmptyState, ErrorState, InlineError, TableSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, formatRelative, humanize, prettyJson, shortHash } from '@/lib/format';
import { queryKeys } from '@/lib/queries';
import type { Approval, ApprovalDetail, ApprovalStatus } from '@/lib/types';
import { cn } from '@/lib/utils';

const FILTERS: { value: ApprovalStatus | 'ALL'; label: string }[] = [
  { value: 'PENDING', label: 'Pending' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'EXECUTED', label: 'Executed' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'ALL', label: 'All' },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [intervalMs]);
  return now;
}

function Countdown({ expiresAt }: { expiresAt: string }) {
  const now = useNow();
  const remaining = Math.max(0, new Date(expiresAt).getTime() - now);
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  const urgent = remaining < 5 * 60_000;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-xs tabular',
        urgent ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <Clock className="size-3" aria-hidden="true" />
      {remaining === 0
        ? 'Expired'
        : minutes >= 60
          ? `${Math.floor(minutes / 60)}h ${minutes % 60}m left`
          : `${minutes}:${String(seconds).padStart(2, '0')} left`}
    </span>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px]">{children}</dd>
    </div>
  );
}

// ─── Detail and decision ────────────────────────────────────────────────────

export function ApprovalDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const detail = useQuery({
    queryKey: queryKeys.approval(id),
    queryFn: ({ signal }) => api.getApproval(id, signal).then((r) => r.approval),
    // Arguments may be sensitive: do not keep them cached after the dialog closes.
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const decide = useMutation({
    mutationFn: ({
      approval,
      decision,
    }: {
      approval: ApprovalDetail;
      decision: 'approve' | 'reject';
    }) =>
      api.decideApproval(approval.id, decision, {
        // Always bind the decision to the exact arguments that were reviewed.
        argumentsHash: approval.argumentsHash,
        ...(note.trim() && { note: note.trim() }),
      }),
    onSuccess: ({ approval }, { decision }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
      void queryClient.invalidateQueries({ queryKey: ['stats'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.audit });
      toast.success(decision === 'approve' ? 'Request approved' : 'Request rejected', {
        description:
          decision === 'approve'
            ? `${approval.agent.name} may now execute ${approval.gatewayToolName} once.`
            : `${approval.gatewayToolName} will not run.`,
      });
      onClose();
    },
    onError: () => {
      // The request may have changed (decided elsewhere, expired): reload it.
      void detail.refetch();
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
    },
  });

  const now = useNow();
  const approval = detail.data;
  const pending =
    approval !== undefined &&
    approval.status === 'PENDING' &&
    new Date(approval.expiresAt).getTime() > now;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !decide.isPending) onClose();
      }}
    >
      <DialogContent size="xl">
        <DialogHeader
          icon={<ShieldAlert />}
          title={approval ? approval.gatewayToolName : 'Approval request'}
          description={
            approval
              ? `Requested by ${approval.agent.name} ${formatRelative(approval.createdAt)}`
              : 'Loading request…'
          }
        />
        <DialogBody className="space-y-5">
          {detail.isPending ? (
            <TableSkeleton rows={4} columns={3} />
          ) : detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <ApprovalStatusBadge status={detail.data.status} />
                {detail.data.status === 'PENDING' && (
                  <Countdown expiresAt={detail.data.expiresAt} />
                )}
                {detail.data.executionOutcome && (
                  <Badge tone={detail.data.executionOutcome === 'SUCCEEDED' ? 'success' : 'danger'}>
                    {humanize(detail.data.executionOutcome)}
                  </Badge>
                )}
                {!detail.data.binding.executable && <Badge tone="danger">Not executable</Badge>}
              </div>

              <dl className="grid grid-cols-2 gap-4 rounded-lg border bg-white/[0.015] p-4 sm:grid-cols-4">
                <Detail label="Agent">{detail.data.agent.name}</Detail>
                <Detail label="Server">{detail.data.server.name}</Detail>
                <Detail label="Upstream tool">
                  <span className="font-mono">{detail.data.toolName}</span>
                </Detail>
                <Detail label="Expires">{formatDateTime(detail.data.expiresAt)}</Detail>
                <Detail label="Requested">{formatDateTime(detail.data.createdAt)}</Detail>
                <Detail label="Decided">
                  {detail.data.decidedAt
                    ? `${formatDateTime(detail.data.decidedAt)}${detail.data.decidedBy ? ` · ${detail.data.decidedBy.email}` : ''}`
                    : '—'}
                </Detail>
                <Detail label="Executed">{formatDateTime(detail.data.completedAt)}</Detail>
                <Detail label="Request ID">
                  <span className="font-mono text-xs">{shortHash(detail.data.id, 8)}</span>
                </Detail>
              </dl>

              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-medium">Arguments</h3>
                  <span className="text-xs text-muted-foreground">
                    The exact arguments bound to this request
                  </span>
                </div>
                <CodeBlock code={prettyJson(detail.data.arguments)} maxHeight="max-h-72" />
                <div className="mt-2 flex items-center gap-2 rounded-md border bg-white/[0.015] px-3 py-1.5 text-xs">
                  <Fingerprint
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="text-muted-foreground">SHA-256</span>
                  <code className="min-w-0 flex-1 truncate font-mono" data-testid="arguments-hash">
                    {detail.data.argumentsHash}
                  </code>
                  <CopyButton
                    value={detail.data.argumentsHash}
                    label="Copy arguments hash"
                    className="size-6"
                  />
                </div>
              </section>

              {detail.data.decisionNote && (
                <section>
                  <h3 className="mb-1.5 text-[13px] font-medium">Decision note</h3>
                  <p className="rounded-lg border bg-white/[0.015] p-3 text-[13px] whitespace-pre-wrap">
                    {detail.data.decisionNote}
                  </p>
                </section>
              )}

              {(detail.data.errorCode ?? detail.data.errorMessage) && (
                <InlineError
                  message={[detail.data.errorCode, detail.data.errorMessage]
                    .filter(Boolean)
                    .join(': ')}
                />
              )}

              {detail.data.result !== null && detail.data.result !== undefined && (
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <h3 className="text-[13px] font-medium">Stored result</h3>
                    <span className="text-xs text-muted-foreground">
                      Untrusted upstream output, shown as text
                    </span>
                  </div>
                  <CodeBlock code={prettyJson(detail.data.result)} maxHeight="max-h-64" />
                </section>
              )}

              <section className="rounded-lg border bg-white/[0.015] p-3.5">
                <h3 className="mb-2 text-[13px] font-medium">Binding</h3>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  <li>
                    {detail.data.binding.boundToAgentKey
                      ? 'Bound to the API key that made the request; rotating the key revokes it.'
                      : 'No agent key binding.'}
                  </li>
                  <li>
                    Server configuration{' '}
                    <code className="font-mono text-foreground/80">
                      {shortHash(detail.data.binding.serverConfigHash)}
                    </code>
                    {' · '}tool schema{' '}
                    <code className="font-mono text-foreground/80">
                      {shortHash(detail.data.binding.toolSchemaHash)}
                    </code>
                  </li>
                </ul>
              </section>

              {pending && (
                <div className="space-y-1.5">
                  <Label htmlFor="decision-note">Note (optional)</Label>
                  <Textarea
                    id="decision-note"
                    rows={2}
                    maxLength={1000}
                    value={note}
                    placeholder="Recorded with the decision"
                    onChange={(e) => {
                      setNote(e.target.value);
                    }}
                  />
                </div>
              )}
              <InlineError error={decide.error} />
            </>
          )}
        </DialogBody>
        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" size="sm" asChild>
            <Link to={`/audit?approvalRequestId=${id}`}>
              <ScrollText /> Audit trail
            </Link>
          </Button>
          {pending ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                variant="outline"
                className="hover:border-destructive/50 hover:text-[oklch(0.75_0.15_25)]"
                disabled={decide.isPending}
                onClick={() => {
                  decide.mutate({ approval, decision: 'reject' });
                }}
              >
                {decide.isPending && decide.variables.decision === 'reject' ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <X />
                )}
                Reject
              </Button>
              <Button
                variant="success"
                disabled={decide.isPending || !approval.binding.executable}
                onClick={() => {
                  decide.mutate({ approval, decision: 'approve' });
                }}
              >
                {decide.isPending && decide.variables.decision === 'approve' ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Check />
                )}
                Approve
              </Button>
            </div>
          ) : (
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export function ApprovalsPage() {
  const [params, setParams] = useSearchParams();
  const statusParam = params.get('status');
  const filter = FILTERS.some((f) => f.value === statusParam)
    ? (statusParam as ApprovalStatus | 'ALL')
    : 'PENDING';
  const openId = params.get('id');
  const selected = openId && UUID.test(openId) ? openId : null;

  const setParam = (key: string, value: string | null) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  const approvals = useInfiniteQuery({
    queryKey: [...queryKeys.approvals, 'list', filter],
    queryFn: ({ pageParam, signal }) =>
      api.listApprovals(
        { ...(filter !== 'ALL' && { status: filter }), limit: 25, cursor: pageParam },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: filter === 'PENDING' ? 10_000 : false,
  });

  const rows: Approval[] = approvals.data?.pages.flatMap((p) => p.approvals) ?? [];
  const nextPageError = approvals.isFetchNextPageError ? approvals.error : null;

  return (
    <>
      <PageHeader
        title="Approvals"
        description="Tool calls that a policy holds for human review. Approving lets the agent execute the exact arguments once."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void approvals.refetch()}
            disabled={approvals.isFetching}
          >
            <RefreshCw className={cn(approvals.isFetching && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <Tabs
        value={filter}
        onValueChange={(v) => {
          setParam('status', v === 'PENDING' ? null : v);
        }}
        className="mb-4"
      >
        <TabsList>
          {FILTERS.map((f) => (
            <TabsTrigger key={f.value} value={f.value}>
              {f.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <Card className="overflow-hidden">
        {approvals.isPending ? (
          <TableSkeleton columns={5} />
        ) : approvals.isError ? (
          <ErrorState error={approvals.error} onRetry={() => void approvals.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title={filter === 'PENDING' ? 'No pending approvals' : 'No approval requests'}
            description={
              filter === 'PENDING'
                ? 'Calls to tools with a "Require approval" policy will wait here for review. This list refreshes automatically.'
                : 'Nothing matches this status.'
            }
          />
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tool</TableHead>
                  <TableHead>Agent</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Requested</TableHead>
                  <TableHead>Arguments</TableHead>
                  <TableHead className="w-0">
                    <span className="sr-only">Review</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((approval) => (
                  <TableRow
                    key={approval.id}
                    className="cursor-pointer"
                    onClick={() => {
                      setParam('id', approval.id);
                    }}
                  >
                    <TableCell>
                      <p className="font-mono text-[13px] font-medium">
                        {approval.gatewayToolName}
                      </p>
                      <p className="text-xs text-muted-foreground">{approval.server.name}</p>
                    </TableCell>
                    <TableCell className="text-[13px]">{approval.agent.name}</TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <ApprovalStatusBadge status={approval.status} />
                        {approval.status === 'PENDING' && (
                          <Countdown expiresAt={approval.expiresAt} />
                        )}
                      </div>
                    </TableCell>
                    <TableCell
                      className="text-[13px] whitespace-nowrap text-muted-foreground"
                      title={formatDateTime(approval.createdAt)}
                    >
                      {formatRelative(approval.createdAt)}
                    </TableCell>
                    <TableCell>
                      <code className="font-mono text-xs text-muted-foreground">
                        {shortHash(approval.argumentsHash)}
                      </code>
                    </TableCell>
                    <TableCell>
                      <Button
                        variant={approval.status === 'PENDING' ? 'default' : 'outline'}
                        size="xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          setParam('id', approval.id);
                        }}
                      >
                        {approval.status === 'PENDING' ? 'Review' : 'View'}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {approvals.hasNextPage && (
              <div className="flex justify-center border-t p-3">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={approvals.isFetchingNextPage}
                  onClick={() => void approvals.fetchNextPage()}
                >
                  {approvals.isFetchingNextPage && <LoaderCircle className="animate-spin" />}
                  Load more
                </Button>
              </div>
            )}
            {nextPageError && (
              <p className="border-t p-3 text-center text-xs text-[oklch(0.75_0.15_25)]">
                {errorMessage(nextPageError)}
              </p>
            )}
          </>
        )}
      </Card>

      {selected && (
        <ApprovalDialog
          key={selected}
          id={selected}
          onClose={() => {
            setParam('id', null);
          }}
        />
      )}
    </>
  );
}
