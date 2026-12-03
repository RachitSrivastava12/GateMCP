import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, LoaderCircle, Plus, ShieldHalf, Trash2 } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Field } from '@/components/Field';
import { PageHeader } from '@/components/PageHeader';
import { PolicyActionBadge } from '@/components/StatusBadge';
import { policyActionLabel } from '@/lib/labels';
import { EmptyState, ErrorState, InlineError, TableSkeleton } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectGroup,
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
import { formatRelative, humanize } from '@/lib/format';
import { queryKeys, useAgents, useServers, useServerTools } from '@/lib/queries';
import type { Agent, McpServer, Policy, PolicyAction, PolicyDecision } from '@/lib/types';

const ACTIONS: PolicyAction[] = ['ALLOW', 'REQUIRE_APPROVAL', 'DENY'];
const ALL = '__all__';
const CUSTOM = '__custom__';

function usePolicies(filter: { agentId?: string; serverId?: string; action?: PolicyAction }) {
  return useQuery<Policy[]>({
    queryKey: [...queryKeys.policies, filter],
    queryFn: ({ signal }) => api.listPolicies(filter, signal).then((r) => r.policies),
    placeholderData: keepPreviousData,
  });
}

function EntitySelect({
  id,
  items,
  value,
  onChange,
  placeholder,
  allowAll = false,
  allLabel = 'All',
  size,
}: {
  id?: string;
  items: { id: string; name: string; status: string }[];
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  allowAll?: boolean;
  allLabel?: string;
  size?: 'sm' | 'default';
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size={size}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {allowAll && <SelectItem value={ALL}>{allLabel}</SelectItem>}
        {items.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.name}
            {item.status !== 'ACTIVE' && ' (disabled)'}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ─── Tool picker (live discovery with manual fallback) ──────────────────────

function ToolPicker({
  id,
  serverId,
  value,
  onChange,
  allowWildcard,
  error,
}: {
  id: string;
  serverId: string;
  value: string;
  onChange: (value: string) => void;
  allowWildcard: boolean;
  error?: string | undefined;
}) {
  const tools = useServerTools(serverId || null);
  const names = tools.data?.tools.map((t) => t.name) ?? [];
  const [custom, setCustom] = useState(false);
  const isKnown = value === '*' || names.includes(value);
  const showInput = custom || tools.isError || (value !== '' && !isKnown && !tools.isPending);

  return (
    <Field
      id={id}
      label="Tool"
      error={error}
      hint={
        !serverId
          ? 'Select a server first.'
          : tools.isError
            ? `Live discovery failed (${errorMessage(tools.error)}). Enter the exact tool name.`
            : tools.isPending
              ? 'Discovering tools…'
              : allowWildcard
                ? '"*" matches every tool on the server. When several policies match, the most restrictive wins.'
                : undefined
      }
    >
      <div className="flex gap-2">
        {!showInput ? (
          <Select
            value={value}
            onValueChange={(v) => {
              if (v === CUSTOM) {
                setCustom(true);
                onChange('');
              } else onChange(v);
            }}
            disabled={!serverId || tools.isPending}
          >
            <SelectTrigger id={id}>
              {tools.isPending && serverId ? (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <LoaderCircle className="size-3.5 animate-spin" /> Discovering…
                </span>
              ) : (
                <SelectValue placeholder="Select a tool" />
              )}
            </SelectTrigger>
            <SelectContent>
              {allowWildcard && (
                <SelectItem value="*">
                  <span className="font-mono">*</span> — all tools
                </SelectItem>
              )}
              {names.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Discovered tools</SelectLabel>
                  {names.map((n) => (
                    <SelectItem key={n} value={n}>
                      <span className="font-mono">{n}</span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              <SelectItem value={CUSTOM}>Enter a name manually…</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <>
            <Input
              id={id}
              className="font-mono"
              placeholder={allowWildcard ? 'tool_name or *' : 'tool_name'}
              value={value}
              aria-invalid={Boolean(error)}
              onChange={(e) => {
                onChange(e.target.value.trim());
              }}
            />
            {names.length > 0 && (
              <Button
                variant="outline"
                onClick={() => {
                  setCustom(false);
                  onChange('');
                }}
              >
                List
              </Button>
            )}
          </>
        )}
      </div>
    </Field>
  );
}

// ─── Create policy ──────────────────────────────────────────────────────────

function CreatePolicyDialog({
  agents,
  servers,
  onClose,
}: {
  agents: Agent[];
  servers: McpServer[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [agentId, setAgentId] = useState('');
  const [serverId, setServerId] = useState('');
  const [toolName, setToolName] = useState('');
  const [action, setAction] = useState<PolicyAction>('REQUIRE_APPROVAL');
  const mutation = useMutation({
    mutationFn: () => api.createPolicy({ agentId, serverId, toolName, action }),
    onSuccess: ({ policy }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
      void queryClient.invalidateQueries({ queryKey: ['stats'] });
      toast.success('Policy created', {
        description: `${policy.agent.name} · ${policy.server.namespace}__${policy.toolName} · ${policyActionLabel(policy.action)}`,
      });
      onClose();
    },
  });
  const errors = fieldErrors(mutation.error);
  const canSubmit = agentId && serverId && toolName;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (canSubmit) mutation.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent size="md">
        <form onSubmit={submit} className="flex min-h-0 flex-col" noValidate>
          <DialogHeader
            icon={<ShieldHalf />}
            title="Create policy"
            description="Grant an agent access to a tool. Anything without a matching policy is denied."
          />
          <DialogBody className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="policy-agent" label="Agent" error={errors.agentId}>
                <EntitySelect
                  id="policy-agent"
                  items={agents}
                  value={agentId}
                  onChange={setAgentId}
                  placeholder="Select an agent"
                />
              </Field>
              <Field id="policy-server" label="MCP server" error={errors.serverId}>
                <EntitySelect
                  id="policy-server"
                  items={servers}
                  value={serverId}
                  onChange={(v) => {
                    setServerId(v);
                    setToolName('');
                  }}
                  placeholder="Select a server"
                />
              </Field>
            </div>
            <ToolPicker
              id="policy-tool"
              key={serverId}
              serverId={serverId}
              value={toolName}
              onChange={setToolName}
              allowWildcard
              error={errors.toolName}
            />
            <fieldset className="space-y-1.5">
              <legend className="mb-1.5 text-[13px] font-medium">Action</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {ACTIONS.map((a) => (
                  <label
                    key={a}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-[13px] transition-colors has-[:checked]:border-primary/60 has-[:checked]:bg-primary/[0.07]"
                  >
                    <input
                      type="radio"
                      name="policy-action"
                      value={a}
                      checked={action === a}
                      onChange={() => {
                        setAction(a);
                      }}
                      className="accent-[var(--primary)]"
                    />
                    {policyActionLabel(a)}
                  </label>
                ))}
              </div>
            </fieldset>
            {mutation.error && Object.keys(errors).length === 0 && (
              <InlineError error={mutation.error} />
            )}
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={mutation.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!canSubmit || mutation.isPending}>
              {mutation.isPending && <LoaderCircle className="animate-spin" />}
              Create policy
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Evaluator ──────────────────────────────────────────────────────────────

function PolicyEvaluator({ agents, servers }: { agents: Agent[]; servers: McpServer[] }) {
  const [agentId, setAgentId] = useState('');
  const [serverId, setServerId] = useState('');
  const [toolName, setToolName] = useState('');
  const mutation = useMutation({
    mutationFn: () => api.evaluatePolicy({ agentId, serverId, toolName }).then((r) => r.decision),
  });
  const decision: PolicyDecision | undefined = mutation.data;
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (agentId && serverId && toolName) mutation.mutate();
  };
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2">
            <FlaskConical className="size-4 text-primary" aria-hidden="true" /> Policy evaluator
          </CardTitle>
          <CardDescription>
            Dry-run the policy engine. Nothing is sent upstream and nothing is recorded.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3" noValidate>
          <Field id="eval-agent" label="Agent">
            <EntitySelect
              id="eval-agent"
              items={agents}
              value={agentId}
              onChange={setAgentId}
              placeholder="Select an agent"
            />
          </Field>
          <Field id="eval-server" label="MCP server">
            <EntitySelect
              id="eval-server"
              items={servers}
              value={serverId}
              onChange={(v) => {
                setServerId(v);
                setToolName('');
              }}
              placeholder="Select a server"
            />
          </Field>
          <ToolPicker
            id="eval-tool"
            key={serverId}
            serverId={serverId}
            value={toolName}
            onChange={setToolName}
            allowWildcard={false}
          />
          <Button
            type="submit"
            variant="secondary"
            className="w-full"
            disabled={!agentId || !serverId || !toolName || mutation.isPending}
          >
            {mutation.isPending && <LoaderCircle className="animate-spin" />}
            Evaluate
          </Button>
        </form>
        {mutation.error && (
          <div className="mt-3">
            <InlineError error={mutation.error} />
          </div>
        )}
        {decision && (
          <div className="mt-4 space-y-2 rounded-lg border bg-white/[0.02] p-3.5" role="status">
            <div className="flex items-center justify-between gap-2">
              <PolicyActionBadge action={decision.action} />
              <Badge className="font-mono">{decision.code}</Badge>
            </div>
            <p className="text-[13px]">{decision.reason}</p>
            {decision.matchedToolName && (
              <p className="text-xs text-muted-foreground">
                Matched policy for <code className="font-mono">{decision.matchedToolName}</code>
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Page ───────────────────────────────────────────────────────────────────

export function PoliciesPage() {
  const queryClient = useQueryClient();
  const agents = useAgents();
  const servers = useServers();
  const [agentFilter, setAgentFilter] = useState(ALL);
  const [serverFilter, setServerFilter] = useState(ALL);
  const [actionFilter, setActionFilter] = useState(ALL);
  const filter = {
    ...(agentFilter !== ALL && { agentId: agentFilter }),
    ...(serverFilter !== ALL && { serverId: serverFilter }),
    ...(actionFilter !== ALL && { action: actionFilter as PolicyAction }),
  };
  const policies = usePolicies(filter);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Policy | null>(null);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
  };

  const update = useMutation({
    mutationFn: ({ policy, action }: { policy: Policy; action: PolicyAction }) =>
      api.updatePolicy(policy.id, action),
    onSuccess: ({ policy }) => {
      invalidate();
      toast.success('Policy updated', {
        description: `${policy.server.namespace}__${policy.toolName} → ${policyActionLabel(policy.action)}`,
      });
    },
    onError: (error) =>
      toast.error('Could not update policy', { description: errorMessage(error) }),
  });

  const remove = useMutation({
    mutationFn: (policy: Policy) => api.deletePolicy(policy.id),
    onSuccess: () => {
      invalidate();
      setDeleteTarget(null);
      toast.success('Policy deleted');
    },
  });

  const agentList = agents.data ?? [];
  const serverList = servers.data ?? [];
  const prerequisitesMissing =
    agents.isSuccess && servers.isSuccess && (agentList.length === 0 || serverList.length === 0);
  const filtered = agentFilter !== ALL || serverFilter !== ALL || actionFilter !== ALL;
  const list = policies.data ?? [];

  return (
    <>
      <PageHeader
        title="Policies"
        description="Deterministic, default-deny rules deciding which agent may call which tool."
        actions={
          <Button
            disabled={!agents.isSuccess || !servers.isSuccess || prerequisitesMissing}
            onClick={() => {
              setCreating(true);
            }}
          >
            <Plus /> Create policy
          </Button>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <Card className="min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <div className="w-full sm:w-44">
              <EntitySelect
                size="sm"
                items={agentList}
                value={agentFilter}
                onChange={setAgentFilter}
                placeholder="Agent"
                allowAll
                allLabel="All agents"
              />
            </div>
            <div className="w-full sm:w-44">
              <EntitySelect
                size="sm"
                items={serverList}
                value={serverFilter}
                onChange={setServerFilter}
                placeholder="Server"
                allowAll
                allLabel="All servers"
              />
            </div>
            <div className="w-full sm:w-44">
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger size="sm" aria-label="Action">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All actions</SelectItem>
                  {ACTIONS.map((a) => (
                    <SelectItem key={a} value={a}>
                      {policyActionLabel(a)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setAgentFilter(ALL);
                  setServerFilter(ALL);
                  setActionFilter(ALL);
                }}
              >
                Clear filters
              </Button>
            )}
            {policies.isFetching && !policies.isPending && (
              <LoaderCircle
                className="ml-auto size-4 animate-spin text-muted-foreground"
                aria-label="Refreshing"
              />
            )}
          </div>

          {policies.isPending ? (
            <TableSkeleton columns={5} />
          ) : policies.isError ? (
            <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />
          ) : list.length === 0 ? (
            filtered ? (
              <EmptyState icon={ShieldHalf} title="No policies match these filters" />
            ) : prerequisitesMissing ? (
              <EmptyState
                icon={ShieldHalf}
                title="Policies need an agent and an MCP server"
                description="Create at least one agent and register an MCP server first."
                action={
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" asChild>
                      <Link to="/agents">Agents</Link>
                    </Button>
                    <Button size="sm" variant="outline" asChild>
                      <Link to="/servers">MCP servers</Link>
                    </Button>
                  </div>
                }
              />
            ) : (
              <EmptyState
                icon={ShieldHalf}
                title="No policies yet"
                description="Every tool call is denied until a policy allows it."
                action={
                  <Button
                    size="sm"
                    onClick={() => {
                      setCreating(true);
                    }}
                  >
                    <Plus /> Create policy
                  </Button>
                }
              />
            )
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agent</TableHead>
                  <TableHead>Tool</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead className="w-0">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((policy) => (
                  <TableRow key={policy.id}>
                    <TableCell>
                      <p className="font-medium whitespace-nowrap">{policy.agent.name}</p>
                      {policy.agent.status !== 'ACTIVE' && (
                        <p className="text-xs text-muted-foreground">
                          {humanize(policy.agent.status)}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <p className="font-mono text-[13px]">
                        <span className="text-muted-foreground">{policy.server.namespace}__</span>
                        {policy.toolName === '*' ? (
                          <Badge tone="primary" className="ml-0.5 font-mono">
                            *
                          </Badge>
                        ) : (
                          policy.toolName
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {policy.server.name}
                        {policy.server.status !== 'ACTIVE' && ' · disabled'}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Select
                        value={policy.action}
                        onValueChange={(v) => {
                          if (v !== policy.action)
                            update.mutate({ policy, action: v as PolicyAction });
                        }}
                        disabled={update.isPending && update.variables.policy.id === policy.id}
                      >
                        <SelectTrigger
                          size="sm"
                          className="w-auto min-w-40 border-transparent bg-transparent px-1.5 hover:border-input"
                          aria-label={`Action for ${policy.server.namespace}__${policy.toolName}`}
                        >
                          <PolicyActionBadge action={policy.action} />
                        </SelectTrigger>
                        <SelectContent>
                          {ACTIONS.map((a) => (
                            <SelectItem key={a} value={a}>
                              {policyActionLabel(a)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell className="text-[13px] whitespace-nowrap text-muted-foreground">
                      {formatRelative(policy.updatedAt)}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Delete policy ${policy.server.namespace}__${policy.toolName} for ${policy.agent.name}`}
                        onClick={() => {
                          remove.reset();
                          setDeleteTarget(policy);
                        }}
                      >
                        <Trash2 />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>

        <div className="min-w-0">
          {agents.isError || servers.isError ? (
            <Card>
              <ErrorState
                error={agents.error ?? servers.error}
                onRetry={() => {
                  void agents.refetch();
                  void servers.refetch();
                }}
              />
            </Card>
          ) : (
            <PolicyEvaluator agents={agentList} servers={serverList} />
          )}
        </div>
      </div>

      {creating && (
        <CreatePolicyDialog
          agents={agentList}
          servers={serverList}
          onClose={() => {
            setCreating(false);
          }}
        />
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete policy?"
        description={
          deleteTarget
            ? `${deleteTarget.agent.name} loses its ${policyActionLabel(deleteTarget.action).toLowerCase()} rule for ${deleteTarget.server.namespace}__${deleteTarget.toolName}. Without another matching policy, calls are denied.`
            : ''
        }
        confirmLabel="Delete policy"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget);
        }}
      />
    </>
  );
}
