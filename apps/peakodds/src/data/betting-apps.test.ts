import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BETTING_COUNTRIES, bettingCountry, type BettingCountrySlug, type BettingMarket } from './betting-apps.ts';
import { addCalendarDays } from '../lib/format.ts';

const COUNTRY_SLUGS: readonly BettingCountrySlug[] = [
  'australia',
  'united-kingdom',
  'ireland',
  'united-states',
  'canada',
  'new-zealand',
  'south-africa',
  'nigeria',
  'kenya',
  'ghana',
  'germany',
  'france',
  'spain',
  'netherlands',
  'sweden',
  'denmark',
  'brazil',
  'mexico',
  'colombia',
  'portugal',
];

/** The regulator's own site each country's register must be on, checked by hand against the regulator. */
const REGULATOR_HOSTS: Readonly<Record<BettingCountrySlug, string>> = {
  australia: 'nt.gov.au',
  'united-kingdom': 'gamblingcommission.gov.uk',
  ireland: 'grai.ie',
  'united-states': 'njoag.gov',
  canada: 'igamingontario.ca',
  'new-zealand': 'dia.govt.nz',
  'south-africa': 'wcgrb.co.za',
  nigeria: 'lslga.org',
  kenya: 'gra.go.ke',
  ghana: 'gamingcommission.gov.gh',
  germany: 'gluecksspiel-behoerde.de',
  france: 'anj.fr',
  spain: 'ordenacionjuego.es',
  netherlands: 'kansspelautoriteit.nl',
  sweden: 'spelinspektionen.se',
  denmark: 'spillemyndigheden.dk',
  brazil: 'gov.br',
  mexico: 'segob.gob.mx',
  colombia: 'coljuegos.gov.co',
  portugal: 'srij.turismodeportugal.pt',
};

/** A web address or bare domain: 'https://…', 'www.…', 'bet365.com', 'betano.bet.br'. */
const ADDRESS = /https?:|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b/i;

test('the 20 countries are listed in order, with Australia alone in the AU edition', () => {
  assert.deepEqual(
    BETTING_COUNTRIES.map((country) => country.slug),
    COUNTRY_SLUGS,
  );
  assert.deepEqual(
    BETTING_COUNTRIES.filter((country) => country.edition === 'au').map((country) => country.slug),
    ['australia'],
  );
});

test('every country names its regulator, legal age, local limits and a real last-checked day', () => {
  for (const country of BETTING_COUNTRIES) {
    for (const field of ['name', 'code', 'regulator', 'regulatorShortName'] as const) {
      assert.notEqual(country[field].trim(), '', `${country.slug} has no ${field}`);
    }
    assert.match(country.code, /^[A-Z]{2}$/, `${country.slug} code`);
    assert.ok(Number.isInteger(country.legalAge) && country.legalAge >= 18 && country.legalAge <= 21, `${country.slug} age`);
    assert.ok(country.localNotes.length > 0, `${country.slug} has no local notes`);
    for (const note of country.localNotes) assert.notEqual(note.trim(), '', `${country.slug} has a blank note`);
    assert.match(country.lastChecked, /^\d{4}-\d{2}-\d{2}$/, `${country.slug} lastChecked`);
    assert.equal(
      addCalendarDays(country.lastChecked, 0),
      country.lastChecked,
      `${country.slug} lastChecked is not a calendar day`,
    );
  }
});

test('every register link is on the regulator\'s own site', () => {
  for (const country of BETTING_COUNTRIES) {
    const register = new URL(country.registerUrl);
    const host = REGULATOR_HOSTS[country.slug];
    assert.equal(register.protocol, 'https:', `${country.slug} register is not https`);
    assert.ok(
      register.hostname === host || register.hostname.endsWith(`.${host}`),
      `${country.slug} register ${register.hostname} is not on ${host}`,
    );
  }
});

/** How many apps each market may list. */
const APP_COUNTS: Readonly<Record<BettingMarket, { min: number; max: number }>> = {
  licensed: { min: 5, max: 10 },
  monopoly: { min: 1, max: 1 },
  suspended: { min: 0, max: 0 },
  relicensing: { min: 0, max: 0 },
};

test('a licensed market ranks 5 to 10 apps, a monopoly its one operator, and a closed market none', () => {
  assert.deepEqual(
    BETTING_COUNTRIES.filter((country) => country.market !== 'licensed').map(({ slug, market }) => ({ slug, market })),
    [
      { slug: 'new-zealand', market: 'monopoly' },
      { slug: 'kenya', market: 'relicensing' },
      { slug: 'brazil', market: 'suspended' },
    ],
  );
  for (const country of BETTING_COUNTRIES) {
    const { min, max } = APP_COUNTS[country.market];
    assert.ok(
      country.apps.length >= min && country.apps.length <= max,
      `${country.slug} (${country.market}) lists ${country.apps.length} apps`,
    );
  }
});

test('every country ranks its apps from 1 in order, each named once with a licence reference', () => {
  for (const country of BETTING_COUNTRIES) {
    assert.deepEqual(
      country.apps.map((app) => app.rank),
      country.apps.map((_, index) => index + 1),
      `${country.slug} ranks are not 1 to ${country.apps.length} in order`,
    );
    const names = country.apps.map((app) => app.name.toLowerCase());
    assert.equal(new Set(names).size, names.length, `${country.slug} lists an app twice`);
    for (const app of country.apps) {
      assert.notEqual(app.name.trim(), '', `${country.slug} #${app.rank} has no name`);
      assert.notEqual(app.licenceRef.trim(), '', `${country.slug} ${app.name} has no licence reference`);
    }
  }
});

test('an app entry is only a rank, a name and a licence reference, with no web address anywhere', () => {
  for (const country of BETTING_COUNTRIES) {
    for (const app of country.apps) {
      assert.deepEqual(Object.keys(app).sort(), ['licenceRef', 'name', 'rank'], `${country.slug} ${app.name} has extra fields`);
      assert.doesNotMatch(app.name, ADDRESS, `${country.slug} app name ${app.name} holds an address`);
      assert.doesNotMatch(app.licenceRef, ADDRESS, `${country.slug} ${app.name} licence holds an address`);
    }
  }
});

test('the address check catches a link or a bare betting domain in an app entry', () => {
  for (const address of ['https://example.org', 'www.example.org', 'bet365.com', 'betano.bet.br', 'Sky Bet (skybet.com)']) {
    assert.match(address, ADDRESS, address);
  }
  for (const reference of ['Hillside (UK Sports) ENC, account 55148', 'Codere Online S.A.U.', 'Portaria SPA/MF nº 1.234']) {
    assert.doesNotMatch(reference, ADDRESS, reference);
  }
});

test('a country is found by its slug, and an unknown slug is refused rather than defaulted', () => {
  assert.equal(bettingCountry('united-kingdom').name, 'United Kingdom');
  assert.throws(() => bettingCountry('italy'), /Unknown betting country 'italy'/);
});
