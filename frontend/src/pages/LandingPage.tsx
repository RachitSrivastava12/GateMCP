import {
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  CirclePause,
  CircleX,
  LockKeyhole,
  ScrollText,
  ShieldCheck,
  Waypoints,
} from 'lucide-react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';

const GITHUB_URL = 'https://github.com/RachitSrivastava12/GateMCP';
const SELF_HOST_DOCS_URL = `${GITHUB_URL}#quick-start-docker-compose`;

const decisions = [
  { icon: Check, label: 'Allow', detail: 'Execute the tool', tone: 'text-success' },
  {
    icon: CirclePause,
    label: 'Require approval',
    detail: 'Hold for a human',
    tone: 'text-warning',
  },
  { icon: CircleX, label: 'Deny', detail: 'Stop before execution', tone: 'text-destructive' },
] as const;

const capabilities = [
  {
    icon: ShieldCheck,
    index: '01',
    title: 'Decide before execution',
    description:
      'Apply explicit policies to agent and tool combinations. A denied call never reaches the upstream MCP server.',
  },
  {
    icon: LockKeyhole,
    index: '02',
    title: 'Keep a human in the loop',
    description:
      'Pause sensitive calls for review. Approval is bound to the exact arguments the agent proposed.',
  },
  {
    icon: ScrollText,
    index: '03',
    title: 'See every decision',
    description:
      'Inspect an audit trail of tool calls, policy outcomes, approvals, and executions from one console.',
  },
] as const;

function SpectrumRule() {
  return (
    <span className="inline-flex h-px w-16 overflow-hidden" aria-hidden="true">
      <span className="w-1/4 bg-indigo-300" />
      <span className="w-1/4 bg-sky-300" />
      <span className="w-1/4 bg-emerald-300" />
      <span className="w-1/4 bg-amber-300" />
    </span>
  );
}

export function LandingPage() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border">
        <nav
          className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-5 sm:px-8"
          aria-label="Primary"
        >
          <Link
            to="/"
            className="rounded-md focus-visible:outline-2 focus-visible:outline-ring"
            aria-label="GateMCP home"
          >
            <Logo />
          </Link>
          <div className="flex items-center gap-5 text-[13px]">
            <a
              href={SELF_HOST_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:inline"
            >
              Self-host GateMCP
            </a>
            <Link
              to="/login"
              className="inline-flex h-9 items-center gap-2 rounded-md border border-white/15 px-3 font-medium transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-ring"
            >
              Open console <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-7xl items-center gap-12 px-5 pt-20 pb-24 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(430px,0.88fr)] lg:gap-16 lg:pt-28 lg:pb-32">
          <div className="max-w-2xl">
            <div className="mb-7 flex items-center gap-3 text-[11px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
              <SpectrumRule /> Open-source · self-hostable · MCP security
            </div>
            <h1 className="max-w-2xl text-[clamp(3.2rem,7vw,6rem)] leading-[1.02] font-semibold tracking-[-0.065em]">
              Every agent tool call. <span className="text-muted-foreground">Under control.</span>
            </h1>
            <p className="mt-7 max-w-xl text-base leading-7 text-muted-foreground sm:text-lg sm:leading-8">
              The open-source, self-hosted control layer for AI agents. GateMCP sits between agents
              and MCP servers to enforce policies, hold sensitive actions for approval, and record
              what happened.
            </p>
            <div className="mt-9 flex flex-wrap items-center gap-4">
              <Link
                to="/demo"
                className="inline-flex h-11 items-center gap-2 rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-ring"
              >
                Try interactive demo <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                View on GitHub <ArrowUpRight className="size-4" aria-hidden="true" />
              </a>
            </div>
            <a
              href={SELF_HOST_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground underline decoration-white/20 underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              Self-host GateMCP documentation{' '}
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </a>
          </div>

          <div
            className="overflow-hidden rounded-lg border bg-card"
            aria-label="Illustration of the GateMCP request flow"
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <span className="font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                Request flow
              </span>
              <span className="inline-flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="size-1.5 rounded-full bg-success" /> Gateway
              </span>
            </div>
            <div className="p-5 sm:p-6">
              <div className="grid grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2 text-center">
                <div className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-md border bg-background px-2">
                  <Bot className="size-5 text-muted-foreground" aria-hidden="true" />
                  <span className="text-xs font-medium">AI agent</span>
                </div>
                <ArrowRight className="size-4 text-muted-foreground/70" aria-hidden="true" />
                <div className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-md border border-white/25 bg-white/[0.045] px-2">
                  <img src="/gatemcp-prism.svg" alt="" width="24" height="24" className="size-6" />
                  <span className="text-xs font-semibold">GateMCP</span>
                </div>
                <ArrowRight className="size-4 text-muted-foreground/70" aria-hidden="true" />
                <div className="flex min-h-24 flex-col items-center justify-center gap-2 rounded-md border bg-background px-2">
                  <Waypoints className="size-5 text-muted-foreground" aria-hidden="true" />
                  <span className="text-xs font-medium">MCP server</span>
                </div>
              </div>
              <div className="mt-7 border-t pt-5">
                <p className="mb-3 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
                  Policy outcomes
                </p>
                <div className="divide-y rounded-md border bg-background px-4">
                  {decisions.map(({ icon: Icon, label, detail, tone }) => (
                    <div key={label} className="flex items-center gap-3 py-3 text-[13px]">
                      <Icon className={`size-4 shrink-0 ${tone}`} aria-hidden="true" />
                      <span className="font-medium">{label}</span>
                      <span className="ml-auto text-right text-muted-foreground">{detail}</span>
                    </div>
                  ))}
                </div>
                <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <ScrollText className="size-3.5" aria-hidden="true" /> Every decision enters the
                  audit trail.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="how-it-works" className="border-y bg-card/50 scroll-mt-8">
          <div className="mx-auto max-w-7xl px-5 py-20 sm:px-8 lg:py-24">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground uppercase">
                Built for operational control
              </p>
              <h2 className="mt-4 text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
                A clear boundary between intent and action.
              </h2>
              <p className="mt-4 text-sm leading-7 text-muted-foreground sm:text-base">
                Agents can request tools. GateMCP decides what reaches the server and what needs a
                person first.
              </p>
            </div>
            <div className="mt-12 grid gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-3">
              {capabilities.map(({ icon: Icon, index, title, description }) => (
                <article key={index} className="bg-card p-6 sm:p-8">
                  <div className="flex items-center justify-between text-muted-foreground">
                    <Icon className="size-5" aria-hidden="true" />
                    <span className="font-mono text-xs">{index}</span>
                  </div>
                  <h3 className="mt-8 text-base font-semibold tracking-tight">{title}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">{description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-7 px-5 py-20 sm:px-8 md:flex-row md:items-end lg:py-24">
          <div>
            <p className="font-mono text-[11px] tracking-[0.12em] text-muted-foreground uppercase">
              Your gateway, in view
            </p>
            <h2 className="mt-4 max-w-xl text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
              See the policy before the action.
            </h2>
            <p className="mt-4 max-w-xl text-sm leading-7 text-muted-foreground">
              Explore the browser-only simulation, then self-host GateMCP to configure servers and
              agents, review real approvals, and inspect your own audit log.
            </p>
          </div>
          <Link
            to="/demo"
            className="inline-flex h-11 shrink-0 items-center gap-2 rounded-md border border-white/20 px-5 text-sm font-medium transition-colors hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-ring"
          >
            Try the demo <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-5 py-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <span>GateMCP · Open-source, self-hosted MCP security.</span>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            View source on GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}
