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
 * column sized to fit a phone where it does not. It also pins that the screenshot
 * of a scrolled page is taken where the visitor is looking, which the patch in
 * `patches/` restores until the SDK fixes it.
 *
 * The SDK builds the dialog with plain DOM calls, so `mountDom` below is a
 * document just complete enough to hold it - nothing about the widget or about
 * `analytics.ts` is stubbed. Only the third-party `modern-screenshot` renderer
 * the SDK captures with is replaced, so a test can read what it was asked for.
 *
 * Run it with `pnpm --filter @hulaki/sleekdrops test`: substituting the env seam
 * needs node's `--experimental-test-module-mocks`, which that script passes.
 */

import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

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

/**
 * `modern-screenshot` as the SDK's feedback chunk imports it. It is the SDK's own
 * dependency, so it resolves from the SDK's location, to its ESM entry.
 */
function screenshotModuleUrl(): string {
  const sdkRequire = createRequire(import.meta.resolve('@getdevteam/analytics-web'));
  const manifestPath = sdkRequire.resolve('modern-screenshot/package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    exports: { '.': { import: string } };
  };
  return new URL(manifest.exports['.'].import, pathToFileURL(manifestPath)).href;
}

/** The options of every capture the SDK started, in order. */
const screenshotRequests: Record<string, unknown>[] = [];

mock.module(screenshotModuleUrl(), {
  namedExports: {
    createContext: async (_node: unknown, options: Record<string, unknown>) => {
      screenshotRequests.push(options);
      return {};
    },
    domToCanvas: async () => createElement('canvas'),
    destroyContext: () => {},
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
  screenshotRequests.length = 0;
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
  removeAttribute(name: string): void;
  attachShadow(init: { mode: string }): FakeElement;
  append(...nodes: FakeElement[]): void;
  appendChild(node: FakeElement): FakeElement;
  replaceChildren(...nodes: FakeElement[]): void;
  insertBefore(node: FakeElement, before: FakeElement | null): FakeElement;
  remove(): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(): void;
  dispatch(type: string): void;
  getContext(): null;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

/**
 * Attach `nodes` to the document, loading each `<iframe>` the way a browser does
 * once it is in the tree - the SDK's capture waits for its style sandbox to load.
 */
function attach(nodes: FakeElement[]): void {
  for (const node of nodes) {
    if (node.tagName === 'iframe') setTimeout(() => node.dispatch('load'), 0);
  }
}

function createElement(tagName: string): FakeElement {
  const classes = new Set<string>();
  const attributes = new Map<string, string>();
  const listeners = new Map<string, (() => void)[]>();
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
    removeAttribute: (name) => void attributes.delete(name),
    attachShadow: () => (node.shadowRoot = createElement('#shadow-root')),
    append: (...nodes) => {
      node.childNodes.push(...nodes);
      attach(nodes);
    },
    appendChild: (child) => (node.childNodes.push(child), child),
    replaceChildren: (...nodes) => void node.childNodes.splice(0, Infinity, ...nodes),
    insertBefore: (child, before) => {
      const at = before === null ? -1 : node.childNodes.indexOf(before);
      node.childNodes.splice(at === -1 ? node.childNodes.length : at, 0, child);
      return child;
    },
    remove: () => {
      /* detachment is not observed by anything asserted here */
    },
    addEventListener: (type, listener) =>
      void listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: () => {},
    dispatch: (type) => listeners.get(type)?.forEach((listener) => listener()),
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
function mountDom(
  feedbackAudience: FeedbackAudience = 'everyone',
  scroll: { x: number; y: number } = { x: 0, y: 0 },
): FakeElement {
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
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: scroll.x,
    scrollY: scroll.y,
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
    // What the open dialog reads to place focus and fit the screenshot.
    HTMLElement: class {},
    getComputedStyle: () => ({}),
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

/**
 * The options the SDK started its screenshot with, once the visitor has pressed
 * the feedback button. Undefined if no capture starts.
 */
async function screenshotRequest(body: FakeElement): Promise<Record<string, unknown> | undefined> {
  await mountedDialog(body);
  const button = findByClass(body, 'fab');
  assert.ok(button, 'expected the feedback button');
  button.dispatch('click');
  for (let attempt = 0; attempt < 200 && screenshotRequests.length === 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return screenshotRequests[0];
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

/**
 * The screenshot is taken of the window's viewport, and `restoreScrollPosition`
 * already scrolls the clone to where the visitor is. Translating the clone by the
 * scroll on top of that, as published 0.13.4 does, shows the page twice as far
 * down - the footer or a blank sheet - instead of what the visitor reports on.
 */
test('a scrolled page is captured where the visitor is looking', async () => {
  const body = mountDom('everyone', { x: 0, y: 2400 });

  grantConsent();
  const request = await screenshotRequest(body);

  assert.ok(request, 'expected pressing Feedback to capture the page');
  assert.deepEqual(request.features, { restoreScrollPosition: true });
  assert.equal(
    (request.style as { transform?: string } | undefined)?.transform,
    undefined,
    'the scroll is applied once, by restoreScrollPosition, not again by a translate',
  );
});
