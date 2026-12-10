// The error an operator reads when a stage runs out of time, and the scrubber
// every persisted message goes through.
//
// Every message is built through that scrubber, because the strings
// that land in agent_sessions.error are the ones an SDK wrote about the child
// process it just ran, and that child's environment is where the Claude
// subscription token lives.
import { formatDuration } from '../llm/callTrace.js';
import { StageTimeoutError, type StageTimeoutDetail } from './types.js';

// The budget itself is resolved in budgets.ts, which has no dependencies
// beyond configuration so the API can ask for one without importing the
// pipeline. Re-exported here because this module is what the timeout path
// reads: the limit and the sentence about hitting it belong together.
export {
  MAX_STAGE_TIMEOUT_SECONDS,
  STAGE_HEARTBEAT_SECONDS,
  stageBudgetSeconds,
} from './budgets.js';

/** A limit as an operator states it: "60 minutes", "90 seconds". */
export function formatBudget(seconds: number): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  return seconds >= 60 && seconds % 60 === 0
    ? plural(seconds / 60, 'minute')
    : plural(Math.round(seconds), 'second');
}

/**
 * Environment variables whose VALUE is a credential. Matched on the name
 * because the set is open-ended - every deployment adds its own - and a name
 * is the only thing that reliably says "this string is a secret".
 */
const SECRET_ENV_NAME = /TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH_JSON|DATABASE_URL|CONNECTION_STRING/;

/**
 * Short values are not redacted: PGPASSWORD=app would otherwise blank every
 * "app" in the sentence, and a three-character password is not what leaks.
 */
const MIN_SECRET_LENGTH = 8;

/**
 * Credential shapes redacted wherever they appear, whether or not this process
 * holds the value. The admin panel can store a Claude subscription token, an
 * OpenAI key or a ChatGPT login that never reaches our own environment - each
 * is handed straight to the engine's child process - so their own shapes have
 * to be rules as well. Order matters: the Anthropic rule runs before the
 * broader OpenAI one, which would otherwise claim an `sk-ant-` token too.
 */
const SECRET_SHAPES: Array<{ pattern: RegExp; as: string }> = [
  { pattern: /sk-ant-[A-Za-z0-9_-]{8,}/g, as: '[redacted Anthropic credential]' },
  { pattern: /\bsk-[A-Za-z0-9_-]{20,}/g, as: '[redacted OpenAI key]' },
  // The tokens in a Codex auth.json: the access and id tokens are JWTs, and
  // the refresh token is named by its field when the file itself leaks.
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){1,2}/g, as: '[redacted JWT]' },
  {
    pattern: /"(refresh_token|access_token|id_token|OPENAI_API_KEY)"(\s*:\s*)"[^"]*"/g,
    as: '"$1"$2"[redacted]"',
  },
  { pattern: /AIza[A-Za-z0-9_-]{20,}/g, as: '[redacted Google API key]' },
  { pattern: /gh[pousr]_[A-Za-z0-9]{20,}/g, as: '[redacted GitHub token]' },
  { pattern: /\btvly-[A-Za-z0-9_-]{8,}/g, as: '[redacted Tavily key]' },
  { pattern: /(Bearer|Authorization:)\s+[A-Za-z0-9._~+/-]{16,}=*/g, as: '$1 [redacted]' },
];

/**
 * Remove credential values from text that is about to be persisted or logged.
 *
 * `env` is the environment to treat as the source of secrets - by default this
 * process's, which is what the Claude Agent SDK's child inherits.
 */
export function scrubSecrets(text: string, env: NodeJS.ProcessEnv = process.env): string {
  let scrubbed = text;
  for (const [name, value] of Object.entries(env)) {
    if (!value || value.length < MIN_SECRET_LENGTH) continue;
    if (!SECRET_ENV_NAME.test(name)) continue;
    // split/join, not a regex: a credential can contain regex metacharacters.
    if (scrubbed.includes(value)) scrubbed = scrubbed.split(value).join(`[redacted ${name}]`);
  }
  for (const { pattern, as } of SECRET_SHAPES) scrubbed = scrubbed.replace(pattern, as);
  return scrubbed;
}

/**
 * What stopped, and why, in the words the run detail shows. Names the agent,
 * the stage, the limit, how long it actually ran and the last LLM call it
 * started - the five things that decide what an operator does next - and goes
 * through the scrubber on the way out.
 */
export function stageTimeoutMessage(
  detail: StageTimeoutDetail,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const limit = formatBudget(detail.budgetSeconds);
  const elapsed = formatDuration(detail.elapsedSeconds);
  const nothingNoted =
    detail.timeoutCause === 'lease'
      ? 'The worker holding it did not report what it was waiting on.'
      : 'No LLM call had started, so the stage stopped somewhere other than a model call.';
  const lastCall = detail.lastCall
    ? `Last LLM call attempted: ${detail.lastCall}.`
    : nothingNoted;
  const what =
    detail.timeoutCause === 'budget'
      ? `Stopped after ${limit} (the limit for the ${detail.agent} agent) at the ${detail.stage} stage, having run for ${elapsed}.`
      : `Stopped at the ${detail.stage} stage: the ${detail.agent} agent stopped reporting progress and its claim was reaped after ${elapsed} (the limit for this agent is ${limit}).`;
  return scrubSecrets(
    `${what} ${lastCall} Any partial output has been saved as a draft.`,
    env,
  );
}

/** The error a stopped stage is routed on. The only place one is built. */
export function stageTimeoutError(
  detail: StageTimeoutDetail,
  env: NodeJS.ProcessEnv = process.env,
): StageTimeoutError {
  return new StageTimeoutError(stageTimeoutMessage(detail, env), detail);
}
