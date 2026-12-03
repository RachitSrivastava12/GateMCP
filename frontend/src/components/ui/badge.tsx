import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&>svg]:size-3',
  {
    variants: {
      tone: {
        neutral: 'border-white/10 bg-white/[0.04] text-muted-foreground',
        success: 'border-success/25 bg-success/10 text-success',
        danger: 'border-destructive/30 bg-destructive/10 text-[oklch(0.72_0.17_25)]',
        warning: 'border-warning/25 bg-warning/10 text-warning',
        info: 'border-info/25 bg-info/10 text-info',
        primary: 'border-primary/30 bg-primary/10 text-[oklch(0.78_0.12_277)]',
        violet:
          'border-[oklch(0.7_0.14_320/30%)] bg-[oklch(0.7_0.14_320/10%)] text-[oklch(0.78_0.12_320)]',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export function Badge({
  className,
  tone,
  dot = false,
  children,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { dot?: boolean }) {
  return (
    <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}
