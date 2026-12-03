import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';

/**
 * Displays text verbatim. Content is always a React text child, so upstream
 * or agent-supplied data can never be interpreted as HTML.
 */
export function CodeBlock({
  code,
  className,
  copy = true,
  label,
  maxHeight = 'max-h-80',
}: {
  code: string;
  className?: string;
  copy?: boolean;
  label?: string;
  maxHeight?: string;
}) {
  return (
    <div className={cn('group relative rounded-lg border bg-black/30', className)}>
      {label && (
        <div className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
          {label}
          {copy && <CopyButton value={code} label={`Copy ${label}`} className="-my-1 size-6" />}
        </div>
      )}
      <pre
        className={cn(
          'overflow-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre text-foreground/90',
          maxHeight,
        )}
      >
        <code>{code}</code>
      </pre>
      {copy && !label && (
        <CopyButton
          value={code}
          label="Copy to clipboard"
          className="absolute top-1.5 right-1.5 size-7 opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
        />
      )}
    </div>
  );
}
