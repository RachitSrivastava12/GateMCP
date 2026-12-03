import { KeyRound, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { CopyButton } from './CopyButton';

/**
 * Shows a newly issued agent API key exactly once. The key is held only in
 * component state and is dropped when the dialog closes.
 */
export function SecretRevealDialog({
  secret,
  agentName,
  onClose,
}: {
  secret: string | null;
  agentName: string;
  onClose: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const close = () => {
    setAcknowledged(false);
    onClose();
  };
  return (
    <Dialog
      open={secret !== null}
      onOpenChange={(open) => {
        if (!open && acknowledged) close();
      }}
    >
      <DialogContent
        size="md"
        onEscapeKeyDown={(e) => {
          if (!acknowledged) e.preventDefault();
        }}
        onPointerDownOutside={(e) => {
          e.preventDefault();
        }}
      >
        <DialogHeader
          icon={<KeyRound />}
          title={`API key for ${agentName}`}
          description="Copy this key now. GateMCP stores only its hash and will never show it again."
        />
        <DialogBody className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/[0.06] p-2 pl-3.5">
            <code
              className="min-w-0 flex-1 font-mono text-[13px] break-all text-foreground select-all"
              data-testid="revealed-api-key"
            >
              {secret}
            </code>
            {secret && <CopyButton value={secret} label="Copy key" showLabel />}
          </div>
          <div className="flex gap-2.5 rounded-lg border border-warning/25 bg-warning/[0.06] p-3 text-[13px] text-warning/90">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>
              Treat this key like a password. Store it in your agent&apos;s secret manager; anyone
              holding it can call tools as this agent.
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px]">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => {
                setAcknowledged(e.target.checked);
              }}
              className="size-4 accent-[var(--primary)]"
            />
            I have stored this key securely
          </label>
        </DialogBody>
        <DialogFooter>
          <Button onClick={close} disabled={!acknowledged}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
