import { expect, test, type Page } from '@playwright/test';
import { OPERATOR_REPLY, signInOperator } from './signed-in';

// The Sessions tab holds the Agent select disabled while the loading skeleton
// shows: before the first reply, and again after every filter change until
// the reply for the new filters arrives.

const now = new Date().toISOString();
const session = (id: string, agent: string, status: string) => ({
  id, article_id: null, scout_run_id: null, agent, model: 'm', status, summary: 'ok', error: null,
  tokens_input: 1, tokens_output: 1, cost_usd: 0.01, llm_calls: 1, started_at: now,
  ended_at: status === 'running' ? null : now, article_title: 'An article', kind: 'pipeline',
});
const sessions = [session('s1', 'researcher', 'done'), session('s2', 'writer', 'failed')];

async function mockAgent(page: Page, release: Promise<void>): Promise<void> {
  await signInOperator(page);
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/api/me') return json(OPERATOR_REPLY);
    if (url.pathname === '/api/platforms') {
      return json({ platforms: [{ id: 'sleekdrops', name: 'SleekDrops', monetisation: 'amazon', distribution_enabled: false,
        site_url: 'https://sleekdrops.example',
        links: { production: { url: 'https://sleekdrops.example', branch: 'main' }, development: { url: null, branch: 'develop' } },
        categories: [], post_types: [], editions: [] }] });
    }
    if (url.pathname === '/api/sessions') {
      const status = url.searchParams.get('status');
      const agent = url.searchParams.get('agent');
      // Replies for a filtered view wait, so the test can look at the loading state.
      if (status !== null || agent !== null) await release;
      return json({
        sessions: sessions.filter((s) => (status === null || s.status === status) && (agent === null || s.agent === agent)),
        budgets: { default_seconds: 3600 },
        agents: ['researcher', 'writer'],
        has_more: false,
      });
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"not mocked"}' });
  });
}

test('the Agent select is disabled while a filter change loads, and enabled once its reply arrives', async ({ page }) => {
  let releaseFiltered = () => {};
  const filteredReply = new Promise<void>((resolve) => { releaseFiltered = resolve; });
  await mockAgent(page, filteredReply);
  await page.goto('/');
  await page.getByRole('button', { name: 'Sessions', exact: true }).or(page.getByRole('tab', { name: 'Sessions' })).first().click();

  const select = page.getByLabel('Agent', { exact: true });
  await expect(page.locator('.table-scroll[aria-label="Agent sessions"]')).toBeVisible();
  await expect(select).toBeEnabled();

  await page.getByRole('group').getByRole('button', { name: 'Failed', exact: true }).click();
  await expect(page.locator('.empty-state[aria-busy="true"]')).toBeVisible();
  await expect(select).toBeDisabled();

  releaseFiltered();
  await expect(page.locator('.table-scroll[aria-label="Agent sessions"]')).toBeVisible();
  await expect(select).toBeEnabled();
});
