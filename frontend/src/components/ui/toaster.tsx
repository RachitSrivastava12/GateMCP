import { Toaster as Sonner } from 'sonner';

export function Toaster() {
  return (
    <Sonner
      theme="dark"
      position="top-right"
      closeButton
      toastOptions={{
        classNames: {
          toast:
            '!bg-popover !border !border-border !text-popover-foreground !shadow-2xl !shadow-black/50 !rounded-lg',
          description: '!text-muted-foreground',
        },
      }}
    />
  );
}
