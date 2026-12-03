import { cn } from '@/lib/utils';

/** The model ID comes from the backend configuration; only known provider IDs get a mark. */
export function ModelIdentity({ model, className }: { model: string; className?: string }) {
  const provider = model.startsWith('anthropic/')
    ? { icon: 'claude', label: 'Claude' }
    : model.startsWith('openai/')
      ? { icon: 'openai', label: 'OpenAI' }
      : model.startsWith('google/')
        ? { icon: 'gemini', label: 'Gemini' }
        : { icon: 'openrouter', label: 'OpenRouter' };
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-2', className)}>
      <img src={`/brands/${provider.icon}.svg`} alt="" className="size-4 shrink-0" />
      <span className="truncate font-mono text-xs" title={`${provider.label} · ${model}`}>
        {model}
      </span>
    </span>
  );
}
