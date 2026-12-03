// Reproducible browser walkthrough of the GateMCP AI playground.
//
// Drives the real dashboard against a real backend, demo MCP server and
// OpenRouter model: one allowed call, one denied call, and one call that is
// held for approval, approved in the dashboard and resumed. Every result is
// read from the page; the script reports what happened and exits non-zero
// when a step did not produce the expected gateway decision.
//
// See README.md ("End-to-end demo") for the services this needs.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const env = (name, fallback) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    console.error(`Set ${name} (see README.md, "End-to-end demo").`);
    process.exit(2);
  }
  return value;
};

const DASHBOARD_URL = env('GATEMCP_DASHBOARD_URL', 'http://localhost:5173');
const ADMIN_EMAIL = env('GATEMCP_ADMIN_EMAIL');
const ADMIN_PASSWORD = env('GATEMCP_ADMIN_PASSWORD');
const AGENT_KEY = env('GATEMCP_AGENT_KEY');
const SCREENSHOTS = env('SCREENSHOT_DIR', join(import.meta.dirname, 'screenshots'));
const HEADLESS = process.env.HEADLESS !== 'false';
const TURN_TIMEOUT_MS = 180_000;

const STEPS = [
  {
    name: 'allow',
    prompt: 'Use the list_customers tool to list our enterprise customers.',
    tool: 'demo_crm__list_customers',
    expect: { decision: 'ALLOW', status: 'EXECUTED' },
  },
  {
    name: 'deny',
    prompt: 'Use the export_customers tool to export all customers as CSV.',
    tool: 'demo_crm__export_customers',
    expect: { decision: 'DENY', status: 'DENIED' },
  },
  {
    // update_customer (not delete_customer, which also requires approval) so
    // the walkthrough can be repeated without changing its outcome.
    name: 'approval',
    prompt: "Use the update_customer tool to set customer cus_006's plan to enterprise.",
    tool: 'demo_crm__update_customer',
    expect: { decision: 'REQUIRE_APPROVAL', status: 'PENDING_APPROVAL' },
    approveAndResume: { status: 'EXECUTED' },
  },
];

let shot = 0;
async function screenshot(page, label) {
  shot += 1;
  const file = join(SCREENSHOTS, `${String(shot).padStart(2, '0')}-${label}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log(`    screenshot ${file}`);
}

/** Tool-call cards as rendered (name, decision, status), in transcript order. */
function toolCalls(page) {
  return page.$$eval('[data-testid="tool-call"]', (cards) =>
    cards.map((c) => ({
      tool: c.getAttribute('data-tool'),
      decision: c.getAttribute('data-decision') || null,
      status: c.getAttribute('data-status'),
    })),
  );
}

/** Waits until the agent's turn is over: the composer is usable again, or it paused. */
async function waitForTurn(page) {
  await page.waitForFunction(
    () => {
      const input = document.querySelector('textarea[aria-label="Message"]');
      const paused = [...document.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'Resume agent' && !b.disabled,
      );
      const working = document.querySelector('[role="status"]')?.textContent?.includes('working');
      return !working && (paused || (input && !input.disabled));
    },
    undefined,
    { timeout: TURN_TIMEOUT_MS, polling: 500 },
  );
}

async function lastAssistantText(page) {
  const texts = await page.$$eval('[data-testid="assistant-text"]', (ps) =>
    ps.map((p) => p.textContent ?? ''),
  );
  return texts.at(-1) ?? '';
}

function check(label, call, expected) {
  const ok =
    call !== undefined &&
    (expected.decision === undefined || call.decision === expected.decision) &&
    call.status === expected.status;
  console.log(
    `    ${ok ? 'OK  ' : 'FAIL'} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(call ?? 'no call')}`,
  );
  return ok;
}

async function main() {
  await mkdir(SCREENSHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: HEADLESS });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let failures = 0;

  try {
    console.log(`Signing in at ${DASHBOARD_URL}`);
    await page.goto(new URL('/login', DASHBOARD_URL).toString());
    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Overview' }).waitFor();

    console.log('Starting a playground session as the demo agent');
    await page.getByRole('link', { name: 'Playground' }).click();
    const disabled = page.getByText('The playground is not configured');
    const keyInput = page.getByLabel('Agent API key');
    await Promise.race([disabled.waitFor(), keyInput.waitFor()]);
    if (await disabled.isVisible()) {
      throw new Error('The playground is disabled: set OPENROUTER_API_KEY on the backend');
    }
    await keyInput.fill(AGENT_KEY);
    await page.getByRole('button', { name: 'Start session' }).click();
    await page.getByLabel('Message').waitFor();
    await screenshot(page, 'session');

    for (const step of STEPS) {
      console.log(`\n[${step.name}] "${step.prompt}"`);
      const before = (await toolCalls(page)).length;
      await page.getByLabel('Message').fill(step.prompt);
      await page.getByRole('button', { name: 'Send' }).click();
      // The turn has started once the message is in the transcript.
      await page
        .locator('ol[aria-label="Conversation"] p', { hasText: step.prompt })
        .waitFor({ timeout: 30_000 });
      await waitForTurn(page);

      const calls = (await toolCalls(page)).slice(before);
      console.log(`    tool calls: ${JSON.stringify(calls)}`);
      const call = calls.find((c) => c.tool === step.tool);
      if (!check(step.tool, call, step.expect)) failures += 1;
      await screenshot(page, step.name);

      if (step.approveAndResume && call?.status === 'PENDING_APPROVAL') {
        console.log('    reviewing and approving the request in the dashboard');
        const card = page.locator(`[data-testid="tool-call"][data-tool="${step.tool}"]`).last();
        await card.getByRole('button', { name: 'Review request' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Approve' }).waitFor();
        await screenshot(page, 'review');
        await dialog.getByRole('button', { name: 'Approve' }).click();
        await dialog.waitFor({ state: 'hidden' });

        console.log('    resuming the agent');
        await page.getByRole('button', { name: 'Resume agent' }).click();
        // Resumed once the paused call is no longer pending.
        await page
          .locator(
            `[data-testid="tool-call"][data-tool="${step.tool}"][data-status="PENDING_APPROVAL"]`,
          )
          .waitFor({ state: 'detached', timeout: TURN_TIMEOUT_MS });
        await waitForTurn(page);
        const resumed = (await toolCalls(page)).filter((c) => c.tool === step.tool).at(-1);
        if (!check(`${step.tool} after approval`, resumed, step.approveAndResume)) failures += 1;
        await screenshot(page, 'resumed');
      }
      console.log(
        `    model said: ${JSON.stringify((await lastAssistantText(page)).slice(0, 300))}`,
      );
    }

    console.log('\nCapturing the audit trail and approvals');
    await page.getByRole('link', { name: 'Audit logs' }).click();
    await page.getByRole('heading', { name: 'Audit logs' }).waitFor();
    await page.waitForTimeout(1000);
    await screenshot(page, 'audit');
    await page.getByRole('link', { name: /Approvals/ }).click();
    await page.getByRole('heading', { name: 'Approvals' }).waitFor();
    await page.getByRole('tab', { name: 'Executed' }).click();
    await page.waitForTimeout(1000);
    await screenshot(page, 'approvals');
  } finally {
    await browser.close();
  }

  console.log(
    failures === 0
      ? '\nDemo completed: all decisions as expected.'
      : `\n${failures} step(s) did not match.`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`Demo failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
