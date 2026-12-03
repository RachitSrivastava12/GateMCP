import { formatRelative, humanize } from '@/lib/format';
import { describeEntry, EVENT_LABELS } from '@/lib/labels';
import type { AuditEntry } from '@/lib/types';
import { cn } from '@/lib/utils';

function dotClass(entry: AuditEntry): string {
  if (entry.eventType === 'ADMIN_ACTION') return 'bg-[oklch(0.7_0.14_320)]';
  if (entry.policyDecision === 'DENY' || entry.eventType === 'APPROVAL_REJECTED')
    return 'bg-destructive';
  if (entry.executionStatus === 'FAILED' || entry.executionStatus === 'TIMED_OUT')
    return 'bg-destructive';
  if (entry.eventType === 'APPROVAL_REQUESTED') return 'bg-warning';
  if (entry.eventType === 'APPROVAL_EXPIRED') return 'bg-muted-foreground';
  return 'bg-success';
}

function outcome(entry: AuditEntry): string | null {
  if (entry.eventType === 'ADMIN_ACTION') return entry.admin?.email ?? 'Administrator';
  if (entry.policyDecision === 'DENY') return 'Denied';
  if (entry.eventType === 'TOOL_CALL' || entry.eventType === 'APPROVED_CALL_EXECUTED') {
    return humanize(entry.executionStatus);
  }
  return null;
}

export function ActivityFeed({ entries }: { entries: AuditEntry[] }) {
  return (
    <ol className="relative space-y-0.5">
      {entries.map((entry) => (
        <li key={entry.id}>
          <div className="flex items-start gap-3 rounded-md px-2 py-2 transition-colors hover:bg-white/[0.03]">
            <span
              className={cn('mt-1.5 size-2 shrink-0 rounded-full', dotClass(entry))}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{describeEntry(entry)}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {[
                  EVENT_LABELS[entry.eventType],
                  entry.eventType === 'ADMIN_ACTION' ? null : entry.agentName,
                  outcome(entry),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <time
              dateTime={entry.createdAt}
              className="shrink-0 text-[11px] text-muted-foreground tabular"
              title={new Date(entry.createdAt).toLocaleString()}
            >
              {formatRelative(entry.createdAt)}
            </time>
          </div>
        </li>
      ))}
    </ol>
  );
}
