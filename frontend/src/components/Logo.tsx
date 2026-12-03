import { cn } from '@/lib/utils';

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <img src="/gatemcp-prism.svg" alt="" width="32" height="32" className="size-8 shrink-0" />
      {!compact && <span className="text-[15px] font-semibold tracking-tight">GateMCP</span>}
    </div>
  );
}
