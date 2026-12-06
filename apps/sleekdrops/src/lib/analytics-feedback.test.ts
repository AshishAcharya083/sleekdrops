/**
 * The in-app feedback dialog, asserted where the visitor actually meets it: on
 * the dialog the **real** SDK mounts into its shadow host once the environment's
 * feedback audience, read from the flags host, includes the visitor.
 *
 * What is pinned here is what the site decides and what it relies on: that the
 * widget follows the feedback control the build was given - nothing without a
 * flags host or an audience - that its heading is the site's own copy, passed
 * through the SDK's `feedback.title` option, and that the installed SDK lays the
 * dialog out wide where it fits, with the page screenshot the visitor annotates
 * beside the form rather than shrunk to a thumbnail above it, and as a single
 * column sized to fit a phone where it does not.
 *
 * The SDK builds the dialog with plain DOM calls, so `mountDom` below is a
 * document just complete enough to hold it - nothing about the widget or about
 * `analytics.ts` is stubbed.
 *
 * Run it with `pnpm --filter @hulaki/sleekdrops test`: substituting the env seam
 * needs node's `--experimental-test-module-mocks`, which that script passes.
 */

import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { analyticsIngestFake, type FeedbackAudience } from './service-fakes.ts';

/** Feedback control on, as a develop build given a flags host has it. */
let feedbackControl: { host: string } | undefined = { host: 'http://flags.test' };

mock.module(new URL('./analytics-env.ts', import.meta.url).href, {
  namedExports: {
    analyticsEnv: () => ({
      key: 'dtp_test',
      host: 'http://analytics.test',
      ...(feedbackControl === undefined ? {} : { feedbackControl }),
      defaultConsent: 'granted',
    }),
  },
});

type AnalyticsModule = typeof import('./analytics.ts');

const { denyConsent, grantConsent } = (await import(
  new URL('./analytics.ts', import.meta.url).href
)) as AnalyticsModule;

// The feedback control polls the flags host until its client shuts down, which
// the withdrawal path does.
afterEach(() => {
  denyConsent();
  feedbackControl = { host: 'http://flags.test' };
});

/** One node of the document the SDK builds its dialog in. */
interface FakeElement {
  tagName: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  type: string;
  src: string;
  async: boolean;
  width: number;
  height: number;
  value: string;
  placeholder: string;
  maxLength: number;
  style: Record<string, string>;
  childNodes: FakeElement[];
  shadowRoot: FakeElement | undefined;
  classList: {
    add(name: string): void;
    remove(name: string): void;
    toggle(name: string, force?: boolean): void;
    contains(name: string): boolean;
  };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  attachShadow(init: { mode: string }): FakeElement;
  append(...nodes: FakeElement[]): void;
  appendChild(node: FakeElement): FakeElement;
  insertBefore(node: FakeElement, before: FakeElement | null): FakeElement;
  remove(): void;
  addEventListener(): void;
  removeEventListener(): void;
  getContext(): null;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

function createElement(tagName: string): FakeElement {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const node: FakeElement = {
    tagName,
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    type: '',
    src: '',
    async: false,
    width: 0,
    height: 0,
    value: '',
    placeholder: '',
    maxLength: 0,
    style: {},
    childNodes: [],
    shadowRoot: undefined,
    classList: {
      add: (name) => void classes.add(name),
      remove: (name) => void classes.delete(name),
      toggle: (name, force) =>
        void ((force ?? !classes.has(name)) ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (name, value) => void attributes.set(name, value),
    getAttribute: (name) => attributes.get(name) ?? null,
    attachShadow: () => (node.shadowRoot = createElement('#shadow-root')),
    append: (...nodes) => void node.childNodes.push(...nodes),
    appendChild: (child) => (node.childNodes.push(child), child),
    insertBefore: (child, before) => {
      const at = before === null ? -1 : node.childNodes.indexOf(before);
      node.childNodes.splice(at === -1 ? node.childNodes.length : at, 0, child);
      return child;
    },
    remove: () => {
      /* detachment is not observed by anything asserted here */
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
  };
  return node;
}

/**
 * The first element in `root`'s tree - shadow trees included - carrying `className`,
 * matched as one of the element's classes the way a `.class` selector would.
 */
function findByClass(root: FakeElement, className: string): FakeElement | undefined {
  for (const child of [...(root.shadowRoot ? [root.shadowRoot] : []), ...root.childNodes]) {
    if (child.className.split(' ').includes(className)) return child;
    const found = findByClass(child, className);
    if (found) return found;
  }
  return undefined;
}

/** One storage area, scoped to whatever installs it. */
function createStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string): string | null => entries.get(key) ?? null,
    setItem: (key: string, value: string): void => void entries.set(key, value),
    removeItem: (key: string): void => void entries.delete(key),
  };
}

/**
 * Install a document the SDK can mount into, and answer with its `<body>` - the
 * dialog's shadow host is appended there, so it is where the assertions start.
 */
function mountDom(feedbackAudience: FeedbackAudience = 'everyone'): FakeElement {
  const body = createElement('body');
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const location = {
    pathname: '/',
    href: 'https://sleekdrops.com/',
    origin: 'https://sleekdrops.com',
    hostname: 'sleekdrops.com',
    protocol: 'https:',
  };
  const window = {
    localStorage,
    sessionStorage,
    location,
    navigator: { userAgent: 'node' },
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  };
  const document = {
    body,
    head: createElement('head'),
    documentElement: createElement('html'),
    createElement,
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
    referrer: '',
    visibilityState: 'visible',
    cookie: '',
  };
  Object.assign(globalThis, {
    window,
    document,
    localStorage,
    sessionStorage,
    location,
    // The ingest, and the flags host answering with this environment's audience.
    fetch: analyticsIngestFake({ feedbackAudience }).fetch,
  });
  return body;
}

/**
 * The dialog mounted under `body`, once the SDK's lazily imported feedback chunk
 * has landed. Resolves to undefined if it never mounts, so a widget that silently
 * stopped appearing fails rather than passes.
 */
async function mountedDialog(body: FakeElement): Promise<FakeElement | undefined> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const panel = findByClass(body, 'panel');
    if (panel) return panel;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return undefined;
}

async function feedbackTitle(body: FakeElement): Promise<string | undefined> {
  await mountedDialog(body);
  return findByClass(body, 'title')?.textContent;
}

/** The stylesheet the dialog is drawn with, as the SDK wrote it into the shadow root. */
async function feedbackStyles(body: FakeElement): Promise<string> {
  await mountedDialog(body);
  const host = body.childNodes.find((node) => node.getAttribute('data-devteam-feedback') !== null);
  const style = host?.shadowRoot?.childNodes.find((node) => node.tagName === 'style');
  return style?.textContent ?? '';
}

test('the site names the feedback dialog', async () => {
  const body = mountDom();

  grantConsent();

  assert.equal(await feedbackTitle(body), 'Send feedback by drawing or describing');
});

test('no feedback widget is shown while the audience leaves the visitor out', async () => {
  const body = mountDom('nobody');

  grantConsent();

  assert.equal(await mountedDialog(body), undefined);
});

test('a build without a flags host shows no feedback widget', async () => {
  feedbackControl = undefined;
  const body = mountDom('everyone');

  grantConsent();

  assert.equal(await mountedDialog(body), undefined);
});

/**
 * A dialog back at a single 560 px column on a desktop is silent: the widget
 * still works, only with the page screenshot the visitor is meant to annotate
 * shrunk to a thumbnail. This is what says so out loud.
 */
test('the feedback dialog is laid out wide, with the screenshot beside the form', async () => {
  const body = mountDom();

  grantConsent();
  const styles = await feedbackStyles(body);

  assert.match(
    styles,
    /\.stage \{[^}]*grid-template-columns: minmax\(0, 1fr\) clamp\(/,
    'expected the screenshot column beside the form column',
  );
  assert.match(styles, /\.stage\.compact \{[^}]*minmax\(0, 560px\)/, 'expected the compact fallback');
  assert.match(styles, /@media \(max-width: 860px\)/, 'expected the single-column mobile layout');
});

/**
 * Where two columns do not fit, the screenshot sits above the form, and flex
 * sizing decides whether Send stays on a phone's screen: a `.preview` that may
 * not shrink keeps the screenshot at its full height and pushes the comment box
 * and Send off the bottom, behind a scroll inside the dialog that nothing
 * signals, and a taller `.comment` minimum adds to it. This pins both.
 */
test('the feedback dialog keeps the flex sizing its mobile layout needs', async () => {
  const body = mountDom();

  grantConsent();
  const styles = await feedbackStyles(body);

  const preview = /\.preview \{([^}]*)\}/.exec(styles)?.[1];
  assert.ok(preview, 'expected a .preview rule');
  assert.doesNotMatch(
    preview,
    /flex-shrink/,
    'the screenshot must stay shrinkable, or it pushes the comment box and Send off a phone screen',
  );
  assert.match(
    styles,
    /\.comment \{[^}]*min-height: 72px/,
    'the comment box must keep the minimum height the mobile column is sized around',
  );
});
