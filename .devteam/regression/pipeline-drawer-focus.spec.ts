import { expect, test, type Page } from '@playwright/test';

// The article drawer keeps keyboard focus while its actions run: the button
// that was pressed turns disabled, and Tab must still land inside the drawer,
// never on the top bar behind it.

const now = new Date().toISOString();
const article = (over: Record<string, unknown>) => ({
  id: 'a1', title: 'Failed article', slug: 'failed-article', category: 'guides', post_type: 'guide',
  stage: 'write', status: 'failed', revision_round: 0, seo_score: null, hero_image_url: null,
  edition_id: 'au', event_starts_at: null, odds_as_at: null, error: 'The writer gave up.',
  failure_class: 'genuine', stage_attempts: 1, published_at: null, created_at: now, updated_at: now,
  attempt: 1, ...over,
});
const articles = [
  article({}),
  article({ id: 'a2', title: 'Running article', slug: 'running-article', status: 'running', error: null, failure_class: null }),
];
const detail = (a: ReturnType<typeof article>) => ({
  article: {
    ...a, hero_alt: null, research: null, keyword_plan: null, editorial_angle: null, structure_shape: null,
    outline: null, draft_md: 'Draft', seo_review: null, frontmatter: null,
    affiliate_links: [{ slug: 'deal', default_url: `https://example.com/${'long-path-segment-'.repeat(12)}` }],
  },
  sessions: [{
    id: `s-${a.id}`, article_id: a.id, scout_run_id: null, agent: 'writer', stage: 'write', model: 'm',
    status: a.status === 'running' ? 'running' : 'failed', summary: null, error: null, tokens_input: 1,
    tokens_output: 1, cost_usd: '0.01', llm_calls: 1, started_at: now, ended_at: a.status === 'running' ? null : now,
  }],
});

async function mockAgent(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('sleekdrops_admin_token', 'test-token'));
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/api/platforms') {
      return json({ platforms: [{ id: 'sleekdrops', name: 'SleekDrops', monetisation: 'amazon', distribution_enabled: false,
        site_url: 'https://sleekdrops.example', categories: [], post_types: [], editions: [] }] });
    }
    if (pathname === '/api/articles') return json({ articles });
    const one = pathname.match(/^\/api\/articles\/(a\d)$/);
    if (one) return json(detail(articles.find((a) => a.id === one[1])!));
    if (route.request().method() === 'POST' && pathname.startsWith('/api/articles/')) {
      // Slow enough that the pressed button is still disabled when Tab is pressed.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return json(pathname.endsWith('/test-stage') ? { stage: 'write', output: { ok: true } } : { ok: true });
    }
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"not mocked"}' });
  });
}

const focusInDrawer = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.drawer'));

async function openArticle(page: Page, title: string): Promise<void> {
  await mockAgent(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Pipeline', exact: true }).or(page.getByRole('tab', { name: 'Pipeline' })).first().click();
  await page.locator('button.cardlet', { hasText: title }).click();
  await expect(page.getByRole('dialog', { name: title })).toBeVisible();
}

test('focus stays in the drawer after a confirmed retry disables its button', async ({ page }) => {
  await openArticle(page, 'Failed article');
  await page.locator('.drawer-foot button', { hasText: 'Retry from this stage' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: /retry/i }).last().click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(await focusInDrawer(page)).toBe(true);
  await page.keyboard.press('Tab');
  expect(await focusInDrawer(page)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await focusInDrawer(page)).toBe(true);
});

test('Tab stays in the drawer while Cancel run is in flight', async ({ page }) => {
  await openArticle(page, 'Running article');
  await page.locator('.drawer-foot button', { hasText: 'Cancel run' }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  expect(await focusInDrawer(page)).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await focusInDrawer(page)).toBe(true);
});

test('Tab stays in the drawer while Test this step only runs', async ({ page }) => {
  await openArticle(page, 'Failed article');
  await page.getByRole('button', { name: 'Test this step only' }).first().focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  expect(await focusInDrawer(page)).toBe(true);
});

test('a confirmation over the drawer keeps Tab to itself and hands focus back', async ({ page }) => {
  await openArticle(page, 'Failed article');
  const rerun = page.getByRole('button', { name: 'Run whole pipeline again' });
  await rerun.click();
  const confirm = page.getByRole('alertdialog');
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    expect(await confirm.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(rerun).toBeFocused();
});

test('long affiliate URLs wrap inside the links table', async ({ page }) => {
  await openArticle(page, 'Failed article');
  const region = page.locator('.ap-links .table-scroll');
  const [tableWidth, regionWidth] = await region.evaluate((el) => [el.querySelector('table')!.scrollWidth, el.clientWidth]);
  expect(tableWidth).toBeLessThanOrEqual(regionWidth);
});
