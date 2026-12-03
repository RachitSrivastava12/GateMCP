import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  KeyRound,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  PowerOff,
  RotateCw,
  Trash2,
} from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Field } from '@/components/Field';
import { PageHeader } from '@/components/PageHeader';
import { SecretRevealDialog } from '@/components/SecretRevealDialog';
import { EntityStatusBadge } from '@/components/StatusBadge';
import { EmptyState, ErrorState, InlineError, TableSkeleton } from '@/components/states';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { formatDateTime, formatRelative } from '@/lib/format';
import { queryKeys, useAgents } from '@/lib/queries';
import type { Agent } from '@/lib/types';

function useInvalidateAgents() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.agents });
    void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
    void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
    void queryClient.invalidateQueries({ queryKey: ['stats'] });
  };
}

function AgentFormDialog({
  agent,
  onClose,
  onCreated,
}: {
  agent: Agent | null;
  onClose: () => void;
  onCreated: (agent: Agent, apiKey: string) => void;
}) {
  const invalidate = useInvalidateAgents();
  const [name, setName] = useState(agent?.name ?? '');
  const [description, setDescription] = useState(agent?.description ?? '');
  const mutation = useMutation({
    mutationFn: async () => {
      const desc = description.trim() === '' ? null : description.trim();
      if (agent) {
        const body: { name?: string; description?: string | null } = {};
        if (name.trim() !== agent.name) body.name = name.trim();
        if (desc !== agent.description) body.description = desc;
        if (Object.keys(body).length === 0) return { agent, apiKey: null };
        return { agent: (await api.updateAgent(agent.id, body)).agent, apiKey: null };
      }
      return api.createAgent({ name: name.trim(), description: desc });
    },
    onSuccess: (result) => {
      invalidate();
      if (result.apiKey) {
        onCreated(result.agent, result.apiKey);
      } else {
        toast.success('Agent updated', { description: result.agent.name });
      }
      onClose();
    },
  });
  const errors = fieldErrors(mutation.error);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (name.trim()) mutation.mutate();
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
            icon={<Bot />}
            title={agent ? `Edit ${agent.name}` : 'Create agent'}
            description={
              agent
                ? 'Rename the agent or change its description. Its API key is unaffected.'
                : 'An agent is an identity with its own API key. Grant it tools with policies.'
            }
          />
          <DialogBody className="space-y-4">
            <Field id="agent-name" label="Name" error={errors.name}>
              <Input
                id="agent-name"
                value={name}
                placeholder="support-assistant"
                autoFocus
                aria-invalid={Boolean(errors.name)}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field id="agent-description" label="Description" optional error={errors.description}>
              <Textarea
                id="agent-description"
                rows={3}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </Field>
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
            <Button type="submit" disabled={!name.trim() || mutation.isPending}>
              {mutation.isPending && <LoaderCircle className="animate-spin" />}
              {agent ? 'Save changes' : 'Create agent'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AgentsPage() {
  const agents = useAgents();
  const invalidate = useInvalidateAgents();
  const [formTarget, setFormTarget] = useState<Agent | 'new' | null>(null);
  const [revealed, setRevealed] = useState<{ agent: Agent; apiKey: string } | null>(null);
  const [rotateTarget, setRotateTarget] = useState<Agent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);

  const toggle = useMutation({
    mutationFn: (agent: Agent) => api.setAgentEnabled(agent.id, agent.status !== 'ACTIVE'),
    onSuccess: ({ agent }) => {
      invalidate();
      toast.success(`${agent.name} ${agent.status === 'ACTIVE' ? 'enabled' : 'disabled'}`);
    },
    onError: (error) =>
      toast.error('Could not change agent status', { description: errorMessage(error) }),
  });

  const rotate = useMutation({
    mutationFn: (agent: Agent) => api.rotateAgentKey(agent.id),
    onSuccess: (result) => {
      invalidate();
      setRotateTarget(null);
      setRevealed({ agent: result.agent, apiKey: result.apiKey });
    },
  });

  const remove = useMutation({
    mutationFn: (agent: Agent) => api.deleteAgent(agent.id),
    onSuccess: (_d, agent) => {
      invalidate();
      setDeleteTarget(null);
      toast.success(`${agent.name} deleted`);
    },
  });

  const list = agents.data ?? [];

  return (
    <>
      <PageHeader
        title="Agents"
        description="AI agents that call tools through the gateway with their own API keys."
        actions={
          <Button
            onClick={() => {
              setFormTarget('new');
            }}
          >
            <Plus /> Create agent
          </Button>
        }
      />

      <Card className="overflow-hidden">
        {agents.isPending ? (
          <TableSkeleton columns={5} />
        ) : agents.isError ? (
          <ErrorState error={agents.error} onRetry={() => void agents.refetch()} />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Bot}
            title="No agents yet"
            description="Create an agent to issue an API key that an MCP client can use to reach the gateway."
            action={
              <Button
                size="sm"
                onClick={() => {
                  setFormTarget('new');
                }}
              >
                <Plus /> Create agent
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Agent</TableHead>
                <TableHead>API key</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last used</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="w-0">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((agent) => (
                <TableRow key={agent.id}>
                  <TableCell className="max-w-[320px]">
                    <p className="font-medium">{agent.name}</p>
                    {agent.description && (
                      <p className="truncate text-xs text-muted-foreground">{agent.description}</p>
                    )}
                  </TableCell>
                  <TableCell>
                    <code className="inline-flex items-center gap-1.5 rounded border bg-white/[0.03] px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      <KeyRound className="size-3" aria-hidden="true" />
                      {agent.apiKeyPrefix}…
                    </code>
                  </TableCell>
                  <TableCell>
                    <EntityStatusBadge status={agent.status} />
                  </TableCell>
                  <TableCell
                    className="text-[13px] whitespace-nowrap text-muted-foreground"
                    title={formatDateTime(agent.lastUsedAt)}
                  >
                    {formatRelative(agent.lastUsedAt)}
                  </TableCell>
                  <TableCell className="text-[13px] whitespace-nowrap text-muted-foreground">
                    {formatDateTime(agent.createdAt)}
                  </TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Actions for ${agent.name}`}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        <DropdownMenuItem
                          onSelect={() => {
                            setFormTarget(agent);
                          }}
                        >
                          <Pencil /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            rotate.reset();
                            setRotateTarget(agent);
                          }}
                        >
                          <RotateCw /> Rotate API key
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={toggle.isPending}
                          onSelect={() => {
                            toggle.mutate(agent);
                          }}
                        >
                          {agent.status === 'ACTIVE' ? <PowerOff /> : <Power />}
                          {agent.status === 'ACTIVE' ? 'Disable' : 'Enable'}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          destructive
                          onSelect={() => {
                            remove.reset();
                            setDeleteTarget(agent);
                          }}
                        >
                          <Trash2 /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {formTarget !== null && (
        <AgentFormDialog
          key={formTarget === 'new' ? 'new' : formTarget.id}
          agent={formTarget === 'new' ? null : formTarget}
          onClose={() => {
            setFormTarget(null);
          }}
          onCreated={(agent, apiKey) => {
            setRevealed({ agent, apiKey });
          }}
        />
      )}

      <SecretRevealDialog
        secret={revealed?.apiKey ?? null}
        agentName={revealed?.agent.name ?? ''}
        onClose={() => {
          setRevealed(null);
        }}
      />

      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRotateTarget(null);
        }}
        title={`Rotate the key for ${rotateTarget?.name ?? 'agent'}?`}
        description="The current key stops working immediately, and approved requests that were not yet executed can no longer run."
        confirmLabel="Rotate key"
        pending={rotate.isPending}
        error={rotate.error}
        onConfirm={() => {
          if (rotateTarget) rotate.mutate(rotateTarget);
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={`Delete ${deleteTarget?.name ?? 'agent'}?`}
        description="Its key stops working and its policies and approval requests are deleted. Audit history is kept."
        confirmLabel="Delete agent"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget);
        }}
      />
    </>
  );
}
