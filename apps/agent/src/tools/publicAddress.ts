// The one place that decides whether an address taken from a web page, a search
// result or a model's reply may be fetched. A page can tell a model to read
// http://169.254.169.254/ or http://searxng:8080/, and whatever such a read
// returns lands in the model's context and from there in a dossier or an
// article. So nothing is fetched from a name that is only meaningful inside a
// network, from an address outside the public internet, from a public name
// that resolves to one, or from wherever a redirect points without the same
// check. The connection then goes to the address that was checked: a second
// lookup could answer differently.
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { withDeadline } from '../lib/deadline.js';
import { createLogger } from '../lib/log.js';
import { SECOND_MS } from '../lib/timeUnits.js';
import { formatDuration } from '../llm/callTrace.js';

/** How many redirects one read follows before it gives up. */
export const MAX_REDIRECT_HOPS = 5;
const RESOLVE_TIMEOUT_MS = 10 * SECOND_MS;

/** What a refused read says, after the host it names. */
export const NOT_PUBLIC_ADDRESS_ERROR = 'is not a public web page';

/** Why an address was refused. */
export const ADDRESS_REFUSALS = ['refused name', 'refused address range', 'unresolvable', 'redirect to a refused address'] as const;
export type AddressRefusal = (typeof ADDRESS_REFUSALS)[number];
export const isAddressRefusal = (value: unknown): value is AddressRefusal =>
  (ADDRESS_REFUSALS as readonly unknown[]).includes(value);

export class NotPublicAddressError extends Error {
  override readonly name = 'NotPublicAddressError';

  constructor(
    readonly host: string,
    readonly reason: AddressRefusal,
  ) {
    super(`${host} ${NOT_PUBLIC_ADDRESS_ERROR} (${reason}), so it was not read`);
  }
}

/** One address a host name resolves to. */
export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface PublicAddressDeps {
  /** Every address a host name resolves to. */
  resolve?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
  /** Sends one request, without following a redirect. When absent, a request connected to the address that was checked. */
  fetch?: typeof fetch;
  /** Asked before each redirect is followed, with where it leads and its status; throws to stop the read there. */
  beforeRedirect?: (to: URL, status: number) => Promise<void>;
}

const log = createLogger('publicAddress');

/** Names that only mean something inside a network. */
const INTERNAL_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa|lan)$/;

const IPV4_RANGES: ReadonlyArray<[network: string, prefix: number]> = [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, where cloud metadata answers
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relays
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 3], // multicast, reserved and broadcast
];

const IPV6_RANGES: ReadonlyArray<[network: string, prefix: number]> = [
  ['100::', 64], // discard
  ['64:ff9b:1::', 48], // local-use NAT64
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local
  ['ff00::', 8], // multicast
];

const NON_PUBLIC = new BlockList();
for (const [network, prefix] of IPV4_RANGES) NON_PUBLIC.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of IPV6_RANGES) NON_PUBLIC.addSubnet(network, prefix, 'ipv6');

/** The eight 16-bit groups of an IPv6 address, from any way of writing it. */
function ipv6Groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  const hex = dotted
    ? `${address.slice(0, dotted.index)}${((Number(dotted[1]) << 8) | Number(dotted[2])).toString(16)}:${((Number(dotted[3]) << 8) | Number(dotted[4])).toString(16)}`
    : address;
  const groupsOf = (part: string): number[] => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
  const [head, tail] = hex.split('::');
  if (tail === undefined) return groupsOf(head);
  const [before, after] = [groupsOf(head), groupsOf(tail)];
  return [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

const ipv4Of = (high: number, low: number): string => [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');

/**
 * The IPv4 address an IPv6 address carries: mapped (::ffff:a.b.c.d), translated
 * (::ffff:0:a.b.c.d), compatible (::a.b.c.d, which takes in :: and ::1), NAT64
 * (64:ff9b::a.b.c.d) and 6to4 (2002:aabb:ccdd::).
 */
function embeddedIpv4(address: string): string | null {
  const groups = ipv6Groups(address);
  const zeros = (from: number, to: number) => groups.slice(from, to).every((group) => group === 0);
  if (zeros(0, 5) && (groups[5] === 0 || groups[5] === 0xffff)) return ipv4Of(groups[6], groups[7]);
  if (zeros(0, 4) && groups[4] === 0xffff && groups[5] === 0) return ipv4Of(groups[6], groups[7]);
  if (groups[0] === 0x64 && groups[1] === 0xff9b && zeros(2, 6)) return ipv4Of(groups[6], groups[7]);
  if (groups[0] === 0x2002) return ipv4Of(groups[1], groups[2]);
  return null;
}

/** Whether an IP address is outside the public internet. */
function isNonPublicIp(address: string): boolean {
  const ip = address.replace(/%.*$/, '');
  if (isIP(ip) === 4) return NON_PUBLIC.check(ip, 'ipv4');
  const carried = embeddedIpv4(ip);
  return carried === null ? NON_PUBLIC.check(ip, 'ipv6') : NON_PUBLIC.check(carried, 'ipv4');
}

/** The host as an IP address when it is one, without the brackets a URL puts around IPv6. */
const ipLiteral = (hostname: string): string | null => {
  const host = hostname.replace(/^\[(.*)\]$/, '$1');
  return isIP(host) ? host : null;
};

/** Why a URL's host may never be fetched, from the host alone, or null when only resolving it can tell. */
function refusalOfHost(hostname: string): AddressRefusal | null {
  const literal = ipLiteral(hostname);
  if (literal) return isNonPublicIp(literal) ? 'refused address range' : null;
  const name = hostname.toLowerCase().replace(/\.$/, '');
  return !name.includes('.') || INTERNAL_NAME.test(name) ? 'refused name' : null;
}

function refuse(host: string, reason: AddressRefusal): NotPublicAddressError {
  log.warn('address refused', { host, reason });
  return new NotPublicAddressError(host, reason);
}

/**
 * Whether a URL's host may be fetched as far as its name or IP literal tells:
 * for a list of addresses to choose from, where resolving each would cost a
 * lookup. Whatever fetches one still goes through fetchPublic.
 */
export function hasPublicHost(url: URL): boolean {
  const refusal = refusalOfHost(url.hostname);
  if (refusal) refuse(url.hostname, refusal);
  return refusal === null;
}

/**
 * Refuses an address a redirect followed elsewhere led to, such as the page web
 * access ended up at, when it is internal by name, IP literal or what it resolves to.
 */
export async function checkRedirectedTo(url: URL, deps: PublicAddressDeps = {}): Promise<void> {
  await addressToConnectTo(url, deps, () => 'redirect to a refused address');
}

async function resolveAll(hostname: string, resolve: NonNullable<PublicAddressDeps['resolve']>): Promise<readonly ResolvedAddress[]> {
  try {
    return await withDeadline(
      RESOLVE_TIMEOUT_MS,
      () => resolve(hostname),
      () => new Error(`resolving ${hostname} took longer than ${formatDuration(RESOLVE_TIMEOUT_MS / SECOND_MS)}`),
    );
  } catch {
    return [];
  }
}

const resolveWithDns = (hostname: string) => lookup(hostname, { all: true, order: 'verbatim' });

/**
 * The address to connect to for a URL, once its host is known to be public:
 * the IP it names, or the first its name resolves to when none of them is
 * outside the public internet. Throws NotPublicAddressError otherwise.
 */
export function checkPublicAddress(url: URL, deps: PublicAddressDeps = {}): Promise<ResolvedAddress> {
  return addressToConnectTo(url, deps, (reason) => reason);
}

async function addressToConnectTo(
  url: URL,
  deps: PublicAddressDeps,
  reported: (reason: AddressRefusal) => AddressRefusal,
): Promise<ResolvedAddress> {
  const host = url.hostname;
  const refusal = refusalOfHost(host);
  if (refusal) throw refuse(host, reported(refusal));
  const literal = ipLiteral(host);
  if (literal) return { address: literal, family: isIP(literal) };

  const addresses = await resolveAll(host, deps.resolve ?? resolveWithDns);
  const [first] = addresses;
  if (!first) throw refuse(host, reported('unresolvable'));
  if (addresses.some(({ address }) => isNonPublicIp(address))) throw refuse(host, reported('refused address range'));
  return first;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** A response and the address it finally came from. */
export interface PublicResponse {
  response: Response;
  url: URL;
}

/**
 * GET a public address, following its redirects one at a time and checking
 * each before it is asked for. A refused hop is never requested, so nothing
 * from it is read.
 */
export async function fetchPublic(url: URL, init: RequestInit, deps: PublicAddressDeps = {}): Promise<PublicResponse> {
  let current = url;
  for (let hop = 0; ; hop += 1) {
    const address = await addressToConnectTo(current, deps, (reason) => (hop === 0 ? reason : 'redirect to a refused address'));
    const response = deps.fetch
      ? await deps.fetch(current.toString(), { ...init, redirect: 'manual' })
      : await requestAt(current, address, init);
    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
    if (location === null) return { response, url: current };

    await response.body?.cancel();
    if (hop >= MAX_REDIRECT_HOPS) throw new Error(`${url.hostname} redirected more than ${MAX_REDIRECT_HOPS} times`);
    const next = URL.canParse(location, current) ? new URL(location, current) : null;
    if (!next || (next.protocol !== 'http:' && next.protocol !== 'https:')) {
      throw refuse(next?.hostname || current.hostname, 'redirect to a refused address');
    }
    await deps.beforeRedirect?.(next, response.status);
    current = next;
  }
}

const BODILESS_STATUSES = new Set([204, 205, 304]);

/** The body as it was meant to be read: fetch decodes a compressed body, and so does this. */
function decoded(res: IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : null;
  return decoder ? pipeline(res, decoder, () => {}) : res;
}

function headersOf(res: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    for (const each of Array.isArray(value) ? value : value === undefined ? [] : [value]) headers.append(name, each);
  }
  return headers;
}

/**
 * One GET of a URL over a connection to an address already checked: the host
 * name still goes in the Host header and the TLS handshake, but no second
 * lookup decides where the connection goes. A redirect is returned, not
 * followed.
 */
export function requestAt(url: URL, { address, family }: ResolvedAddress, init: RequestInit = {}): Promise<Response> {
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
  const signal = init.signal ?? undefined;
  const headers = Object.fromEntries(new Headers(init.headers));
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      { method: 'GET', headers: { 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: pinned, agent: false, signal },
      (res) => {
        // An abort ends the body with the signal's reason, as fetch does, so a timeout still reads as one.
        signal?.addEventListener('abort', () => res.destroy(signal.reason), { once: true });
        const status = res.statusCode ?? 0;
        // Node accepts statuses, reasons and headers a Response refuses, such as HTTP 999: a throw here would be uncaught.
        try {
          const body = BODILESS_STATUSES.has(status) ? null : Readable.toWeb(decoded(res));
          resolve(new Response(body, { status, statusText: res.statusMessage, headers: headersOf(res) }));
        } catch (err) {
          res.destroy();
          reject(new Error(`${url.hostname} answered with a response that cannot be read (HTTP ${status})`, { cause: err }));
        }
      },
    );
    req.on('error', (err) => reject(signal?.aborted ? signal.reason : err));
    req.end();
  });
}
