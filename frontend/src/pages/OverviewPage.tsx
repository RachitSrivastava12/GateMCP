import {
  Activity,
  Bot,
  CircleCheck,
  Clock,
  Inbox,
  Plug,
  RefreshCw,
  ShieldHalf,
  ShieldX,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ActivityFeed } from '@/components/ActivityFeed';
import { PageHeader } from '@/components/PageHeader';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatLatency, formatNumber, formatPercent, formatRelative } from '@/lib/format';
import { useStats } from '@/lib/queries';
import type { DashboardStats, StatsRange } from '@/lib/types';
import { cn } from '@/lib/utils';

const RANGE_LABELS: Record<StatsRange, string> = {
  '24h': 'last 24 hours',
  '7d': 'last 7 days',
  '30d': 'last 30 days',
};

const SERIES = [
  { key: 'allowed', label: 'Allowed', color: 'var(--chart-allowed)' },
  { key: 'approvalRequired', label: 'Approval required', color: 'var(--chart-approval)' },
  { key: 'denied', label: 'Denied', color: 'var(--chart-denied)' },
  { key: 'failed', label: 'Failed', color: 'var(--chart-failed)' },
] as const;

function Metric({
  label,
  value,
  icon: Icon,
  sub,
  tone = 'default',
  to,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  sub?: ReactNode;
  tone?: 'default' | 'success' | 'danger' | 'warning';
  to?: string;
}) {
  const toneClass = {
    default: 'text-muted-foreground',
    success: 'text-success',
    danger: 'text-destructive',
    warning: 'text-warning',
  }[tone];
  const body = (
    <Card
      className={cn(
        'relative h-full overflow-hidden p-4 sm:p-5',
        to && 'transition-colors hover:bg-white/[0.02] hover:border-white/20',
      )}
    >
      <div className="flex items-center justify-between">
        <p className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground" title={label}>
          {label}
        </p>
        <Icon className={cn('size-4 shrink-0', toneClass)} aria-hidden="true" />
      </div>
      <p className="mt-3 font-mono text-[27px] font-medium tracking-[-0.04em] tabular">{value}</p>
      {sub && <p className="mt-1 truncate text-xs text-muted-foreground">{sub}</p>}
    </Card>
  );
  return to ? (
    <Link
      to={to}
      className="block rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {body}
    </Link>
  ) : (
    body
  );
}

function formatBucket(value: string, bucket: DashboardStats['bucket']): string {
  const date = new Date(value);
  return bucket === 'hour'
    ? date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function TrafficChart({ stats }: { stats: DashboardStats }) {
  const total = stats.series.reduce(
    (sum, p) => sum + p.allowed + p.denied + p.approvalRequired + p.failed,
    0,
  );
  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div>
          <CardTitle>Gateway traffic</CardTitle>
          <CardDescription>
            Decisions per {stats.bucket}, {RANGE_LABELS[stats.range]}
          </CardDescription>
        </div>
        <ul className="hidden flex-wrap justify-end gap-x-3 gap-y-1 sm:flex">
          {SERIES.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                className="size-2 rounded-sm"
                style={{ background: s.color }}
                aria-hidden="true"
              />
              {s.label}
            </li>
          ))}
        </ul>
      </CardHeader>
      <CardContent className="h-64 pr-2 pl-0">
        {total === 0 ? (
          <EmptyState
            icon={Activity}
            title="No gateway traffic in this period"
            description="Tool calls made through the gateway will appear here."
            className="h-full py-0"
          />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={stats.series} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <defs>
                {SERIES.map((s) => (
                  <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.14} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid vertical={false} stroke="oklch(1 0 0 / 6%)" />
              <XAxis
                dataKey="bucket"
                tickFormatter={(v: string) => formatBucket(v, stats.bucket)}
                tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                minTickGap={28}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={36}
              />
              <ChartTooltip
                cursor={{ stroke: 'oklch(1 0 0 / 15%)' }}
                contentStyle={{
                  background: 'var(--popover)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  fontSize: 12,
                }}
                labelStyle={{ color: 'var(--muted-foreground)', marginBottom: 4 }}
                labelFormatter={(v) => (typeof v === 'string' ? new Date(v).toLocaleString() : '')}
              />
              {SERIES.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stackId="1"
                  stroke={s.color}
                  strokeWidth={1.75}
                  fill={`url(#fill-${s.key})`}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
}

function Breakdown({
  title,
  rows,
}: {
  title: string;
  rows: { label: string; value: number; color: string }[];
}) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <p className="text-[13px] font-medium">{title}</p>
        <p className="text-xs text-muted-foreground tabular">{formatNumber(total)} total</p>
      </div>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        {total > 0 &&
          rows.map((r) =>
            r.value > 0 ? (
              <div
                key={r.label}
                style={{ width: `${(r.value / total) * 100}%`, background: r.color }}
              />
            ) : null,
          )}
      </div>
      <ul className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-2 text-xs">
            <span
              className="size-2 rounded-sm"
              style={{ background: r.color }}
              aria-hidden="true"
            />
            <span className="text-muted-foreground">{r.label}</span>
            <span className="ml-auto font-medium tabular">{formatNumber(r.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading overview">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-[104px] rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Skeleton className="h-80 rounded-xl lg:col-span-2" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
    </div>
  );
}

export function OverviewPage() {
  const [range, setRange] = useState<StatsRange>('24h');
  const stats = useStats(range);
  const data = stats.data;

  return (
    <>
      <PageHeader
        title="Overview"
        description="The control layer for AI agents. Live activity from your gateway audit log."
        actions={
          <>
            {data && (
              <span className="hidden text-xs text-muted-foreground sm:inline">
                Updated {formatRelative(data.generatedAt)}
              </span>
            )}
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="Refresh statistics"
              onClick={() => void stats.refetch()}
              disabled={stats.isFetching}
            >
              <RefreshCw className={cn(stats.isFetching && 'animate-spin')} />
            </Button>
            <Tabs
              value={range}
              onValueChange={(v) => {
                setRange(v as StatsRange);
              }}
            >
              <TabsList>
                <TabsTrigger value="24h">24h</TabsTrigger>
                <TabsTrigger value="7d">7d</TabsTrigger>
                <TabsTrigger value="30d">30d</TabsTrigger>
              </TabsList>
            </Tabs>
          </>
        }
      />

      {stats.isPending ? (
        <OverviewSkeleton />
      ) : stats.isError ? (
        <Card>
          <ErrorState error={stats.error} onRetry={() => void stats.refetch()} />
        </Card>
      ) : data ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric
              label="Tool calls"
              icon={Activity}
              value={formatNumber(data.activity.toolCalls)}
              sub={RANGE_LABELS[range]}
              to="/audit?eventType=TOOL_CALL"
            />
            <Metric
              label="Allowed"
              icon={CircleCheck}
              tone="success"
              value={formatNumber(data.activity.allowed)}
              sub={
                data.activity.toolCalls === 0
                  ? 'No tool calls in period'
                  : `${formatPercent(data.activity.allowed, data.activity.toolCalls)} of tool calls`
              }
              to="/audit?decision=ALLOW"
            />
            <Metric
              label="Denied"
              icon={ShieldX}
              tone="danger"
              value={formatNumber(data.activity.denied)}
              sub="Blocked before reaching upstream"
              to="/audit?decision=DENY"
            />
            <Metric
              label="Pending approvals"
              icon={Inbox}
              tone={data.approvals.pending > 0 ? 'warning' : 'default'}
              value={formatNumber(data.approvals.pending)}
              sub={`${formatNumber(data.activity.approvalRequested)} requested in period`}
              to="/approvals"
            />
            <Metric
              label="Executions succeeded"
              icon={CircleCheck}
              tone="success"
              value={formatNumber(data.activity.executions.succeeded)}
              sub={`${formatNumber(data.activity.executions.notExecuted)} not executed`}
              to="/audit?executionStatus=SUCCEEDED"
            />
            <Metric
              label="Execution failures"
              icon={TriangleAlert}
              tone={data.activity.executionFailures > 0 ? 'danger' : 'default'}
              value={formatNumber(data.activity.executionFailures)}
              sub={`${formatNumber(data.activity.executions.timedOut)} timed out`}
              to="/audit?executionStatus=FAILED"
            />
            <Metric
              label="Latency p50"
              icon={Clock}
              value={formatLatency(data.latency.p50Ms)}
              sub={`avg ${formatLatency(data.latency.avgMs)} · ${formatNumber(data.latency.count)} ${data.latency.count === 1 ? 'sample' : 'samples'}`}
            />
            <Metric
              label="Latency p95"
              icon={Clock}
              value={formatLatency(data.latency.p95Ms)}
              sub={`max ${formatLatency(data.latency.maxMs)}`}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <TrafficChart stats={data} />
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Configuration</CardTitle>
                  <CardDescription>Current gateway inventory</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <Link
                    to="/servers"
                    className="rounded-lg border bg-white/[0.02] p-3 transition-colors hover:border-white/15"
                  >
                    <Plug className="size-4 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-2 text-lg font-semibold tabular">
                      {data.servers.active}
                      <span className="text-sm font-normal text-muted-foreground">
                        /{data.servers.total}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">Servers active</p>
                  </Link>
                  <Link
                    to="/agents"
                    className="rounded-lg border bg-white/[0.02] p-3 transition-colors hover:border-white/15"
                  >
                    <Bot className="size-4 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-2 text-lg font-semibold tabular">
                      {data.agents.active}
                      <span className="text-sm font-normal text-muted-foreground">
                        /{data.agents.total}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">Agents active</p>
                  </Link>
                </div>
                <Breakdown
                  title="Policies"
                  rows={[
                    { label: 'Allow', value: data.policies.allow, color: 'var(--chart-allowed)' },
                    {
                      label: 'Approval',
                      value: data.policies.requireApproval,
                      color: 'var(--chart-approval)',
                    },
                    { label: 'Deny', value: data.policies.deny, color: 'var(--chart-denied)' },
                  ]}
                />
                <Breakdown
                  title="Approval requests"
                  rows={[
                    {
                      label: 'Pending',
                      value: data.approvals.pending,
                      color: 'var(--chart-approval)',
                    },
                    {
                      label: 'Executed',
                      value: data.approvals.executed,
                      color: 'var(--chart-allowed)',
                    },
                    {
                      label: 'Approved',
                      value: data.approvals.approved + data.approvals.executing,
                      color: 'var(--info)',
                    },
                    {
                      label: 'Rejected',
                      value: data.approvals.rejected,
                      color: 'var(--chart-denied)',
                    },
                    { label: 'Failed', value: data.approvals.failed, color: 'var(--chart-failed)' },
                    {
                      label: 'Expired',
                      value: data.approvals.expired,
                      color: 'var(--muted-foreground)',
                    },
                  ]}
                />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <div>
                <CardTitle>Recent activity</CardTitle>
                <CardDescription>The latest audit events</CardDescription>
              </div>
              <Button variant="ghost" size="sm" asChild>
                <Link to="/audit">View all</Link>
              </Button>
            </CardHeader>
            <CardContent className="px-3">
              {data.recentActivity.length === 0 ? (
                <EmptyState
                  icon={ShieldHalf}
                  title="No activity yet"
                  description="Register an MCP server, create an agent and add policies to start routing tool calls."
                  action={
                    <Button size="sm" asChild>
                      <Link to="/servers">Add an MCP server</Link>
                    </Button>
                  }
                />
              ) : (
                <ActivityFeed entries={data.recentActivity} />
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}
    </>
  );
}
