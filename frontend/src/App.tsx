import { CircleAlert, CircleCheck, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL, ApiError, fetchHealth, type HealthResponse } from './lib/api';

type HealthState =
  { kind: 'loading' } | { kind: 'ok'; data: HealthResponse } | { kind: 'error'; message: string };

function useBackendHealth() {
  const [state, setState] = useState<HealthState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetchHealth(controller.signal)
      .then((data) => {
        setState({ kind: 'ok', data });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof ApiError ? error.message : 'Health check failed';
        setState({ kind: 'error', message });
      });
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { state, retry };
}

export default function App() {
  const { state, retry } = useBackendHealth();

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-8 px-6 py-12">
      <header className="flex items-center gap-3">
        <ShieldCheck className="size-7 text-neutral-300" aria-hidden="true" />
        <div>
          <h1 className="text-xl font-semibold tracking-tight">GateMCP</h1>
          <p className="text-sm text-neutral-400">
            Security, policy enforcement and human approval gateway for MCP tools.
          </p>
        </div>
      </header>

      <section
        aria-labelledby="backend-status-heading"
        className="rounded-lg border border-neutral-800 bg-neutral-900 p-5"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 id="backend-status-heading" className="text-sm font-medium text-neutral-200">
            Backend status
          </h2>
          <button
            type="button"
            onClick={retry}
            disabled={state.kind === 'loading'}
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-neutral-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Recheck
          </button>
        </div>

        <div className="mt-4 text-sm" role="status" aria-live="polite">
          {state.kind === 'loading' && (
            <p className="flex items-center gap-2 text-neutral-400">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              Checking backend…
            </p>
          )}
          {state.kind === 'ok' && (
            <p className="flex items-center gap-2 text-emerald-400">
              <CircleCheck className="size-4" aria-hidden="true" />
              Healthy
              <span className="text-neutral-500">
                · responded at {new Date(state.data.timestamp).toLocaleTimeString()}
              </span>
            </p>
          )}
          {state.kind === 'error' && (
            <p className="flex items-center gap-2 text-red-400">
              <CircleAlert className="size-4" aria-hidden="true" />
              {state.message}
            </p>
          )}
        </div>

        <p className="mt-4 font-mono text-xs break-all text-neutral-500">{API_BASE_URL}</p>
      </section>
    </main>
  );
}
