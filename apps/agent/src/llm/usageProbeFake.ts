// Test support: a stand-in for Anthropic answering the usage probe
// (llm/claudeUsage.ts), each token with the reply a test gives it.
import { USAGE_PROBE } from './claudeUsage.js';

export interface UsageProbeFake {
  fetch: typeof fetch;
  /** Answer every probe sent with `token` with `reply`. */
  answer(token: string, reply: () => Response): void;
  /** How many probes were sent with `token`. */
  probesWith(token: string): number;
}

/** A probe stand-in; a token given no reply is answered 500 with no reading. */
export function usageProbeFake(): UsageProbeFake {
  const replies = new Map<string, () => Response>();
  const sent: string[] = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== USAGE_PROBE.url) throw new TypeError(`fetch failed: no call to ${String(url)} is expected`);
    const authorization = new Headers(init?.headers).get('authorization') ?? '';
    const token = authorization.replace(/^Bearer /, '');
    sent.push(token);
    return (replies.get(token) ?? (() => new Response('{}', { status: 500 })))();
  }) as typeof fetch;
  return {
    fetch: fakeFetch,
    answer: (token, reply) => {
      replies.set(token, reply);
    },
    probesWith: (token) => sent.filter((candidate) => candidate === token).length,
  };
}

const unixSeconds = (at: Date) => String(Math.floor(at.getTime() / 1000));

/** A probe reply reporting both windows: the share each has used and when it resets. */
export function usageReply(
  fiveHour: { used: number; resetsAt: Date },
  sevenDay: { used: number; resetsAt: Date },
): Response {
  const headers: Record<string, string> = {
    '5h-status': fiveHour.used >= 1 ? 'rejected' : 'allowed',
    '5h-utilization': String(fiveHour.used),
    '5h-reset': unixSeconds(fiveHour.resetsAt),
    '7d-status': sevenDay.used >= 1 ? 'rejected' : 'allowed',
    '7d-utilization': String(sevenDay.used),
    '7d-reset': unixSeconds(sevenDay.resetsAt),
  };
  return new Response('{}', {
    status: fiveHour.used >= 1 || sevenDay.used >= 1 ? 429 : 200,
    headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [`anthropic-ratelimit-unified-${key}`, value])),
  });
}
