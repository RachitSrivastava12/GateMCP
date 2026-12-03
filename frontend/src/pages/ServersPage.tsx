import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CircleCheck,
  CircleX,
  KeyRound,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  Power,
  PowerOff,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { CodeBlock } from '@/components/CodeBlock';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Field } from '@/components/Field';
import { PageHeader } from '@/components/PageHeader';
import { EntityStatusBadge } from '@/components/StatusBadge';
import { EmptyState, ErrorState, InlineError, TableSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input, Textarea } from '@/components/ui/input';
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
import { errorMessage, fieldErrors } from '@/lib/errors';
import { formatLatency, formatRelative, prettyJson } from '@/lib/format';
import { queryKeys, useServers, useServerTools } from '@/lib/queries';
import type { AuthType, ConnectionTestResult, McpServer, ServerAuthInput } from '@/lib/types';

const AUTH_LABELS: Record<AuthType, string> = {
  NONE: 'None',
  BEARER: 'Bearer token',
  CUSTOM_HEADER: 'Custom header',
};

function useInvalidateServers() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.servers });
    void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
    void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
  };
}

// ─── Create / edit ──────────────────────────────────────────────────────────

type AuthMode = AuthType | 'KEEP';

function ServerFormDialog({
  server,
  open,
  onOpenChange,
}: {
  server: McpServer | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const editing = server !== null;
  const invalidate = useInvalidateServers();
  const [name, setName] = useState(server?.name ?? '');
  const [namespace, setNamespace] = useState(server?.namespace ?? '');
  const [description, setDescription] = useState(server?.description ?? '');
  const [url, setUrl] = useState(server?.url ?? '');
  const [authMode, setAuthMode] = useState<AuthMode>(editing ? 'KEEP' : 'NONE');
  const [token, setToken] = useState('');
  const [headerName, setHeaderName] = useState(server?.authHeaderName ?? '');

  const buildAuth = (): ServerAuthInput | undefined => {
    switch (authMode) {
      case 'KEEP':
        return undefined;
      case 'NONE':
        return { type: 'NONE' };
      case 'BEARER':
        return { type: 'BEARER', token };
      case 'CUSTOM_HEADER':
        return { type: 'CUSTOM_HEADER', headerName: headerName.trim(), value: token };
    }
  };

  const mutation = useMutation({
    mutationFn: async () => {
      const auth = buildAuth();
      const desc = description.trim() === '' ? null : description.trim();
      if (server) {
        const body: Parameters<typeof api.updateServer>[1] = {};
        if (name.trim() !== server.name) body.name = name.trim();
        if (desc !== server.description) body.description = desc;
        if (url.trim() !== server.url) body.url = url.trim();
        if (auth) body.auth = auth;
        if (Object.keys(body).length === 0) return server;
        return (await api.updateServer(server.id, body)).server;
      }
      return (
        await api.createServer({
          name: name.trim(),
          namespace: namespace.trim(),
          description: desc,
          url: url.trim(),
          auth: auth ?? { type: 'NONE' },
        })
      ).server;
    },
    onSuccess: (saved) => {
      setToken('');
      invalidate();
      toast.success(editing ? 'Server updated' : 'Server registered', {
        description: editing ? saved.name : `${saved.name} · run a connection test next`,
      });
      onOpenChange(false);
    },
  });

  const errors = fieldErrors(mutation.error);
  const generalError = mutation.error && Object.keys(errors).length === 0 ? mutation.error : null;
  const needsSecret = authMode === 'BEARER' || authMode === 'CUSTOM_HEADER';
  const canSubmit =
    name.trim() !== '' &&
    url.trim() !== '' &&
    (editing || namespace.trim() !== '') &&
    (!needsSecret || token !== '') &&
    (authMode !== 'CUSTOM_HEADER' || headerName.trim() !== '');

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (canSubmit) mutation.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!mutation.isPending) onOpenChange(next);
      }}
    >
      <DialogContent size="lg">
        <form onSubmit={submit} className="flex min-h-0 flex-col" noValidate>
          <DialogHeader
            icon={<Plug />}
            title={editing ? `Edit ${server.name}` : 'Register MCP server'}
            description={
              editing
                ? 'Changing the URL, authentication or credential invalidates pending approvals for this server.'
                : 'Connect an upstream Streamable HTTP MCP server. Credentials are encrypted at rest and never returned.'
            }
          />
          <DialogBody className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="server-name" label="Name" error={errors.name}>
                <Input
                  id="server-name"
                  value={name}
                  placeholder="Remote CRM"
                  aria-invalid={Boolean(errors.name)}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </Field>
              <Field
                id="server-namespace"
                label="Namespace"
                error={errors.namespace}
                hint={editing ? 'Fixed after creation' : 'Prefix for gateway tool names'}
              >
                <Input
                  id="server-namespace"
                  className="font-mono"
                  value={namespace}
                  placeholder="remote_crm"
                  disabled={editing}
                  aria-invalid={Boolean(errors.namespace)}
                  onChange={(e) => {
                    setNamespace(e.target.value.toLowerCase());
                  }}
                />
              </Field>
            </div>
            <Field
              id="server-url"
              label="Endpoint URL"
              error={errors.url}
              hint="Streamable HTTP endpoint. Private and loopback addresses are blocked."
            >
              <Input
                id="server-url"
                className="font-mono"
                value={url}
                inputMode="url"
                placeholder="https://mcp.example.com/mcp"
                aria-invalid={Boolean(errors.url)}
                onChange={(e) => {
                  setUrl(e.target.value);
                }}
              />
            </Field>
            <Field id="server-description" label="Description" optional error={errors.description}>
              <Textarea
                id="server-description"
                rows={2}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </Field>

            <div className="space-y-4 rounded-lg border bg-white/[0.015] p-4">
              <Field id="server-auth" label="Authentication" error={errors.auth}>
                <Select
                  value={authMode}
                  onValueChange={(v) => {
                    setAuthMode(v as AuthMode);
                    setToken('');
                  }}
                >
                  <SelectTrigger id="server-auth">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {editing && (
                      <SelectItem value="KEEP">
                        Keep current ({AUTH_LABELS[server.authType]})
                      </SelectItem>
                    )}
                    <SelectItem value="NONE">None</SelectItem>
                    <SelectItem value="BEARER">Bearer token</SelectItem>
                    <SelectItem value="CUSTOM_HEADER">Custom header</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {authMode === 'CUSTOM_HEADER' && (
                <Field id="server-header" label="Header name" error={errors.auth}>
                  <Input
                    id="server-header"
                    className="font-mono"
                    placeholder="X-Api-Key"
                    value={headerName}
                    onChange={(e) => {
                      setHeaderName(e.target.value);
                    }}
                  />
                </Field>
              )}
              {needsSecret && (
                <Field
                  id="server-secret"
                  label={authMode === 'BEARER' ? 'Token' : 'Header value'}
                  hint="Write-only. Encrypted with AES-256-GCM and never shown again."
                >
                  <Input
                    id="server-secret"
                    type="password"
                    autoComplete="off"
                    className="font-mono"
                    value={token}
                    onChange={(e) => {
                      setToken(e.target.value);
                    }}
                  />
                </Field>
              )}
            </div>
            <InlineError error={generalError} />
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={mutation.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!canSubmit || mutation.isPending}>
              {mutation.isPending && <LoaderCircle className="animate-spin" />}
              {editing ? 'Save changes' : 'Register server'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Connection test ────────────────────────────────────────────────────────

function TestResultDialog({
  server,
  result,
  onClose,
}: {
  server: McpServer | null;
  result: ConnectionTestResult | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={server !== null && result !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="sm">
        <DialogHeader
          icon={
            result?.ok ? (
              <CircleCheck className="text-success" />
            ) : (
              <CircleX className="text-destructive" />
            )
          }
          title={result?.ok ? 'Connection succeeded' : 'Connection failed'}
          description={server ? server.url : undefined}
        />
        <DialogBody>
          {result?.ok ? (
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {[
                ['Server', result.serverInfo?.name ?? '—'],
                ['Version', result.serverInfo?.version ?? '—'],
                ['Protocol', result.protocolVersion ?? '—'],
                ['Tools', String(result.toolCount)],
                ['Latency', formatLatency(result.latencyMs)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg border bg-white/[0.02] p-3">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className="mt-0.5 truncate font-medium">{v}</dd>
                </div>
              ))}
            </dl>
          ) : result ? (
            <div className="space-y-2">
              <Badge tone="danger" className="font-mono">
                {result.error.code}
              </Badge>
              <p className="text-sm text-muted-foreground">{result.error.message}</p>
              {result.error.upstreamStatus !== undefined && (
                <p className="text-xs text-muted-foreground">
                  Upstream HTTP status {result.error.upstreamStatus}
                </p>
              )}
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Tool discovery ─────────────────────────────────────────────────────────

function ToolsDialog({ server, onClose }: { server: McpServer | null; onClose: () => void }) {
  const tools = useServerTools(server?.id ?? null);
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <Dialog
      open={server !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="xl">
        <DialogHeader
          icon={<Wrench />}
          title={server ? `Tools on ${server.name}` : 'Tools'}
          description={
            tools.data
              ? `${tools.data.tools.length} tools discovered live in ${formatLatency(tools.data.latencyMs)}. Agents see them as ${server?.namespace ?? ''}__<tool>.`
              : 'Discovering tools from the upstream server…'
          }
        />
        <DialogBody className="p-0">
          {tools.isPending ? (
            <TableSkeleton rows={4} columns={3} />
          ) : tools.isError ? (
            <ErrorState
              error={tools.error}
              title="Tool discovery failed"
              onRetry={() => void tools.refetch()}
            />
          ) : tools.data.tools.length === 0 ? (
            <EmptyState icon={Wrench} title="This server exposes no tools" />
          ) : (
            <ul className="divide-y">
              {tools.data.tools.map((tool) => (
                <li key={tool.name} className="px-6 py-3.5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-mono text-[13px] font-medium">{tool.name}</p>
                      {tool.description && (
                        <p className="mt-1 line-clamp-3 text-[13px] text-muted-foreground">
                          {tool.description}
                        </p>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setExpanded(expanded === tool.name ? null : tool.name);
                      }}
                      aria-expanded={expanded === tool.name}
                    >
                      {expanded === tool.name ? 'Hide schema' : 'Input schema'}
                    </Button>
                  </div>
                  {expanded === tool.name && (
                    <CodeBlock code={prettyJson(tool.inputSchema)} className="mt-3" />
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => void tools.refetch()}
            disabled={tools.isFetching}
          >
            {tools.isFetching && <LoaderCircle className="animate-spin" />}
            Rediscover
          </Button>
          <DialogClose asChild>
            <Button variant="secondary">Close</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export function ServersPage() {
  const servers = useServers();
  const invalidate = useInvalidateServers();
  const [formTarget, setFormTarget] = useState<McpServer | 'new' | null>(null);
  const [toolsTarget, setToolsTarget] = useState<McpServer | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<McpServer | null>(null);
  const [testState, setTestState] = useState<{
    server: McpServer;
    result: ConnectionTestResult | null;
  } | null>(null);

  const testMutation = useMutation({
    mutationFn: (server: McpServer) => api.testServer(server.id).then((r) => r.result),
    onMutate: (server) => {
      setTestState({ server, result: null });
    },
    onSuccess: (result, server) => {
      setTestState({ server, result });
    },
    onError: (error, server) => {
      setTestState(null);
      toast.error(`Could not test ${server.name}`, { description: errorMessage(error) });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (server: McpServer) => api.setServerEnabled(server.id, server.status !== 'ACTIVE'),
    onSuccess: ({ server }) => {
      invalidate();
      toast.success(`${server.name} ${server.status === 'ACTIVE' ? 'enabled' : 'disabled'}`);
    },
    onError: (error) =>
      toast.error('Could not change server status', { description: errorMessage(error) }),
  });

  const deleteMutation = useMutation({
    mutationFn: (server: McpServer) => api.deleteServer(server.id),
    onSuccess: (_data, server) => {
      invalidate();
      setDeleteTarget(null);
      toast.success(`${server.name} deleted`);
    },
  });

  const list = servers.data ?? [];

  return (
    <>
      <PageHeader
        title="MCP servers"
        description="Upstream MCP servers that agents reach through the gateway."
        actions={
          <Button
            onClick={() => {
              setFormTarget('new');
            }}
          >
            <Plus /> Register server
          </Button>
        }
      />

      <Card className="overflow-hidden">
        {servers.isPending ? (
          <TableSkeleton columns={5} />
        ) : servers.isError ? (
          <ErrorState error={servers.error} onRetry={() => void servers.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Plug}
            title="No MCP servers yet"
            description="Register an upstream MCP server to make its tools available to agents through policies."
            action={
              <Button
                size="sm"
                onClick={() => {
                  setFormTarget('new');
                }}
              >
                <Plus /> Register server
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Server</TableHead>
                <TableHead>Endpoint</TableHead>
                <TableHead>Auth</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((server) => {
                const testing = testMutation.isPending && testState?.server.id === server.id;
                return (
                  <TableRow key={server.id}>
                    <TableCell>
                      <p className="font-medium">{server.name}</p>
                      <p className="font-mono text-xs text-muted-foreground">{server.namespace}</p>
                    </TableCell>
                    <TableCell className="max-w-[280px]">
                      <p
                        className="truncate font-mono text-xs text-muted-foreground"
                        title={server.url}
                      >
                        {server.url}
                      </p>
                      {server.description && (
                        <p className="mt-0.5 truncate text-xs text-muted-foreground/70">
                          {server.description}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
                        {server.authType !== 'NONE' && (
                          <KeyRound className="size-3.5" aria-hidden="true" />
                        )}
                        {AUTH_LABELS[server.authType]}
                        {server.authHeaderName && (
                          <code className="font-mono text-xs">{server.authHeaderName}</code>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>
                      <EntityStatusBadge status={server.status} />
                    </TableCell>
                    <TableCell className="text-[13px] whitespace-nowrap text-muted-foreground">
                      {formatRelative(server.updatedAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={testMutation.isPending || server.status !== 'ACTIVE'}
                          onClick={() => {
                            testMutation.mutate(server);
                          }}
                          title={
                            server.status !== 'ACTIVE' ? 'Enable the server to test it' : undefined
                          }
                        >
                          {testing ? <LoaderCircle className="animate-spin" /> : <Zap />}
                          Test
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Actions for ${server.name}`}
                            >
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              disabled={server.status !== 'ACTIVE'}
                              onSelect={() => {
                                setToolsTarget(server);
                              }}
                            >
                              <Wrench /> View tools
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                setFormTarget(server);
                              }}
                            >
                              <Pencil /> Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={toggleMutation.isPending}
                              onSelect={() => {
                                toggleMutation.mutate(server);
                              }}
                            >
                              {server.status === 'ACTIVE' ? <PowerOff /> : <Power />}
                              {server.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              destructive
                              onSelect={() => {
                                deleteMutation.reset();
                                setDeleteTarget(server);
                              }}
                            >
                              <Trash2 /> Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {formTarget !== null && (
        <ServerFormDialog
          key={formTarget === 'new' ? 'new' : formTarget.id}
          server={formTarget === 'new' ? null : formTarget}
          open
          onOpenChange={(open) => {
            if (!open) setFormTarget(null);
          }}
        />
      )}
      <ToolsDialog
        server={toolsTarget}
        onClose={() => {
          setToolsTarget(null);
        }}
      />
      <TestResultDialog
        server={testState?.server ?? null}
        result={testState?.result ?? null}
        onClose={() => {
          setTestState(null);
        }}
      />
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`Delete ${deleteTarget?.name ?? 'server'}?`}
        description="Its policies and approval requests are deleted with it. Audit history is kept."
        confirmLabel="Delete server"
        pending={deleteMutation.isPending}
        error={deleteMutation.error}
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget);
        }}
      />
    </>
  );
}
