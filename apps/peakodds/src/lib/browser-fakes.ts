// Test support: browser state for tests that run under node:test.

/** An in-memory Storage that behaves as a browser's localStorage does. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
  };
}

/** setTimeout and clearTimeout on a clock that moves only when a test calls advance(ms). */
export interface FakeTimers {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(handle: number): void;
  /** Moves the clock on by `ms`, running every timer that falls due, in order. */
  advance(ms: number): void;
}

export function fakeTimers(): FakeTimers {
  let nowMs = 0;
  let nextHandle = 1;
  const pending = new Map<number, { readonly dueMs: number; readonly callback: () => void }>();
  return {
    setTimeout(callback, delayMs) {
      const handle = nextHandle++;
      pending.set(handle, { dueMs: nowMs + delayMs, callback });
      return handle;
    },
    clearTimeout(handle) {
      pending.delete(handle);
    },
    advance(ms) {
      const untilMs = nowMs + ms;
      for (;;) {
        const due = [...pending].filter(([, timer]) => timer.dueMs <= untilMs).sort(([, a], [, b]) => a.dueMs - b.dueMs)[0];
        if (!due) break;
        const [handle, timer] = due;
        pending.delete(handle);
        nowMs = timer.dueMs;
        timer.callback();
      }
      nowMs = untilMs;
    },
  };
}

/** A clipboard that records what was written, or refuses every write as a browser does when permission is denied. */
export function fakeClipboard(options: { readonly refuses?: boolean } = {}): Pick<Clipboard, 'writeText'> & { written: string[] } {
  const written: string[] = [];
  return {
    written,
    async writeText(text) {
      if (options.refuses) throw new DOMException('Write permission denied.', 'NotAllowedError');
      written.push(text);
    },
  };
}

/** The page's text selection, as a Copy control's fallback leaves it. */
export class FakeDocument {
  selected: FakeElement | null = null;

  getSelection() {
    return {
      removeAllRanges: () => void (this.selected = null),
      addRange: (range: { selected: FakeElement | null }) => void (this.selected = range.selected),
    };
  }

  createRange() {
    const range = { selected: null as FakeElement | null, selectNodeContents: (node: FakeElement) => void (range.selected = node) };
    return range;
  }
}

const datasetKey = (attribute: string) => attribute.slice('data-'.length).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const dataAttribute = (key: string) => `data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

/**
 * The few DOM members the site's client scripts touch - attributes, dataset,
 * hidden, [attribute] queries, closest and listeners - enough to run them
 * under node:test. Pass it where a script takes a ParentNode with asParentNode.
 */
export class FakeElement {
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly ownerDocument: FakeDocument;
  readonly dataset: Record<string, string | undefined>;
  parent: FakeElement | null = null;
  textContent = '';
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor(ownerDocument: FakeDocument, attributes: Record<string, string> = {}, children: FakeElement[] = []) {
    this.ownerDocument = ownerDocument;
    for (const [name, value] of Object.entries(attributes)) this.attributes.set(name, value);
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
    const attributesOf = this.attributes;
    this.dataset = new Proxy({} as Record<string, string | undefined>, {
      get: (_, key) => (typeof key === 'string' ? attributesOf.get(dataAttribute(key)) : undefined),
      set: (_, key, value) => (typeof key === 'string' ? (attributesOf.set(dataAttribute(key), String(value)), true) : false),
      deleteProperty: (_, key) => (typeof key === 'string' ? (attributesOf.delete(dataAttribute(key)), true) : false),
      has: (_, key) => typeof key === 'string' && attributesOf.has(dataAttribute(key)),
      ownKeys: () => [...attributesOf.keys()].filter((name) => name.startsWith('data-')).map(datasetKey),
      getOwnPropertyDescriptor: (_, key) =>
        typeof key === 'string' && attributesOf.has(dataAttribute(key))
          ? { enumerable: true, configurable: true, value: attributesOf.get(dataAttribute(key)) }
          : undefined,
    });
  }

  get hidden(): boolean {
    return this.attributes.has('hidden');
  }

  set hidden(value: boolean) {
    if (value) this.attributes.set('hidden', '');
    else this.attributes.delete('hidden');
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  private static attributeOf(selector: string): string {
    const attribute = /^\[([a-z-]+)\]$/.exec(selector)?.[1];
    if (!attribute) throw new Error(`The fake only supports [attribute] selectors, not ${selector}`);
    return attribute;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const attribute = FakeElement.attributeOf(selector);
    return this.children.flatMap((child) => [...(child.attributes.has(attribute) ? [child] : []), ...child.querySelectorAll(selector)]);
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): FakeElement | null {
    const attribute = FakeElement.attributeOf(selector);
    return this.attributes.has(attribute) ? this : (this.parent?.closest(selector) ?? null);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /** Runs this element's listeners for `type` with `event`, as a browser dispatching it would. */
  dispatch(type: string, event: object = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  click(): void {
    this.dispatch('click', { button: 0 });
  }
}

/** A fake element passed where a client script takes a ParentNode. */
export const asParentNode = (element: FakeElement): ParentNode => element as unknown as ParentNode;
