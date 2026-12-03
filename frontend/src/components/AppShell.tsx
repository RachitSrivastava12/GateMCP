import {
  Activity,
  Bot,
  FlaskConical,
  ChevronsUpDown,
  Gauge,
  Inbox,
  LoaderCircle,
  LogOut,
  Menu,
  Plug,
  ScrollText,
  Settings,
  ShieldHalf,
  type LucideIcon,
} from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { Suspense, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useAuth, useSession } from '@/auth/session';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip } from '@/components/ui/tooltip';
import { API_BASE_URL, fetchHealth } from '@/lib/api';
import { useStats } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Logo } from './Logo';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: 'pending';
}

const NAV: { heading: string; items: NavItem[] }[] = [
  {
    heading: 'Monitor',
    items: [
      { to: '/', label: 'Overview', icon: Gauge },
      { to: '/approvals', label: 'Approvals', icon: Inbox, badge: 'pending' },
      { to: '/audit', label: 'Audit logs', icon: ScrollText },
    ],
  },
  {
    heading: 'Try',
    items: [{ to: '/playground', label: 'Playground', icon: FlaskConical }],
  },
  {
    heading: 'Configure',
    items: [
      { to: '/servers', label: 'MCP servers', icon: Plug },
      { to: '/agents', label: 'Agents', icon: Bot },
      { to: '/policies', label: 'Policies', icon: ShieldHalf },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

function PendingCount() {
  const { data } = useStats('24h');
  const pending = data?.approvals.pending ?? 0;
  if (pending === 0) return null;
  return (
    <span
      className="ml-auto rounded-full bg-warning/15 px-1.5 py-px text-[11px] font-semibold text-warning tabular"
      aria-label={`${pending} pending`}
    >
      {pending > 99 ? '99+' : pending}
    </span>
  );
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-4" aria-label="Main">
      {NAV.map((group) => (
        <div key={group.heading}>
          <p className="mb-1.5 px-2.5 text-[11px] font-medium tracking-wider text-muted-foreground/70 uppercase">
            {group.heading}
          </p>
          <ul className="space-y-0.5">
            {group.items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.to === '/'}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      isActive
                        ? 'bg-white/[0.075] text-foreground'
                        : 'text-muted-foreground hover:bg-white/[0.045] hover:text-foreground',
                    )
                  }
                >
                  <item.icon className="size-4 shrink-0" aria-hidden="true" />
                  {item.label}
                  {item.badge === 'pending' && <PendingCount />}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function AccountMenu() {
  const { admin } = useSession();
  const { signOut } = useAuth();
  const initial = admin.email.charAt(0).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-md p-2 text-left transition-colors outline-none hover:bg-white/[0.04] focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-white/[0.05] text-xs font-semibold">
            {initial}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{admin.email}</span>
            <span className="block text-[11px] text-muted-foreground">Administrator</span>
          </span>
          <ChevronsUpDown className="size-4 text-muted-foreground" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-56">
        <DropdownMenuLabel className="truncate">{admin.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            signOut('manual');
          }}
        >
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BackendStatus() {
  const { data, isError, isPending } = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => fetchHealth(signal),
    refetchInterval: 30_000,
    retry: false,
  });
  const healthy = !isError && data !== undefined;
  const label = isPending ? 'Checking' : healthy ? 'Online' : 'Offline';
  return (
    <Tooltip
      content={
        healthy ? `Backend healthy · ${API_BASE_URL}` : `Backend unreachable · ${API_BASE_URL}`
      }
    >
      <span
        className="ml-auto flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
        role="status"
      >
        <Activity
          className={cn(
            'size-3',
            isPending ? 'text-muted-foreground' : healthy ? 'text-success' : 'text-destructive',
          )}
          aria-hidden="true"
        />
        {label}
      </span>
    </Tooltip>
  );
}

function SidebarContents({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      <div className="flex h-16 items-center gap-2 border-b px-4">
        <Logo compact />
        <div className="min-w-0">
          <p className="text-[13px] font-semibold leading-tight tracking-tight">GateMCP</p>
          <p className="text-[10px] leading-tight text-muted-foreground">Agent control layer</p>
        </div>
        <BackendStatus />
      </div>
      <Navigation {...(onNavigate && { onNavigate })} />
      <div className="border-t p-2">
        <AccountMenu />
      </div>
    </>
  );
}

export function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r bg-sidebar lg:flex">
        <SidebarContents />
      </aside>

      <DialogPrimitive.Root open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/60 data-[state=open]:animate-in data-[state=open]:fade-in-0 lg:hidden" />
          <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-sidebar data-[state=open]:animate-in data-[state=open]:slide-in-from-left lg:hidden">
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              Dashboard sections
            </DialogPrimitive.Description>
            <SidebarContents
              onNavigate={() => {
                setMobileOpen(false);
              }}
            />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur lg:hidden">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Open navigation"
            onClick={() => {
              setMobileOpen(true);
            }}
          >
            <Menu />
          </Button>
          <Logo />
        </header>
        <main
          key={location.pathname}
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8"
        >
          <Suspense
            fallback={
              <div className="flex justify-center py-24" role="status" aria-label="Loading page">
                <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
