import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, KeyRound, LoaderCircle, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/auth/session';
import { Field } from '@/components/Field';
import { Logo } from '@/components/Logo';
import { InlineError } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { API_BASE_URL, ApiError, api, fetchHealth } from '@/lib/api';
import { fieldErrors } from '@/lib/errors';
import { cn } from '@/lib/utils';

function BackendHealth() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => fetchHealth(signal),
    retry: false,
    refetchInterval: 15_000,
  });
  const ok = health.data !== undefined && !health.isError;
  return (
    <div
      className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
      role="status"
    >
      <span
        className={cn(
          'size-1.5 rounded-full',
          health.isPending
            ? 'bg-muted-foreground'
            : ok
              ? 'bg-success shadow-[0_0_8px_var(--success)]'
              : 'bg-destructive',
        )}
        aria-hidden="true"
      />
      {health.isPending ? 'Checking backend…' : ok ? 'Backend online' : 'Backend unreachable'}
      <span className="font-mono text-muted-foreground/60">
        {API_BASE_URL.replace(/^https?:\/\//, '')}
      </span>
    </div>
  );
}

function SignInForm({ initialEmail }: { initialEmail: string }) {
  const { signIn } = useAuth();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const mutation = useMutation({
    mutationFn: () => signIn(email.trim(), password),
    onError: () => {
      setPassword('');
    },
  });
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    mutation.mutate();
  };
  const tooMany = mutation.error instanceof ApiError && mutation.error.status === 429;
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <Field id="login-email" label="Email">
        <Input
          id="login-email"
          type="email"
          autoComplete="username"
          required
          autoFocus
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
      </Field>
      <Field id="login-password" label="Password">
        <Input
          id="login-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </Field>
      {mutation.error && (
        <InlineError
          error={
            tooMany
              ? mutation.error
              : mutation.error instanceof ApiError && mutation.error.status === 400
                ? new ApiError('Enter a valid email and password')
                : mutation.error
          }
        />
      )}
      <Button type="submit" className="w-full" disabled={mutation.isPending || !email || !password}>
        {mutation.isPending ? <LoaderCircle className="animate-spin" /> : <Lock />}
        Sign in
      </Button>
    </form>
  );
}

function BootstrapForm({ onDone }: { onDone: (email: string) => void }) {
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = confirm.length > 0 && password !== confirm;
  const mutation = useMutation({
    mutationFn: () => api.bootstrap(token.trim(), email.trim(), password),
    onSuccess: ({ admin }) => {
      setToken('');
      setPassword('');
      setConfirm('');
      toast.success('Administrator created', { description: 'Sign in with your new account.' });
      onDone(admin.email);
    },
  });
  const errors = fieldErrors(mutation.error);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!mismatch) mutation.mutate();
  };
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-[13px] text-muted-foreground">
        Create the first administrator. Requires the server&apos;s{' '}
        <code className="rounded bg-white/5 px-1 font-mono text-xs">ADMIN_BOOTSTRAP_TOKEN</code>;
        this works only once.
      </p>
      <Field id="bootstrap-token" label="Bootstrap token">
        <Input
          id="bootstrap-token"
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => {
            setToken(e.target.value);
          }}
        />
      </Field>
      <Field id="bootstrap-email" label="Email" error={errors.email}>
        <Input
          id="bootstrap-email"
          type="email"
          autoComplete="username"
          value={email}
          aria-invalid={Boolean(errors.email)}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
      </Field>
      <Field
        id="bootstrap-password"
        label="Password"
        hint="At least 12 characters."
        error={errors.password}
      >
        <Input
          id="bootstrap-password"
          type="password"
          autoComplete="new-password"
          value={password}
          aria-invalid={Boolean(errors.password)}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </Field>
      <Field
        id="bootstrap-confirm"
        label="Confirm password"
        error={mismatch ? 'Passwords do not match' : undefined}
      >
        <Input
          id="bootstrap-confirm"
          type="password"
          autoComplete="new-password"
          value={confirm}
          aria-invalid={mismatch}
          onChange={(e) => {
            setConfirm(e.target.value);
          }}
        />
      </Field>
      {mutation.error && Object.keys(errors).length === 0 && <InlineError error={mutation.error} />}
      <Button
        type="submit"
        className="w-full"
        disabled={mutation.isPending || !token || !email || !password || mismatch}
      >
        {mutation.isPending ? <LoaderCircle className="animate-spin" /> : <KeyRound />}
        Create administrator
      </Button>
    </form>
  );
}

const HIGHLIGHTS = [
  { icon: ShieldCheck, text: 'Deterministic, default-deny tool policies' },
  { icon: Sparkles, text: 'Human approval bound to exact arguments' },
  { icon: ArrowRight, text: 'Every decision recorded in the audit log' },
];

export function LoginPage() {
  const [tab, setTab] = useState('signin');
  const [email, setEmail] = useState('');
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4 py-10">
      <div
        className="bg-grid pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute top-[-20%] left-1/2 h-[480px] w-[720px] -translate-x-1/2 rounded-full bg-[oklch(0.55_0.2_285/22%)] blur-[120px]"
        aria-hidden="true"
      />
      <div className="relative w-full max-w-[400px] animate-in fade-in-0 slide-in-from-bottom-2 duration-500">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo compact className="mb-5 scale-125" />
          <h1 className="text-2xl font-semibold tracking-tight">Sign in to GateMCP</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Security and approval gateway for AI agent tool calls
          </p>
        </div>
        <div className="rounded-xl border bg-card/80 p-6 shadow-2xl shadow-black/40 backdrop-blur">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="mb-5 grid w-full grid-cols-2">
              <TabsTrigger value="signin">Sign in</TabsTrigger>
              <TabsTrigger value="bootstrap">First-time setup</TabsTrigger>
            </TabsList>
            <TabsContent value="signin">
              <SignInForm key={email} initialEmail={email} />
            </TabsContent>
            <TabsContent value="bootstrap">
              <BootstrapForm
                onDone={(created) => {
                  setEmail(created);
                  setTab('signin');
                }}
              />
            </TabsContent>
          </Tabs>
        </div>
        <ul className="mt-6 space-y-2">
          {HIGHLIGHTS.map(({ icon: Icon, text }) => (
            <li
              key={text}
              className="flex items-center justify-center gap-2 text-xs text-muted-foreground"
            >
              <Icon className="size-3.5 text-primary" aria-hidden="true" />
              {text}
            </li>
          ))}
        </ul>
        <div className="mt-6 space-y-2">
          <BackendHealth />
          <p className="text-center text-[11px] text-muted-foreground/60">
            Sessions are held in memory only. Reloading the page signs you out.
          </p>
        </div>
      </div>
    </div>
  );
}
