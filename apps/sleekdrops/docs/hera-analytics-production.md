# Hera Analytics in production

This page covers how the two live sites, sleekdrops.com and PunterGang, report to Hera Analytics, and what has to be true before they do.
The event vocabulary itself is in [`analytics-events.md`](./analytics-events.md).

## The production switch

Hera Analytics is off on both live sites until the GitHub **production** environment variable `DEVTEAM_ANALYTICS_PRODUCTION_ENABLED` is exactly `true`.
Any other value, including `TRUE`, `1`, `yes`, a value with spaces or no value at all, keeps it off.
The switch is read by both production deploys: [`deploy-production.yml`](../../../.github/workflows/deploy-production.yml) for SleekDrops and [`deploy-peakodds.yml`](../../../.github/workflows/deploy-peakodds.yml) for PunterGang.
It applies the same way to a deploy started by a push to `main` and to a rebuild started by a content update.

With the switch off, each deploy writes one notice, "Hera Analytics is off in production", builds the site with no Hera client and succeeds.
GA4 is unaffected either way.

With the switch on, each deploy:

1. names the release through `.github/actions/release-values`, so every event carries the version and commit it came from;
2. fails before the build through `.github/actions/require-analytics` if the ingest key or the host is empty;
3. builds the site with the key, the host and the switch, so the browser client reports to Hera's Production environment.

The SleekDrops build checks the switch a second time in [`src/lib/analytics-env.ts`](../src/lib/analytics-env.ts): a build marked `PUBLIC_SITE_ENV=production` drops the key unless `PUBLIC_DEVTEAM_ANALYTICS_PRODUCTION_ENABLED` is exactly `true` and both a key and a host are set.

## The values it needs

All three are set in the GitHub **production** environment, never at repository level:

| Name | Kind | What it is |
|---|---|---|
| `DEVTEAM_ANALYTICS_PRODUCTION_ENABLED` | variable | The switch. Exactly `true` turns Hera on in both live sites. |
| `DEVTEAM_ANALYTICS_INGEST_KEY` | secret | The ingest key of Hera's **Production** environment. |
| `DEVTEAM_ANALYTICS_HOST` | variable | The Hera ingest host. |

The PunterGang deploy no longer reads `PEAKODDS_DEVTEAM_ANALYTICS_INGEST_KEY` or any repository-level analytics value; that variable can be deleted once the production values are in place.
A Development or Test key must never be put in the production environment: the events would land in the wrong Hera environment and nothing would fail.

## Where each environment reports

| What | Workflow | Hera environment |
|---|---|---|
| SleekDrops develop preview | `deploy-develop.yml` | Development |
| PunterGang develop preview | `deploy-peakodds-develop.yml` | Development |
| Admin panel | served by the agent, no deploy of its own | Test, through the agent |
| sleekdrops.com | `deploy-production.yml` | Production, only with the switch on |
| PunterGang live site | `deploy-peakodds.yml` | Production, only with the switch on |

Every event carries `app_source` (`sleekdrops`, `puntergang` or `admin`), so the sites can be told apart in one environment; see [`analytics-events.md`](./analytics-events.md#app_source-state-property).

In-app feedback, A/B testing and the `/go` Pages Function telemetry stay off in production whatever the switch says.
They run on the develop preview only, so turning Hera on changes neither what live readers see nor what GA4 receives.

## The privacy hold

Turning the switch on starts nothing by itself.
On both sites Hera starts only after the visitor's explicit choice:

- **SleekDrops** starts Hera only after the visitor saves analytics on under **Privacy preferences** in the footer, under the current consent version (`HERA_CONSENT_VERSION` in [`src/lib/consent.ts`](../src/lib/consent.ts)).
  A choice saved before Hera was named never starts it, and there is no new banner.
  GA4 keeps its existing default.
- **PunterGang** starts Hera only after the visitor accepts the banner or saves analytics on, under the current consent version (`CONSENT_VERSION` in `apps/peakodds/src/lib/consent.ts`).
  A choice saved before this version counts as no choice, so the banner asks again.
- On both sites a Global Privacy Control or Do Not Track signal keeps Hera off, over a saved choice and over a new one.
- Switching analytics off stops Hera and deletes its `devteam_analytics.*` storage before the client's last send.
- Page views send only the page path: no origin, query string or fragment.

The switch stays off until people have:

1. completed the privacy review of the updated SleekDrops privacy policy and the PunterGang cookies page, which name Hera Analytics;
2. checked that the production ingest key belongs to Hera's Production environment;
3. turned the switch on, deployed each site, and checked on each live domain that no Hera request is sent before opting in, that one page view arrives after opting in, labelled with the right `app_source`, and that switching off deletes the `devteam_analytics.*` keys.

To turn Hera off again, set the switch to anything but `true` and redeploy both sites.
