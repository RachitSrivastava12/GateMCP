import { ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Logo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <div className="relative flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-[oklch(0.72_0.16_277)] to-[oklch(0.55_0.2_300)] shadow-[0_0_20px_-4px_oklch(0.68_0.16_277/70%)]">
        <ShieldCheck className="size-4 text-white" strokeWidth={2.25} aria-hidden="true" />
      </div>
      {!compact && <span className="text-[15px] font-semibold tracking-tight">GateMCP</span>}
    </div>
  );
}
