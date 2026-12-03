import { humanize } from './format';
import type { AuditEntry, AuditEventType, PolicyAction } from './types';

export const ACTION_LABELS: Record<PolicyAction, string> = {
  ALLOW: 'Allow',
  DENY: 'Deny',
  REQUIRE_APPROVAL: 'Require approval',
};

export const EVENT_LABELS: Record<AuditEventType, string> = {
  TOOL_CALL: 'Tool call',
  APPROVAL_REQUESTED: 'Approval requested',
  APPROVAL_APPROVED: 'Approved',
  APPROVAL_REJECTED: 'Rejected',
  APPROVAL_EXPIRED: 'Approval expired',
  APPROVED_CALL_EXECUTED: 'Approved call executed',
  ADMIN_ACTION: 'Admin action',
};

export function policyActionLabel(action: PolicyAction): string {
  return ACTION_LABELS[action];
}

export function describeEntry(entry: AuditEntry): string {
  if (entry.eventType === 'ADMIN_ACTION') {
    const target = entry.agentName ?? entry.serverName ?? entry.toolName;
    return `${humanize(entry.action ?? 'admin action')}${target ? ` · ${target}` : ''}`;
  }
  const tool = entry.toolName ?? 'tool';
  return `${tool}${entry.serverName ? ` on ${entry.serverName}` : ''}`;
}
