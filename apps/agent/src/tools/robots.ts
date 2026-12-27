// Whether a site's robots.txt lets the agent read a page (RFC 9309). The group
// that names the agent's product token decides, else the group for every robot;
// within it the longest matching rule wins, and an allow wins a tie. A robots
// file that is missing (any 4xx) allows everything; one the site could not
// serve (a 5xx, a 429, a failed request) allows nothing until it can, and says
// so, so a reader can tell a site that is down from one that refuses it.
import { BOT_NAME, BOT_USER_AGENT } from '../lib/botUserAgent.js';
import { errorLogFields } from '../lib/errorText.js';
import { createLogger } from '../lib/log.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { fetchPublic, NotPublicAddressError, type PublicAddressDeps } from './publicAddress.js';

const ROBOTS_TIMEOUT_MS = 10 * SECOND_MS;
/** How much of a robots file is read; RFC 9309 asks crawlers to parse at least 500 KiB. */
const MAX_ROBOTS_BYTES = 512_000;

const log = createLogger('robots');

/** What a site's robots.txt says, as far as reading its pages goes. */
export type RobotsFile = { kind: 'rules'; text: string } | { kind: 'allow_all' } | { kind: 'unreachable'; why: string };

interface Rule {
  allow: boolean;
  pattern: string;
}

interface Group {
  agents: string[];
  rules: Rule[];
}

/** Whether `robots` lets the robot named `productToken` read `path` (a URL's path and query). */
export function robotsAllows(robots: RobotsFile, path: string, productToken: string = BOT_NAME): boolean {
  if (robots.kind !== 'rules') return robots.kind === 'allow_all';
  const groups = parseGroups(robots.text);
  const token = productToken.toLowerCase();
  const named = groups.filter((group) => group.agents.some((agent) => agent === token));
  const applying = named.length > 0 ? named : groups.filter((group) => group.agents.includes('*'));
  let best: Rule | null = null;
  for (const rule of applying.flatMap((group) => group.rules)) {
    if (!matches(rule.pattern, path)) continue;
    const longer = best === null || rule.pattern.length > best.pattern.length;
    const tieAllows = best !== null && rule.pattern.length === best.pattern.length && rule.allow;
    if (longer || tieAllows) best = rule;
  }
  return best?.allow ?? true;
}

function parseGroups(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (current === null || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((key === 'allow' || key === 'disallow') && current !== null && value !== '') {
      current.rules.push({ allow: key === 'allow', pattern: value });
    }
  }
  return groups;
}

/** Whether a robots path pattern (with * for any run and a closing $ for the end) matches from the start of `path`. */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path);
}

const TOO_MANY_REQUESTS = 429;

/**
 * The robots.txt of the site `url` is on, read through the public-address
 * guard. Rejects only with NotPublicAddressError, when the site is not on the
 * public internet.
 */
export async function readRobotsFile(url: URL, deps: PublicAddressDeps = {}): Promise<RobotsFile> {
  const robotsUrl = new URL('/robots.txt', url.origin);
  try {
    const { response } = await fetchPublic(
      robotsUrl,
      { signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS), headers: { 'User-Agent': BOT_USER_AGENT, Accept: 'text/plain' } },
      deps,
    );
    if (response.status >= 400 && response.status < 500 && response.status !== TOO_MANY_REQUESTS) {
      await response.body?.cancel();
      return { kind: 'allow_all' };
    }
    if (!response.ok) {
      await response.body?.cancel();
      log.warn('robots.txt not served', { host: robotsUrl.hostname, status_code: response.status });
      return { kind: 'unreachable', why: `HTTP ${response.status}` };
    }
    const body = await response.arrayBuffer();
    return { kind: 'rules', text: Buffer.from(body.slice(0, MAX_ROBOTS_BYTES)).toString('utf8') };
  } catch (err) {
    if (err instanceof NotPublicAddressError) throw err;
    log.warn('robots.txt could not be read', { host: robotsUrl.hostname, ...errorLogFields(err) });
    return { kind: 'unreachable', why: err instanceof Error ? err.name : 'error' };
  }
}
