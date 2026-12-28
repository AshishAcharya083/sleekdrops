import { expect, test, type Page } from '@playwright/test';
import { OPERATOR_REPLY, signInOperator } from './signed-in';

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
  article({ hero_image_url: 'https://images.example/hero.jpg' }),
  article({ id: 'a2', title: 'Running article', slug: 'running-article', status: 'running', error: null, failure_class: null }),
  article({ id: 'a3', title: 'Held article', slug: 'held-article', stage: 'publish', status: 'waiting_approval', error: null,
    failure_class: null, approval_reason: 'Two prices are not in the research.' }),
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

const offerRow = (goSlug: string, productName: string) => ({
  goSlug, productName, provenance: 'none', label: 'No destination', destination: null, destinationNote: null,
  price: null, asAt: null, stale: false, preorder: false, releaseDate: null, inBody: true, pending: false, offer: null,
});
const offers = {
  article: { id: 'a1', title: 'Failed article', slug: 'failed-article', stage: 'write', status: 'failed' },
  coverage: {
    rows: [offerRow('kettle', 'Kettle'), offerRow('toaster', 'Toaster')],
    counts: { editor: 0, resolved: 0, healed: 0, none: 2 }, covered: 0, total: 2,
  },
  history: {}, today: now.slice(0, 10),
};

async function mockAgent(page: Page): Promise<void> {
  await signInOperator(page);
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/api/me') return json(OPERATOR_REPLY);
    if (pathname === '/api/platforms') {
      return json({ platforms: [{ id: 'sleekdrops', name: 'SleekDrops', monetisation: 'amazon', distribution_enabled: false,
        site_url: 'https://sleekdrops.example',
        links: { production: { url: 'https://sleekdrops.example', branch: 'main' }, development: { url: null, branch: 'develop' } },
        categories: [], post_types: [], editions: [] }] });
    }
    if (pathname === '/api/articles') return json({ articles });
    if (pathname === '/api/articles/a1/offers') return json(offers);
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

async function openPipeline(page: Page): Promise<void> {
  await mockAgent(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Pipeline', exact: true }).or(page.getByRole('tab', { name: 'Pipeline' })).first().click();
}

async function openArticle(page: Page, title: string): Promise<void> {
  await openPipeline(page);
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

test('a press on the dimmed page closes the drawer and hands focus back to its lane card', async ({ page }) => {
  await openArticle(page, 'Failed article');
  await page.mouse.click(40, 400);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('button.cardlet', { hasText: 'Failed article' })).toBeFocused();
});

test('a press outside a confirmation cancels it and hands focus back to its opener', async ({ page }) => {
  await openArticle(page, 'Failed article');
  const rerun = page.getByRole('button', { name: 'Run whole pipeline again' });
  await rerun.click();
  await page.mouse.click(10, 10);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(rerun).toBeFocused();
});

test('a lane card says why it failed in red and what it waits for in amber', async ({ page }) => {
  await openPipeline(page);
  const card = (title: string) => page.locator('button.cardlet', { hasText: title });
  await expect(card('Failed article').locator('.cardlet-reason.red')).toHaveText('The writer gave up.');
  await expect(card('Held article').locator('.cardlet-reason.amber')).toHaveText('Two prices are not in the research.');
});

test('the hero alt text field in the panel is a 44px target', async ({ page }) => {
  await openArticle(page, 'Failed article');
  const alt = page.locator('.drawer .hero-alt input');
  const box = await alt.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
});

test('the Offers screen keeps its own context lane look', async ({ page }) => {
  await openArticle(page, 'Failed article');
  await page.getByRole('button', { name: 'review offers' }).click();
  const heading = page.locator('.board-behind .lane h4');
  await expect(heading).toHaveCSS('text-transform', 'uppercase');
  await expect(heading).toHaveCSS('font-size', '11.5px');
  const cards = page.locator('.board-behind .cardlet');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveCSS('margin-bottom', '8px');
  await expect(page.locator('.board-behind .cardlet .meta').first()).toHaveCSS('display', 'flex');
});
