// What a post says and what it carries, decided without a model and without a
// network.
//
// Every rung of both ladders is reachable from here: the copy writer is a stub
// whose replies the test chooses, and the card renderer is a stub that either
// returns bytes or throws. That is the only way the interesting cases - a
// second slop trip, a rights-unsafe hero, an image model that is down - are
// testable at all, because each of them is a thing that happens to one post in
// a hundred and none of them can be provoked live.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unreachable';

const { render, needsDisclosure, AFFILIATE_DISCLOSURE, FIRST_COMMENT_CUE, LINK_IN_BIO_CUE, channelSpec } =
  await import('./index.js');
const { clamp, fallbackHeadline, headlineTrip, HEADLINE_MAX_CHARS, withinTagLimits } = await import('./copy.js');
const { detectSlop, houseBlock } = await import('../../content/slop.js');
const { recordingLogger } = await import('../../lib/recordingLogger.js');

import type { CopyWriter } from './copy.js';
import type { CaptionStyle } from './index.js';
import type { CardRenderer, CardUploader } from './image.js';
import type { ImageModel } from '../../llm/index.js';
import type { DistributableArticle } from '../types.js';

/** Copy the scan passes: specific, priced, and nothing on the banned lists. */
const CLEAN = 'The $549 Sony XM6 leads on the 7:12; the $399 Bose is the one to buy under $400.';
const CLEANER = 'Four weeks of listings, and the $549 Sony XM6 still beats the $399 Bose.';
/** Copy the scan trips on: six pieces of banned vocabulary in one line. */
const SLOPPY = 'Unlock a seamless, robust audio landscape as we delve into the myriad options.';
/** Copy the scan likes and the site may never post: nobody here has used these. */
const HANDS_ON = 'We tested these headphones for three weeks on the 7:12 and the noise floor held.';

const DEK =
  'The noise floor drops 12 dB on the 7:12, and the $399 Bose is the one to buy under $400. That is the whole finding.';
const HERO = 'https://example.supabase.co/storage/v1/object/public/images/heroes/quiet-commutes.png';
/** The site the post links to: the article's own platform's publish target. */
const SITE = { siteUrl: 'https://sleekdrops.com' };

function article(fields: Partial<DistributableArticle> = {}): DistributableArticle {
  return {
    id: '00000000-0000-0000-0000-000000000001',
    platform_id: 'sleekdrops',
    slug: 'quiet-commutes',
    title: 'The headphones for a quiet commute',
    frontmatter: {
      title: 'The headphones for a quiet commute',
      dek: DEK,
      heroImage: HERO,
    },
    hero_image_url: null,
    hero_image_source: 'generated',
    keyword_plan: { intent: 'Commercial Investigation', primaryKeyword: 'best noise cancelling headphones' },
    ...fields,
  };
}

/** A copy call that replies with the given lines in order, repeating the last. */
function writer(...replies: string[]): CopyWriter & { calls: Array<string | undefined> } {
  const calls: Array<string | undefined> = [];
  const stub = async (_request: unknown, complaint?: string): Promise<string> => {
    calls.push(complaint);
    return replies[Math.min(calls.length - 1, replies.length - 1)];
  };
  return Object.assign(stub as CopyWriter, { calls });
}

const NANO_BANANA: ImageModel = 'gemini-2.5-flash-image';

/** A site with no voice notes and no hashtags: captions as they were before either existed. */
const PLAIN_STYLE: CaptionStyle = { voice_notes: '', hashtags: [], hashtag_networks: ['instagram'] };
const plainStyle = async (): Promise<CaptionStyle> => PLAIN_STYLE;

/** A card renderer that succeeds, and the uploads it produced. */
function cardStub(): {
  renderCard: CardRenderer;
  uploadCard: CardUploader;
  imageModelFor: (platformId: string) => Promise<ImageModel>;
  captionStyleFor: () => Promise<CaptionStyle>;
  keys: string[];
} {
  const keys: string[] = [];
  return {
    renderCard: async () => ({ data: Buffer.from('card-bytes'), mimeType: 'image/png' }),
    uploadCard: async (objectName) => {
      keys.push(objectName);
      return `https://example.supabase.co/storage/v1/object/public/images/${objectName}`;
    },
    imageModelFor: async () => NANO_BANANA,
    captionStyleFor: plainStyle,
    keys,
  };
}

const BUCKET = 'https://example.supabase.co/storage/v1/object/public/images';

/** An uploaded object name or URL without the random part that makes each upload's name its own. */
function withoutSuffix(name: string | null): string {
  return (name ?? '').replace(/-[0-9a-f]{8}(\.[a-z]+)$/, '$1');
}

const failingCard: CardRenderer = async () => {
  throw new Error('image model returned no image data');
};

const deps = (over: Record<string, unknown> = {}) => ({
  writeCopy: writer(CLEAN),
  ...cardStub(),
  ...over,
});

// ── Composition ────────────────────────────────────────────────────────────

test('the caption composes in one order: headline, cue, disclosure', async () => {
  const payload = await render(article(), SITE, 'facebook', 'first_comment', deps());
  const [headline, cue, disclosure, ...rest] = payload.caption.split('\n\n');

  assert.equal(headline, CLEAN);
  assert.equal(cue, FIRST_COMMENT_CUE);
  assert.equal(disclosure, AFFILIATE_DISCLOSURE);
  assert.deepEqual(rest, [], 'a first-comment caption carries no link of its own');
  assert.equal(payload.placement, 'first_comment');
  assert.equal(payload.commentText, payload.url);
});

test('the fixtures are the registered house text, not a second wording', () => {
  // Registered rather than typed here, so the repetition metrics skip them and
  // one place decides what the site says. Mirrors HOUSE_BLOCKS for the body.
  assert.equal(AFFILIATE_DISCLOSURE, houseBlock('social-disclosure').text);
  assert.equal(FIRST_COMMENT_CUE, houseBlock('link-placement-cue').text);
});

test('the cue appears only when the link really is in the first comment', async () => {
  const commented = await render(article(), SITE, 'facebook', 'first_comment', deps());
  assert.ok(commented.caption.includes(FIRST_COMMENT_CUE));
  assert.ok(!commented.caption.includes('https://'), 'no link in a first-comment caption');

  const inBody = await render(article(), SITE, 'facebook', 'in_body', deps());
  assert.ok(!inBody.caption.includes(FIRST_COMMENT_CUE), 'nothing is in a first comment here');
  assert.ok(inBody.caption.endsWith(inBody.url), 'the link is the last thing in the caption');
});

test('the destination is tagged with the placement that was actually used', async () => {
  const commented = await render(article(), SITE, 'facebook', 'first_comment', deps());
  assert.equal(new URL(commented.url).searchParams.get('utm_content'), 'first_comment');
  assert.equal(new URL(commented.url).searchParams.get('utm_source'), 'facebook');

  const inBody = await render(article(), SITE, 'facebook', 'in_body', deps());
  assert.equal(new URL(inBody.url).searchParams.get('utm_content'), 'in_body');
});

// ── The affiliate disclosure ───────────────────────────────────────────────

test('the disclosure rides on the monetised intents and on nothing else', async () => {
  for (const intent of ['Commercial Investigation', 'Transactional']) {
    const payload = await render(
      article({ keyword_plan: { intent } }),
      SITE,
      'facebook',
      'first_comment',
      deps(),
    );
    assert.ok(payload.caption.includes(AFFILIATE_DISCLOSURE), `${intent} earns, so it discloses`);
  }

  for (const plan of [{ intent: 'Informational' }, { intent: 'Navigational' }, null]) {
    const payload = await render(
      article({ keyword_plan: plan }),
      SITE,
      'facebook',
      'first_comment',
      deps(),
    );
    assert.ok(
      !payload.caption.includes(AFFILIATE_DISCLOSURE),
      `${plan?.intent ?? 'no keyword plan'} makes no endorsement to disclose`,
    );
  }

  // An article written before the keyword stage existed carries no plan at all.
  assert.equal(needsDisclosure(article({ keyword_plan: undefined })), false);
});

// ── The slop ladder ────────────────────────────────────────────────────────

test('copy the scan trips on is regenerated once, with the hits handed back', async () => {
  const writeCopy = writer(SLOPPY, CLEANER);
  const payload = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy }));

  assert.ok(payload.caption.startsWith(CLEANER), 'the second attempt is what ships');
  assert.equal(writeCopy.calls.length, 2, 'exactly one regeneration');
  assert.equal(writeCopy.calls[0], undefined, 'the first attempt has nothing to complain about');
  assert.match(String(writeCopy.calls[1]), /delve/, 'the regeneration is told what tripped');
});

test('a second trip falls back to the dek, deterministically', async () => {
  const writeCopy = writer(SLOPPY);
  const payload = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy }));

  assert.equal(writeCopy.calls.length, 2, 'the model gets one regeneration, never two');
  assert.ok(
    payload.caption.startsWith('The noise floor drops 12 dB on the 7:12, and the $399 Bose'),
    `fell back to something else: ${payload.caption}`,
  );
  assert.ok(!payload.caption.includes('delve'), 'nothing the scan rejected reaches the post');

  const again = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy: writer(SLOPPY) }));
  assert.equal(again.caption, payload.caption, 'the fallback is derived, not written');
});

test('copy that claims someone here used the product never ships', async () => {
  // The scan has no opinion on this line - it is specific, varied and clean -
  // so nothing but the authorship check stands between it and a public Page.
  assert.equal(detectSlop(HANDS_ON).score, 100);
  assert.ok(headlineTrip(HANDS_ON), 'the renderer rejects it anyway');

  const payload = await render(
    article(),
    SITE,
    'facebook',
    'first_comment',
    deps({ writeCopy: writer(HANDS_ON) }),
  );
  assert.ok(!payload.caption.includes('We tested'), payload.caption);
  assert.ok(payload.caption.startsWith('The noise floor drops 12 dB'), 'the dek carried it');
});

test('a copy call that fails outright still produces a post', async () => {
  const writeCopy: CopyWriter = async () => {
    throw new Error('Gemini not configured');
  };
  const payload = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy }));
  assert.ok(payload.caption.startsWith('The noise floor drops 12 dB'));
  assert.ok(payload.caption.includes(FIRST_COMMENT_CUE));
});

test('a link the model wrote itself never survives into the caption', async () => {
  // Where the link goes is decided above the copy call. A first-comment post
  // whose caption smuggles a URL in is the exact thing the placement exists to
  // avoid, and nothing downstream would notice.
  const smuggled = `${CLEAN} Read it here: https://sleekdrops.com/blog/quiet-commutes`;
  const payload = await render(
    article(),
    SITE,
    'facebook',
    'first_comment',
    deps({ writeCopy: writer(smuggled) }),
  );

  assert.ok(!payload.caption.includes('https://'), payload.caption);
  assert.ok(payload.caption.startsWith(CLEAN));
  assert.ok(!payload.caption.includes('Read it here:'), 'the dangling lead-in goes with it');
});

// ── Image provenance ───────────────────────────────────────────────────────

test('a hero we generated is posted as it is', async () => {
  const card = cardStub();
  const payload = await render(article(), SITE, 'facebook', 'first_comment', {
    writeCopy: writer(CLEAN),
    ...card,
  });

  assert.equal(payload.imageUrl, HERO);
  assert.equal(payload.imageSource, 'generated');
  assert.equal(payload.placement, 'first_comment', 'an image we may upload keeps the placement');
  assert.deepEqual(card.keys, [], 'no card is rendered when the hero is already ours');
});

test('a hero we did not make is replaced by a card, never uploaded', async () => {
  for (const source of ['found', 'operator'] as const) {
    const card = cardStub();
    const payload = await render(article({ hero_image_source: source }), SITE, 'facebook', 'first_comment', {
      writeCopy: writer(CLEAN),
      ...card,
    });

    assert.notEqual(payload.imageUrl, HERO, `a ${source} hero is not ours to sublicense`);
    assert.equal(withoutSuffix(payload.imageUrl), `${BUCKET}/social/sleekdrops/quiet-commutes-facebook.png`);
    assert.deepEqual(card.keys.map(withoutSuffix), ['social/sleekdrops/quiet-commutes-facebook.png']);
    assert.equal(payload.imageSource, source, 'the provenance still travels, for the panel');
    assert.equal(payload.placement, 'first_comment');
    assert.equal(
      payload.expected.ogImage,
      HERO,
      'the readiness gate still waits for the page, which serves the hero',
    );
  }
});

test('no safe image means no image, and the link moves into the body', async () => {
  const payload = await render(article({ hero_image_source: 'found' }), SITE, 'facebook', 'first_comment', {
    writeCopy: writer(CLEAN),
    renderCard: failingCard,
    uploadCard: async () => 'never reached',
    imageModelFor: async () => NANO_BANANA,
    captionStyleFor: plainStyle,
  });

  assert.equal(payload.imageUrl, null);
  assert.equal(payload.imageSource, 'found');
  assert.equal(payload.placement, 'in_body', 'the link preview has to carry the post instead');
  assert.ok(!payload.caption.includes(FIRST_COMMENT_CUE), 'no cue to a comment that is not coming');
  assert.ok(payload.caption.endsWith(payload.url));
  assert.equal(new URL(payload.url).searchParams.get('utm_content'), 'in_body');
});

test('an article with no hero at all still gets a card', async () => {
  const card = cardStub();
  const payload = await render(
    article({ frontmatter: { title: 'No hero here', dek: DEK }, hero_image_source: null }),
    SITE,
    'facebook',
    'first_comment',
    { writeCopy: writer(CLEAN), ...card },
  );

  assert.equal(payload.imageSource, null, 'there is no hero to report a provenance for');
  assert.equal(withoutSuffix(payload.imageUrl), `${BUCKET}/social/sleekdrops/quiet-commutes-facebook.png`);
  assert.equal(payload.expected.ogImage, null, 'nothing to wait for on the live page');
});

test("a card is generated with the article's platform image model", async () => {
  const asked: Array<{ platformId?: string; model?: ImageModel }> = [];
  const card = cardStub();
  const { log, lines } = recordingLogger();
  await render(article({ platform_id: 'peakodds', hero_image_source: 'found' }), SITE, 'facebook', 'first_comment', {
    writeCopy: writer(CLEAN),
    ...card,
    log,
    imageModelFor: async (platformId) => {
      asked.push({ platformId });
      return 'imagen-4.0-generate-001';
    },
    renderCard: async (prompt, model) => {
      asked.push({ model });
      return card.renderCard(prompt, model);
    },
  });

  assert.deepEqual(asked, [{ platformId: 'peakodds' }, { model: 'imagen-4.0-generate-001' }]);
  assert.deepEqual(card.keys.map(withoutSuffix), ['social/peakodds/quiet-commutes-facebook.png']);
  const rendered = lines.find((line) => line.message === 'social card rendered');
  assert.deepEqual(rendered?.fields, { slug: 'quiet-commutes', channel: 'facebook', image_model: 'imagen-4.0-generate-001' });
});

test('a card whose chosen model fails is made by Nano Banana, and the log says so', async () => {
  const card = cardStub();
  const models: ImageModel[] = [];
  const { log, lines } = recordingLogger();
  const payload = await render(article({ hero_image_source: 'found' }), SITE, 'facebook', 'first_comment', {
    writeCopy: writer(CLEAN),
    ...card,
    log,
    imageModelFor: async () => 'gemini-3-pro-image-preview',
    renderCard: async (prompt, model) => {
      models.push(model);
      if (model !== NANO_BANANA) throw new Error('quota exceeded');
      return card.renderCard(prompt, model);
    },
  });

  assert.deepEqual(models, ['gemini-3-pro-image-preview', NANO_BANANA]);
  assert.deepEqual(card.keys.map(withoutSuffix), ['social/sleekdrops/quiet-commutes-facebook.png']);
  assert.equal(payload.placement, 'first_comment', 'the fallback card keeps the placement');
  const rendered = lines.find((line) => line.message === 'social card rendered');
  assert.deepEqual(rendered?.fields, {
    slug: 'quiet-commutes',
    channel: 'facebook',
    image_model: NANO_BANANA,
    fallback_from: 'gemini-3-pro-image-preview',
    fallback_error: 'quota exceeded',
  });
});

test('a card fails over to a body link only when both its model and Nano Banana fail', async () => {
  const models: ImageModel[] = [];
  const { log, lines } = recordingLogger();
  const payload = await render(article({ hero_image_source: 'found' }), SITE, 'facebook', 'first_comment', {
    writeCopy: writer(CLEAN),
    uploadCard: async () => 'never reached',
    log,
    imageModelFor: async () => 'imagen-4.0-generate-001',
    captionStyleFor: plainStyle,
    renderCard: async (prompt, model) => {
      models.push(model);
      return failingCard(prompt, model);
    },
  });

  assert.deepEqual(models, ['imagen-4.0-generate-001', NANO_BANANA]);
  assert.equal(payload.imageUrl, null);
  assert.equal(payload.placement, 'in_body');
  const failed = lines.find((line) => line.message === 'social card failed; falling back to a body link');
  assert.equal(failed?.fields.image_model, 'imagen-4.0-generate-001');
  assert.equal(
    failed?.fields.error,
    'imagen-4.0-generate-001 failed (image model returned no image data), then gemini-2.5-flash-image failed (image model returned no image data)',
  );
});

// ── Per channel ────────────────────────────────────────────────────────────

test('copy is written per channel, so a 300-character network needs no rework', async () => {
  const long = `${CLEAN} ${CLEANER} ${CLEAN} ${CLEANER}`;

  const bluesky = await render(article(), SITE, 'bluesky', 'first_comment', deps({ writeCopy: writer(long) }));
  assert.ok(bluesky.caption.length <= channelSpec('bluesky').captionLimit, bluesky.caption);
  assert.ok(bluesky.caption.includes(AFFILIATE_DISCLOSURE), 'the fixtures are never what gets cut');
  assert.ok(bluesky.caption.includes(FIRST_COMMENT_CUE));
  assert.ok(bluesky.caption.startsWith(CLEAN.slice(0, 40)));

  const facebook = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy: writer(long) }));
  assert.ok(
    facebook.caption.length > bluesky.caption.length,
    'the same copy is not truncated where it does not have to be',
  );
  assert.equal(
    new URL(facebook.url).searchParams.get('utm_source'),
    'facebook',
    'each channel gets its own tagged destination',
  );
});

test('an unregistered channel is treated as strict and comment-less', async () => {
  const spec = channelSpec('pinterest');
  assert.equal(spec.captionLimit, 300);
  assert.equal(spec.supportsFirstComment, false);

  const payload = await render(article(), SITE, 'pinterest', 'first_comment', deps());
  assert.equal(payload.placement, 'in_body', 'a cue to a comment the network has not got is a dead end');
  assert.ok(payload.caption.endsWith(payload.url));
});

// ── The pure pieces ────────────────────────────────────────────────────────

test('a headline is cut at a word boundary, never mid-word', () => {
  assert.equal(clamp('short enough', 40), 'short enough');
  const cut = clamp('The $549 Sony XM6 leads on the 7:12 train', 20);
  assert.ok(cut.length <= 20, cut);
  assert.ok(cut.endsWith('…'));
  assert.ok(!cut.includes('  '));
  assert.equal(clamp('anything', 0), '');
});

test('the fallback is the dek down to one sentence, then the title', () => {
  assert.equal(
    fallbackHeadline({ title: 'unused', dek: 'One sentence. And a second one.' }, HEADLINE_MAX_CHARS),
    'One sentence.',
  );
  assert.equal(
    fallbackHeadline({ title: 'The headphones for a quiet commute', dek: '' }, HEADLINE_MAX_CHARS),
    'The headphones for a quiet commute',
  );
});

test('a decimal inside a sentence is not read as the end of it', () => {
  // The rung nothing downstream checks, so a price cut at its decimal point
  // would be posted understating what the thing costs - the misreading the
  // price-currency house block exists to keep the site out of.
  assert.equal(
    fallbackHeadline(
      { title: 'unused', dek: 'The XM6 is $1,299.99 at 2.4 GHz today. Buy it now.' },
      HEADLINE_MAX_CHARS,
    ),
    'The XM6 is $1,299.99 at 2.4 GHz today.',
  );
  assert.equal(
    fallbackHeadline({ title: 'unused', dek: 'A dek with no terminator at all' }, HEADLINE_MAX_CHARS),
    'A dek with no terminator at all',
  );
});

test('a terminator with no sentence on both sides of it is not one', () => {
  // The same rung, and the same cost: a headline cut at "costs approx." is a
  // fragment that drops the price it was about to give.
  assert.equal(
    fallbackHeadline(
      { title: 'unused', dek: 'The Sony XM6 costs approx. $400 on the high street. Buy it now.' },
      HEADLINE_MAX_CHARS,
    ),
    'The Sony XM6 costs approx. $400 on the high street.',
  );
  assert.equal(
    fallbackHeadline(
      { title: 'unused', dek: 'The U.S. price is $549 until Friday. Buy it now.' },
      HEADLINE_MAX_CHARS,
    ),
    'The U.S. price is $549 until Friday.',
  );
  assert.equal(
    fallbackHeadline(
      { title: 'unused', dek: 'Wow. The $399 Bose is the one to buy. And it ships today.' },
      HEADLINE_MAX_CHARS,
    ),
    'Wow. The $399 Bose is the one to buy.',
    'a fragment too short to stand alone carries on into the sentence it opens',
  );
});

test('a title that claims someone here used the product is no fallback either', () => {
  // A title is guarded by prompt instruction only, and this rung posts without
  // a further check, so it is measured like everything else on the way out.
  assert.equal(
    fallbackHeadline(
      { title: 'We tested every pair on the 7:12', dek: `${HANDS_ON} ${CLEAN}` },
      HEADLINE_MAX_CHARS,
    ),
    CLEAN,
    'the next clean dek sentence carried it',
  );
  assert.equal(
    fallbackHeadline({ title: 'Our testers on the 7:12', dek: HANDS_ON }, HEADLINE_MAX_CHARS),
    '',
    'nothing clean to say is better than a claim nobody here can make',
  );
});

test('a caption with no clean headline still carries its fixtures', async () => {
  const payload = await render(
    article({
      title: 'We tested every pair on the 7:12',
      frontmatter: { title: 'We tested every pair on the 7:12', dek: HANDS_ON, heroImage: HERO },
    }),
    SITE,
    'facebook',
    'first_comment',
    deps({ writeCopy: writer(HANDS_ON) }),
  );

  assert.equal(payload.caption, `${FIRST_COMMENT_CUE}\n\n${AFFILIATE_DISCLOSURE}`);
});

// ── Instagram: a JPEG photo and a link-in-bio caption ───────────────────────

/** A real 4x3 PNG: what an image model hands back, which Instagram will not take as it is. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGM4oSEHRww4OQD+6wyplxsryQAAAABJRU5ErkJggg==',
  'base64',
);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

/** Uploads with what was uploaded, so a test can see the bytes and their type. */
function photoStub(card: Buffer = PNG) {
  const uploads: Array<{ objectName: string; contentType: string; data: Buffer }> = [];
  const downloads: string[] = [];
  return {
    uploads,
    downloads,
    deps: {
      writeCopy: writer(CLEAN),
      imageModelFor: async () => NANO_BANANA,
      captionStyleFor: plainStyle,
      renderCard: (async () => ({ data: card, mimeType: 'image/png' })) as CardRenderer,
      uploadCard: (async (objectName, data, contentType) => {
        uploads.push({ objectName, contentType, data });
        return `${BUCKET}/${objectName}`;
      }) as CardUploader,
      downloadImage: async (url: string) => {
        downloads.push(url);
        return PNG;
      },
    },
  };
}

test('an Instagram caption leads with the disclosure and ends on the address as text under the link-in-bio cue', async () => {
  const { deps: photoDeps } = photoStub();
  const payload = await render(article(), SITE, 'instagram', 'first_comment', photoDeps);
  const [disclosure, headline, linkLines, ...rest] = payload.caption.split('\n\n');

  assert.equal(disclosure, AFFILIATE_DISCLOSURE);
  assert.ok(payload.caption.indexOf(AFFILIATE_DISCLOSURE) + AFFILIATE_DISCLOSURE.length <= 125, 'visible before the cut');
  assert.equal(headline, CLEAN);
  assert.equal(linkLines, `${LINK_IN_BIO_CUE}\n${payload.url}`);
  assert.deepEqual(rest, []);
  assert.ok(!payload.caption.includes(FIRST_COMMENT_CUE), 'Instagram has no first comment to point at');
  assert.equal(payload.commentText, null, 'and no comment text to post');
  assert.equal(payload.placement, 'in_body');
  const url = new URL(payload.url);
  assert.equal(url.searchParams.get('utm_source'), 'instagram');
  assert.equal(url.searchParams.get('utm_content'), 'in_body');
  assert.ok(payload.caption.length <= channelSpec('instagram').captionLimit);
});

test('an Instagram caption owes no disclosure on a piece that makes no endorsement', async () => {
  const { deps: photoDeps } = photoStub();
  const payload = await render(article({ keyword_plan: { intent: 'Informational' } }), SITE, 'instagram', 'in_body', photoDeps);
  assert.ok(payload.caption.startsWith(`${CLEAN}\n\n${LINK_IN_BIO_CUE}\n`));
});

test('a generated hero goes to Instagram as a JPEG copy with a name of its own', async () => {
  const photo = photoStub();
  const payload = await render(article(), SITE, 'instagram', 'in_body', photo.deps);

  assert.deepEqual(photo.downloads, [HERO]);
  assert.equal(photo.uploads.length, 1);
  const [upload] = photo.uploads;
  assert.match(upload.objectName, /^social\/sleekdrops\/quiet-commutes-instagram-[0-9a-f]{8}\.jpg$/);
  assert.equal(upload.contentType, 'image/jpeg');
  assert.ok(upload.data.subarray(0, 3).equals(JPEG_MAGIC), 'the bytes are a JPEG, not the PNG hero');
  assert.equal(payload.imageUrl, `${BUCKET}/${upload.objectName}`);
  assert.equal(payload.imageSource, 'generated');
});

test('a hero we did not make becomes a card, uploaded to Instagram only as a JPEG', async () => {
  const photo = photoStub();
  const payload = await render(article({ hero_image_source: 'found' }), SITE, 'instagram', 'in_body', photo.deps);

  assert.deepEqual(photo.downloads, [], 'a found photograph is never fetched to be uploaded');
  assert.equal(photo.uploads.length, 1, 'the card is not uploaded twice');
  assert.equal(photo.uploads[0].contentType, 'image/jpeg');
  assert.equal(payload.imageUrl, `${BUCKET}/${photo.uploads[0].objectName}`);
  assert.equal(payload.imageSource, 'found');
});

test('with no card and no hero of ours, an Instagram post has no image rather than a text-only post', async () => {
  const photo = photoStub();
  const payload = await render(article({ hero_image_source: 'found' }), SITE, 'instagram', 'in_body', {
    ...photo.deps,
    renderCard: failingCard,
  });
  assert.equal(payload.imageUrl, null);
  assert.deepEqual(photo.uploads, []);
});

test('a card that is not an image is not uploaded to Instagram', async () => {
  const photo = photoStub(Buffer.from('not an image'));
  const payload = await render(article({ hero_image_source: 'operator' }), SITE, 'instagram', 'in_body', photo.deps);
  assert.equal(payload.imageUrl, null);
  assert.deepEqual(photo.uploads, []);
});

test('hashtags and mentions past the network limit lose their sigil, not their word', () => {
  const tags = Array.from({ length: 32 }, (_, n) => `#tag${n}`).join(' ');
  const capped = withinTagLimits(`${tags} @a @b @c write@me.com`, { hashtags: 30, mentions: 2 });
  assert.equal((capped.match(/#tag/g) ?? []).length, 30);
  assert.ok(capped.includes(' tag30 tag31 '));
  assert.ok(capped.endsWith('@a @b c write@me.com'), 'an address is not a mention');
});

// ── The site's caption style: voice notes and hashtags ──────────────────────

const TAGGED: CaptionStyle = {
  voice_notes: 'Dry and practical.',
  hashtags: ['sleekdrops', 'headphones', 'commute'],
  hashtag_networks: ['instagram'],
};
const tagged = (style: Partial<CaptionStyle> = {}) => async (): Promise<CaptionStyle> => ({ ...TAGGED, ...style });

test("hashtags go on a line of their own after the caption, on the networks the site chose and no other", async () => {
  const { deps: photoDeps } = photoStub();
  const instagram = await render(article(), SITE, 'instagram', 'in_body', { ...photoDeps, captionStyleFor: tagged() });
  const facebook = await render(article(), SITE, 'facebook', 'first_comment', deps({ captionStyleFor: tagged() }));

  assert.ok(instagram.caption.endsWith(`${LINK_IN_BIO_CUE}\n${instagram.url}\n\n#sleekdrops #headphones #commute`));
  assert.ok(instagram.caption.startsWith(AFFILIATE_DISCLOSURE), 'the disclosure still leads');
  assert.ok(!facebook.caption.includes('#'), 'Facebook was not chosen');

  const both = await render(article(), SITE, 'facebook', 'first_comment', deps({
    captionStyleFor: tagged({ hashtag_networks: ['instagram', 'facebook'] }),
  }));
  assert.ok(both.caption.endsWith(`${AFFILIATE_DISCLOSURE}\n\n#sleekdrops #headphones #commute`));
});

test('hashtags only take the room the fixtures leave, dropping from the end, and the drop is logged', async () => {
  const { log, lines } = recordingLogger();
  const plain = await render(article(), SITE, 'instagram', 'in_body', photoStub().deps);
  // Room for the caption and '\n\n#sleekdrops #headphones', not for ' #commute'.
  const tight = { ...channelSpec('instagram'), captionLimit: plain.caption.length + '\n\n#sleekdrops #headphones'.length };
  const payload = await render(article(), SITE, tight, 'in_body', {
    ...photoStub().deps,
    captionStyleFor: tagged(),
    log,
  });

  assert.equal(payload.caption, `${plain.caption}\n\n#sleekdrops #headphones`);
  assert.ok(payload.caption.length <= tight.captionLimit);
  const drop = lines.find((line) => line.message === 'hashtags dropped for want of room');
  assert.equal(drop?.fields.dropped, 1);
  assert.equal(drop?.fields.kept, 2);
});

test("hashtags stay inside the channel's hashtag limit", async () => {
  const limited = { ...channelSpec('instagram'), tagLimits: { hashtags: 2, mentions: 20 } };
  const payload = await render(article(), SITE, limited, 'in_body', { ...photoStub().deps, captionStyleFor: tagged() });
  assert.ok(payload.caption.endsWith('\n\n#sleekdrops #headphones'));
});

test("with no room left at all, the caption keeps every fixture and carries no hashtags", async () => {
  const plain = await render(article(), SITE, 'instagram', 'in_body', photoStub().deps);
  // One character spare: less than the line break a hashtag line needs.
  const full = { ...channelSpec('instagram'), captionLimit: plain.caption.length + 1 };
  const payload = await render(article(), SITE, full, 'in_body', { ...photoStub().deps, captionStyleFor: tagged() });
  assert.equal(payload.caption, plain.caption);
});

test("the site's voice notes reach the copy writer, and its reply is still measured", async () => {
  const requests: Array<{ voiceNotes: string }> = [];
  const writeCopy: CopyWriter = async (request) => {
    requests.push(request);
    return requests.length === 1 ? HANDS_ON : CLEAN;
  };
  const payload = await render(article(), SITE, 'facebook', 'first_comment', deps({ writeCopy, captionStyleFor: tagged() }));
  assert.deepEqual(requests.map((request) => request.voiceNotes), ['Dry and practical.', 'Dry and practical.']);
  assert.ok(payload.caption.startsWith(CLEAN), 'a reply that claims use is regenerated whatever the notes said');
});
