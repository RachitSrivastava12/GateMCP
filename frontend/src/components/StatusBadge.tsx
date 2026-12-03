import { Badge, type BadgeTone } from '@/components/ui/badge';
import { humanize } from '@/lib/format';
import { ACTION_LABELS, EVENT_LABELS } from '@/lib/labels';
import type {
  ApprovalStatus,
  AuditEventType,
  EntityStatus,
  ExecutionStatus,
  PolicyAction,
} from '@/lib/types';

const APPROVAL_TONES: Record<ApprovalStatus, BadgeTone> = {
  PENDING: 'warning',
  APPROVED: 'info',
  REJECTED: 'danger',
  EXPIRED: 'neutral',
  EXECUTING: 'primary',
  EXECUTED: 'success',
  FAILED: 'danger',
};

const ACTION_TONES: Record<PolicyAction, BadgeTone> = {
  ALLOW: 'success',
  DENY: 'danger',
  REQUIRE_APPROVAL: 'warning',
};

const EXECUTION_TONES: Record<ExecutionStatus, BadgeTone> = {
  NOT_EXECUTED: 'neutral',
  SUCCEEDED: 'success',
  FAILED: 'danger',
  TIMED_OUT: 'warning',
};

const EVENT_TONES: Record<AuditEventType, BadgeTone> = {
  TOOL_CALL: 'info',
  APPROVAL_REQUESTED: 'warning',
  APPROVAL_APPROVED: 'success',
  APPROVAL_REJECTED: 'danger',
  APPROVAL_EXPIRED: 'neutral',
  APPROVED_CALL_EXECUTED: 'primary',
  ADMIN_ACTION: 'violet',
};

export function EntityStatusBadge({ status }: { status: EntityStatus }) {
  return (
    <Badge tone={status === 'ACTIVE' ? 'success' : 'neutral'} dot>
      {status === 'ACTIVE' ? 'Active' : 'Disabled'}
    </Badge>
  );
}

export function ApprovalStatusBadge({ status }: { status: ApprovalStatus }) {
  return (
    <Badge tone={APPROVAL_TONES[status]} dot>
      {humanize(status)}
    </Badge>
  );
}

export function PolicyActionBadge({ action }: { action: PolicyAction }) {
  return <Badge tone={ACTION_TONES[action]}>{ACTION_LABELS[action]}</Badge>;
}

export function ExecutionStatusBadge({ status }: { status: ExecutionStatus }) {
  return <Badge tone={EXECUTION_TONES[status]}>{humanize(status)}</Badge>;
}

export function EventTypeBadge({ type }: { type: AuditEventType }) {
  return <Badge tone={EVENT_TONES[type]}>{EVENT_LABELS[type]}</Badge>;
}
