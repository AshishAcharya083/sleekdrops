/**
 * The Channels screen's layout promises. The panel has no component harness,
 * so these read the page, the shared components and the stylesheet the way
 * published-layout.test.ts does.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRule, mediaBlocks, readSource } from './source-test.ts';

const page = readSource('pages/Channels.tsx');
const components = readSource('components.tsx');
const styles = readSource('styles.css');

/** The source of the page-local component `name`, up to the next top-level function. */
function component(name: string): string {
  const start = page.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Channels.tsx has no ${name}`);
  const next = page.indexOf('\nfunction ', start + 1);
  return page.slice(start, next === -1 ? undefined : next);
}

const QUEUE_COLUMNS = ['Select', 'Article', 'Status', 'Placement', 'Attempts', 'Reason / last error', 'Post', 'Actions'];

test('the queue renders through the shared stacked ScrollTable, every cell labelled by its column', () => {
  const panel = component('QueuePanel');
  assert.match(panel, /<ScrollTable label=\{regionLabel\} stack>\s*<table className=\{stale \? 'queue-table stale' : 'queue-table'\}>/);
  assert.doesNotMatch(page, /table-stack/, 'the page never writes the stacked-row class itself');
  assert.doesNotMatch(page, /@media/, 'and no media query of its own reflows the table');
  const labels = [...component('QueueRow').matchAll(/<td\b[^>]*data-label="([^"]+)"/g)].map((cell) => cell[1]);
  assert.deepEqual(labels, QUEUE_COLUMNS, 'each row cell carries its header as data-label, in column order');
  assert.equal(component('QueueRow').match(/<td\b/g)?.length, QUEUE_COLUMNS.length, 'no cell without a label');
});

test('the row cells take the stacked-card roles: checkbox beside the title, actions in their own row', () => {
  const row = component('QueueRow');
  assert.match(row, /<td className="chk stack-media" data-label="Select">\s*<label className="chk-hit">/);
  assert.match(row, /<td className="stack-lead" data-label="Article">/);
  assert.match(row, /<td className="stack-actions" data-label="Actions">\s*<div className="acts">/);
  assert.match(cssRule(styles, '.chk-hit'), /width:\s*44px;\s*height:\s*44px/, 'a 44px hit box at every width');
  assert.match(cssRule(styles, '.card.table-scroll.table-stack td.stack-actions .acts > :last-child'), /margin-left:\s*auto/, 'Open pins right in the card');
});

test('the pinned Actions column and the sideways-scroll hint are gone', () => {
  assert.doesNotMatch(styles, /\.queue-card\b/);
  assert.doesNotMatch(styles, /position:\s*sticky;\s*right:\s*0/);
  assert.doesNotMatch(page, /scroll-hint|Scroll the table sideways/);
});

test('a blank reason or post reads as a dash in the table and drops out of a card', () => {
  assert.match(cssRule(styles, '.queue-table td:empty::before'), /content:\s*'\\2014'/);
  assert.match(cssRule(styles, '.card.table-scroll.table-stack td:empty'), /display:\s*none/);
  assert.doesNotMatch(component('QueueRow'), /'—'/, 'the row writes no dash of its own, so the cell stays empty');
});

test('the queue lands with nothing selected and the bulk bar opens only on a tick', () => {
  assert.match(page, /useState<Set<string>>\(new Set\(\)\)/, 'the selection starts empty');
  assert.doesNotMatch(page, /defaultChecked/, 'no row is pre-ticked');
  assert.match(page, /\{summary\.total > 0 && \(\s*<div className="bulkbar"/, 'the bar only opens on a tick');
});

test('a confirmed Retry or Release locks its dialog however many items it moves', () => {
  const panel = component('QueuePanel');
  assert.match(panel, /onConfirm=\{\(\) => void recover\(confirming\.action, confirming\.ids, BULK_MOVE\)\}/);
  assert.match(panel, /<BulkConfirm[\s\S]*?busy=\{moves\.busy === BULK_MOVE\}/);
  assert.doesNotMatch(panel, /ids\.length === 1 \? ids\[0\]/, 'the busy key never depends on the count');
});

test('select-all sits above the table at every width and keeps its name', () => {
  const panel = component('QueuePanel');
  const tools = panel.slice(panel.indexOf('<div className="queue-tools">'), panel.indexOf('</label>', panel.indexOf('<div className="queue-tools">')));
  assert.match(tools, /<label className="select-all">/);
  assert.match(tools, /aria-label="Select all held and failed items shown by the current filter"/);
  assert.match(tools, /<\/span>\s*Select all held and failed\s*$/, 'the visible words start the accessible name');
  assert.ok(panel.indexOf('queue-tools') < panel.indexOf('<ScrollTable'), 'outside the table, so a hidden header row cannot hide it');
  assert.match(panel, /<th className="chk" scope="col">\s*<span className="sr">Select<\/span>/);
});

test('every row button is named for its row', () => {
  const row = component('QueueRow');
  assert.match(row, /aria-label=\{`\$\{RECOVERY_LABEL\[action\]\} \$\{title\}`\}/, 'Retry and Release name the article');
  assert.match(row, /aria-label=\{`Open \$\{title\}`\}/);
  const channelRow = component('ChannelRow');
  for (const name of ['Reconnect ${title}', 'Replace token for ${title}', 'Disconnect ${title}']) {
    assert.ok(channelRow.includes(`aria-label={\`${name}\`}`), name);
  }
  assert.match(page, /aria-label=\{`Replace token for \$\{channelTitle\(channel\)\}`\}/, "a banner's Replace token names its channel");
});

test('a stale channel list is hatched and dashed, never faded', () => {
  assert.match(page, /className=\{`chan-list\$\{stale \? ' stale' : ''\}`\}/);
  assert.match(cssRule(styles, '.chan-list.stale'), /border-style:\s*dashed/);
  const rows = cssRule(styles, '.chan-list.stale .chan-row');
  assert.match(rows, /repeating-linear-gradient/);
  assert.doesNotMatch(rows, /opacity/, 'fading the text would drop it below AA');
  assert.doesNotMatch(cssRule(styles, '.banner-sub'), /opacity/, 'nor is the staleness banner sub line faded');
  assert.doesNotMatch(page, /opacity/);
  assert.match(page, /<StaleNote stale=\{stale\} \/>/);
});

test('the tab draws its overlays, notices, states and placeholders with the shared components', () => {
  for (const tag of ['<Drawer', '<ConfirmDialog', '<Notice', '<EmptyState', '<StaleNote', '<Skeleton', '<ToneBadge']) {
    assert.ok(page.includes(tag), `uses ${tag}`);
  }
  assert.doesNotMatch(page, /drawer-overlay|confirm-overlay|confirm-modal|bulk-toast|empty-channels|className="skel"/);
  assert.doesNotMatch(page, /function (StatusBadge|ChannelSkeleton|DisconnectModal)\b/);
  assert.doesNotMatch(page, /className=\{?`?badge /, 'no badge colour class written in the page');
  assert.match(component('BulkConfirm'), /<ConfirmDialog\s+wide\s+title=\{`\$\{RECOVERY_LABEL\[action\]\} \$\{recoveryItems\(action, count\)\}\?`\}/);
  assert.match(component('DisconnectDialog'), /title=\{`Disconnect \$\{label\}\?`\}/);
  assert.match(component('ItemDrawer'), /returnFocus=\{returnFocus\}/, "focus goes back to the row's Open button");
});

test('Skeleton, Notice and ToneBadge carry what the tab needs', () => {
  assert.match(components, /<div\s+className="skeleton"\s+role=\{label \? 'status' : undefined\}\s+aria-label=\{label\}\s+aria-hidden=\{label \? undefined : true\}/);
  assert.match(components, /<span key=\{`\$\{index\}-\$\{width\}`\} className="skel" style=\{\{ width \}\} \/>/);
  assert.match(components, /\{onDismiss && \(\s*<button type="button" className="btn ghost small" onClick=\{onDismiss\}>\s*Dismiss/);
  assert.match(components, /\{live \? \(\s*<span className="live" aria-hidden="true" \/>/);
});

test('only a skeleton width is set inline on the tab', () => {
  assert.doesNotMatch(page, /style=\{\{/);
});

test('the Insights readings stack on a phone instead of clipping at the drawer edge', () => {
  const drawer = component('ItemDrawer');
  assert.match(drawer, /<ScrollTable label="Insights readings for this post" stack>\s*<table className="insights">/);
  assert.match(drawer, /<td className="stack-lead" data-label="Read at">/);
  assert.match(cssRule(styles, '.drawer .card.table-scroll table'), /min-width:\s*0/);
});

test('the tab sizes itself only at the named tablet and phone widths', () => {
  const block = styles.slice(styles.indexOf('/* ══ Channels and the distribution queue'), styles.indexOf('/* ── Settings tab'));
  const widths = mediaBlocks(block).flatMap((media) => media.widths);
  assert.ok(widths.length > 0);
  assert.deepEqual([...new Set(widths)].sort(), [520, 900, 901]);
});

test('the tab motion honours reduced motion', () => {
  const block = styles.slice(styles.indexOf('/* ══ Channels and the distribution queue'), styles.indexOf('/* ── Settings tab'));
  const reduced = mediaBlocks(block).find((media) => media.query.includes('prefers-reduced-motion: reduce'));
  assert.ok(reduced, 'the Channels block has a reduced-motion block');
  assert.match(reduced.body, /\.chan-row, \.chip, \.placement-option \{ transition: none; \}/);
  assert.match(reduced.body, /\.skel, \.live \{ animation: none; \}/);
});
