import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AuthProvider } from '@/auth/AuthProvider';
import { useAuth } from '@/auth/session';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiError } from '@/lib/api';
import { LandingPage } from '@/pages/LandingPage';

// Keep the public landing page independent of the authenticated console bundle.
const AppShell = lazy(() => import('@/components/AppShell').then((m) => ({ default: m.AppShell })));
const LoginPage = lazy(() => import('@/pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const PublicDemoPage = lazy(() =>
  import('@/pages/PublicDemoPage').then((m) => ({ default: m.PublicDemoPage })),
);
// Pages load on demand; the chart library is only fetched with the overview.
const OverviewPage = lazy(() =>
  import('@/pages/OverviewPage').then((m) => ({ default: m.OverviewPage })),
);
const ServersPage = lazy(() =>
  import('@/pages/ServersPage').then((m) => ({ default: m.ServersPage })),
);
const AgentsPage = lazy(() =>
  import('@/pages/AgentsPage').then((m) => ({ default: m.AgentsPage })),
);
const PoliciesPage = lazy(() =>
  import('@/pages/PoliciesPage').then((m) => ({ default: m.PoliciesPage })),
);
const ApprovalsPage = lazy(() =>
  import('@/pages/ApprovalsPage').then((m) => ({ default: m.ApprovalsPage })),
);
const PlaygroundPage = lazy(() =>
  import('@/pages/PlaygroundPage').then((m) => ({ default: m.PlaygroundPage })),
);
const AuditPage = lazy(() => import('@/pages/AuditPage').then((m) => ({ default: m.AuditPage })));
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        refetchOnWindowFocus: true,
        // Client errors (4xx) are final; retry network failures and 5xx once.
        retry: (failureCount, error) =>
          failureCount < 1 &&
          !(error instanceof ApiError && error.status !== undefined && error.status < 500),
      },
    },
  });
}

function AuthenticatedApp() {
  const { session } = useAuth();
  if (!session) {
    return (
      <Suspense
        fallback={<div className="min-h-dvh bg-background" role="status" aria-label="Loading" />}
      >
        <Routes>
          <Route index element={<LandingPage />} />
          <Route path="demo" element={<PublicDemoPage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    );
  }
  return (
    <Suspense
      fallback={<div className="min-h-dvh bg-background" role="status" aria-label="Loading" />}
    >
      <Routes>
        <Route path="demo" element={<PublicDemoPage />} />
        <Route element={<AppShell />}>
          <Route index element={<OverviewPage />} />
          <Route path="login" element={<Navigate to="/" replace />} />
          <Route path="servers" element={<ServersPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="policies" element={<PoliciesPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="playground" element={<PlaygroundPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={250}>
        <BrowserRouter>
          <AuthProvider>
            <AuthenticatedApp />
          </AuthProvider>
        </BrowserRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
