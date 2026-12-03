import { useQuery } from '@tanstack/react-query';
import { KeyRound, LogOut, Plug, Server, UserRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '@/auth/session';
import { CodeBlock } from '@/components/CodeBlock';
import { CopyButton } from '@/components/CopyButton';
import { PageHeader } from '@/components/PageHeader';
import { ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { API_BASE_URL, ApiError, api, fetchHealth } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/format';
import { queryKeys, useAgents } from '@/lib/queries';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-[13px] sm:text-right">{children}</dd>
    </div>
  );
}

function AccountCard() {
  const { session, signOut } = useAuth();
  const me = useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => api.me(signal).then((r) => r.admin),
  });
  const expiresAt = session?.expiresAt;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            <UserRound className="size-4 text-muted-foreground" aria-hidden="true" /> Account
          </CardTitle>
          <CardDescription>The signed-in administrator</CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            signOut('manual');
          }}
        >
          <LogOut /> Sign out
        </Button>
      </CardHeader>
      <CardContent>
        {me.isPending ? (
          <div className="space-y-3 py-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        ) : me.isError ? (
          <ErrorState error={me.error} onRetry={() => void me.refetch()} className="py-6" />
        ) : (
          <dl className="divide-y">
            <Row label="Email">{me.data.email}</Row>
            <Row label="Administrator since">{formatDateTime(me.data.createdAt)}</Row>
            <Row label="Last sign-in">{formatDateTime(me.data.lastLoginAt)}</Row>
            <Row label="Session expires">
              {expiresAt ? `${formatDateTime(expiresAt)} (${formatRelative(expiresAt)})` : '—'}
            </Row>
            <Row label="Session storage">
              <Badge tone="success">Memory only</Badge>
            </Row>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function SystemCard() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => fetchHealth(signal),
    refetchInterval: 30_000,
    retry: false,
  });
  // HTTP 503 from /health: the API is up but the database is unreachable.
  const degraded = health.error instanceof ApiError && health.error.status === 503;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            <Server className="size-4 text-muted-foreground" aria-hidden="true" /> System
          </CardTitle>
          <CardDescription>Backend reachability, checked every 30 seconds</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <Row label="API">
            <span className="inline-flex items-center gap-1">
              <code className="font-mono text-xs">{API_BASE_URL}</code>
              <CopyButton value={API_BASE_URL} label="Copy API URL" className="size-6" />
            </span>
          </Row>
          <Row label="Backend">
            {health.isPending ? (
              <Skeleton className="ml-auto h-5 w-16" />
            ) : health.isError ? (
              degraded ? (
                <Badge tone="warning" dot>
                  Degraded
                </Badge>
              ) : (
                <Badge tone="danger" dot>
                  Unreachable
                </Badge>
              )
            ) : (
              <Badge tone="success" dot>
                Healthy
              </Badge>
            )}
          </Row>
          <Row label="Database">
            {health.isPending ? (
              <Skeleton className="ml-auto h-5 w-16" />
            ) : health.data?.database === 'ok' ? (
              <Badge tone="success" dot>
                Connected
              </Badge>
            ) : degraded ? (
              <Badge tone="danger" dot>
                Unavailable
              </Badge>
            ) : (
              <span className="text-muted-foreground">Unknown</span>
            )}
          </Row>
          <Row label="Last check">{health.data ? formatRelative(health.data.timestamp) : '—'}</Row>
        </dl>
      </CardContent>
    </Card>
  );
}

function IntegrationCard() {
  const agents = useAgents();
  const [agentId, setAgentId] = useState('');
  const agent = agents.data?.find((a) => a.id === agentId) ?? agents.data?.[0];
  const gatewayUrl = `${API_BASE_URL}/mcp`;
  const keyPlaceholder = agent ? `${agent.apiKeyPrefix}…` : 'gmcp_…';

  const claudeCode = `claude mcp add --transport http gatemcp ${gatewayUrl} \\
  --header "Authorization: Bearer $GATEMCP_API_KEY"`;
  const jsonConfig = JSON.stringify(
    {
      mcpServers: {
        gatemcp: {
          type: 'http',
          url: gatewayUrl,
          headers: { Authorization: 'Bearer ${GATEMCP_API_KEY}' },
        },
      },
    },
    null,
    2,
  );
  const curl = `# List the tools this agent may call
curl -s ${gatewayUrl} \\
  -H "Authorization: Bearer $GATEMCP_API_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
  const approvalFlow = `# 1. A tools/call that needs approval returns isError with
#    _meta["gatemcp/notice"] = { status: "PENDING_APPROVAL", approvalRequestId, expiresAt }

# 2. Poll the request until an administrator decides
curl -s ${API_BASE_URL}/api/agent/approvals/$APPROVAL_ID \\
  -H "Authorization: Bearer $GATEMCP_API_KEY"

# 3. Once APPROVED, execute it (at most once, with the same key)
curl -s -X POST ${API_BASE_URL}/api/agent/approvals/$APPROVAL_ID/execute \\
  -H "Authorization: Bearer $GATEMCP_API_KEY"`;

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="flex-col sm:flex-row">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Plug className="size-4 text-muted-foreground" aria-hidden="true" /> Connect an MCP
            client
          </CardTitle>
          <CardDescription>
            The gateway is a Streamable HTTP MCP endpoint. Tools appear as{' '}
            <code className="font-mono">namespace__tool</code>, filtered by the agent&apos;s
            policies.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col gap-3 rounded-lg border bg-white/[0.015] p-3.5 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted-foreground">Gateway endpoint</p>
            <div className="flex items-center gap-1">
              <code className="truncate font-mono text-[13px]">{gatewayUrl}</code>
              <CopyButton value={gatewayUrl} label="Copy gateway URL" className="size-6" />
            </div>
          </div>
          {agents.data && agents.data.length > 0 && (
            <div className="sm:w-60">
              <p className="mb-1 text-xs text-muted-foreground">Agent</p>
              <Select value={agent?.id ?? ''} onValueChange={setAgentId}>
                <SelectTrigger size="sm" aria-label="Agent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {agents.data.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="flex items-start gap-2.5 rounded-lg border border-primary/25 bg-primary/[0.05] p-3 text-[13px]">
          <KeyRound className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <p className="text-muted-foreground">
            {agent ? (
              <>
                Set <code className="font-mono text-foreground">GATEMCP_API_KEY</code> to the key of{' '}
                <span className="text-foreground">{agent.name}</span> (starts with{' '}
                <code className="font-mono text-foreground">{keyPlaceholder}</code>). Keys are shown
                only once; if it is lost, rotate it on the{' '}
                <Link to="/agents" className="text-primary hover:underline">
                  Agents
                </Link>{' '}
                page.
              </>
            ) : (
              <>
                Create an agent on the{' '}
                <Link to="/agents" className="text-primary hover:underline">
                  Agents
                </Link>{' '}
                page to get an API key, then set it as{' '}
                <code className="font-mono text-foreground">GATEMCP_API_KEY</code>.
              </>
            )}
          </p>
        </div>

        <Tabs defaultValue="claude">
          <TabsList>
            <TabsTrigger value="claude">
              <img src="/brands/claude.svg" alt="" className="size-4" /> Claude Code
            </TabsTrigger>
            <TabsTrigger value="json">JSON config</TabsTrigger>
            <TabsTrigger value="curl">curl</TabsTrigger>
            <TabsTrigger value="approvals">Approval flow</TabsTrigger>
          </TabsList>
          <TabsContent value="claude" className="mt-3">
            <CodeBlock code={claudeCode} />
          </TabsContent>
          <TabsContent value="json" className="mt-3">
            <CodeBlock code={jsonConfig} />
          </TabsContent>
          <TabsContent value="curl" className="mt-3">
            <CodeBlock code={curl} />
          </TabsContent>
          <TabsContent value="approvals" className="mt-3">
            <CodeBlock code={approvalFlow} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

export function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Your session, system status and how to connect agents to the gateway."
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <AccountCard />
        <SystemCard />
        <IntegrationCard />
      </div>
    </>
  );
}
