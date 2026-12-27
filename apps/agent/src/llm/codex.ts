// OpenAI Codex engine — generation through the Codex SDK (@openai/codex-sdk),
// which drives the Codex CLI as a child process. Each platform chooses which
// credential signs in (`codex_auth_mode`):
//
//   subscription — a ChatGPT plan login: the auth.json that `codex login`
//                  writes, pasted into admin Settings (or set as
//                  CODEX_AUTH_JSON). The CLI refreshes its tokens as it goes,
//                  and the refreshed file is saved back as soon as it
//                  changes, because a refresh token is single use: a stored
//                  copy that never takes the new one stops signing in.
//   api_key      — an OpenAI API key, billed per token.
//
// Left unset, a login outranks an API key, as the Claude engine's token does.
// The admin-set login and key are platform-wide, like every engine credential.
// A run is forced to the kind it was given, so a login file that holds an API
// key cannot sign a subscription run in on per-token billing.
//
// Isolation is the Claude engine's, adapted to a CLI that is built to be a
// coding agent. Every run gets a private, empty CODEX_HOME and working
// directory that are deleted afterwards, a read-only sandbox, no tool that
// runs a command or reads a file, no approvals to wait for, no AGENTS.md, no
// plugins, apps or hooks, and an environment of its own rather than this
// process's. So nothing on the host can change what a published article says,
// and nothing the agent holds - the database URL, another engine's key - is in
// reach of a run.
//
// `search: true` turns on Codex's own web search, the way Gemini uses Google
// Search grounding. The pipeline's own search tools (./searchTools.ts) are
// in-process MCP tools the Codex CLI cannot be handed.
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Codex,
  type CodexOptions,
  type Input,
  type RunResult,
  type ThreadOptions,
  type TurnOptions,
} from '@openai/codex-sdk';
import { config } from '../config.js';
import { withDeadline } from '../lib/deadline.js';
import { createLogger } from '../lib/log.js';
import type { AuthMode, ChatOptions, CredentialSource, LlmResult, LlmSettings } from './index.js';

const log = createLogger('codex');

/** Wall-clock allowance for one call, matching the Claude and Gemini engines'. */
const TIMEOUT_MS = 10 * 60 * 1000;

export interface CodexCredential {
  mode: AuthMode;
  /** The auth.json text for 'subscription', the key for 'api_key'. */
  value: string;
  source: CredentialSource;
}

/**
 * CODEX_AUTH_JSON as the CLI last left it. The environment cannot be written
 * back to, so a login the CLI refreshed lives here for the rest of the
 * process; it is dropped as soon as the variable itself changes.
 */
let refreshedEnvLogin: { original: string; latest: string } | null = null;

function envLogin(): string {
  const original = config.codex.authJson;
  return refreshedEnvLogin?.original === original ? refreshedEnvLogin.latest : original;
}

/**
 * The credential a run signs in with, or null (engine disabled). Within each
 * kind the value saved in admin Settings wins over apps/agent/.env.
 */
export function resolveCodexCredential(settings: LlmSettings): CodexCredential | null {
  const fromEnv = envLogin();
  const subscription: CodexCredential | null = settings.codex_auth
    ? { mode: 'subscription', value: settings.codex_auth, source: 'admin-settings' }
    : fromEnv
      ? { mode: 'subscription', value: fromEnv, source: 'env-auth-file' }
      : null;
  const apiKey: CodexCredential | null = settings.openai_api_key
    ? { mode: 'api_key', value: settings.openai_api_key, source: 'admin-settings' }
    : config.codex.apiKey
      ? { mode: 'api_key', value: config.codex.apiKey, source: 'env-api-key' }
      : null;
  if (settings.codex_auth_mode === 'subscription') return subscription;
  if (settings.codex_auth_mode === 'api_key') return apiKey;
  return subscription ?? apiKey;
}

/** What a Codex stage says when the credential its platform asked for is missing. */
export function codexNotConfigured(mode?: AuthMode): string {
  if (mode === 'subscription') {
    return (
      'Codex engine not configured — Settings says to sign in with a ChatGPT subscription, and no ' +
      'login is saved there or set as CODEX_AUTH_JSON in apps/agent/.env. Run `codex login`, paste the ' +
      'contents of ~/.codex/auth.json in admin Settings, and stop using that login on the machine it came from'
    );
  }
  if (mode === 'api_key') {
    return (
      'Codex engine not configured — Settings says to sign in with an OpenAI API key, and none is ' +
      'saved there or set as OPENAI_API_KEY in apps/agent/.env'
    );
  }
  return (
    'Codex engine not configured — paste a ChatGPT login (~/.codex/auth.json after `codex login`) ' +
    'or an OpenAI API key in admin Settings, or set CODEX_AUTH_JSON / OPENAI_API_KEY in apps/agent/.env'
  );
}

/**
 * True when `text` is the auth.json of a ChatGPT login: a JSON object whose
 * `tokens.refresh_token` is set. The auth.json `codex login --with-api-key`
 * writes holds only OPENAI_API_KEY, and is not one.
 */
export function isLoginFile(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const tokens: unknown = (value as { tokens?: unknown }).tokens;
    if (typeof tokens !== 'object' || tokens === null) return false;
    const refresh: unknown = (tokens as { refresh_token?: unknown }).refresh_token;
    return typeof refresh === 'string' && refresh.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * The only variables a run inherits. Not this process's environment minus a
 * few names: that would still hand the CLI the database URL and every other
 * key the agent holds, and the CLI is a program a model drives. What is left
 * is what a binary needs to start and to reach the network through a proxy.
 * Nothing named OPENAI_* or CODEX_* is inherited, so a key in the host's
 * environment can never outrank the credential this run was given.
 */
export const INHERITED_ENV = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
] as const;

/**
 * CLI features a run must not have: each one hands the model a tool or reaches
 * beyond the prompt. The shell tool matters most: without it the model cannot
 * run a command, even a read-only one, so it cannot read a file on the host
 * such as this process's environment. Some models get code mode whatever the
 * flags say; its JavaScript has no file system or network of its own, and
 * reaches only the tools these flags leave on. The flags are not trusted on
 * their own: codex.test.ts runs the bundled CLI with a run's settings against
 * a stand-in for OpenAI and fails on any tool offered to the model that it has
 * not reviewed, so a CLI upgrade cannot turn one on unnoticed.
 */
export const DISABLED_FEATURES = [
  'shell_tool',
  'shell_snapshot',
  'unified_exec',
  'unified_exec_tty',
  'write_stdin_approval',
  'js_repl',
  'js_repl_tools_only',
  'code_mode',
  'code_mode_only',
  'code_mode_host',
  'code_mode_host_output_truncation',
  'code_mode_interrupt',
  'apps',
  'plugins',
  'remote_plugin',
  'plugin_sharing',
  'hooks',
  'skill_mcp_dependency_install',
  'mcp_shared_repl_cwd',
  'workspace_dependencies',
  'image_generation',
  'view_image',
  'computer_use',
  'in_app_local_automation',
  'browser_use',
  'browser_use_external',
  'browser_use_full_cdp_access',
  'browser_annotation_api',
  'in_app_browser',
  'multi_agent',
  'goals',
  'sleep_tool',
  'tool_suggest',
] as const;

/** The private directories one run works in. */
export interface CodexRunDir {
  /** CODEX_HOME and HOME: holds auth.json in subscription mode, and whatever the CLI writes. */
  home: string;
  /** The working directory: empty, outside any repository. */
  work: string;
  /** Write pictures where the CLI can attach them from. Returns their paths, in order. */
  savePictures(jpegs: readonly Buffer[]): Promise<string[]>;
  /** auth.json as the CLI left it, or null when there is none. */
  readLogin(): Promise<string | null>;
  /** Delete everything the run wrote, the login included. */
  remove(): Promise<void>;
}

const RUN_DIR_PREFIX = 'hulaki-codex-';

/** Older than any run can last: every run is aborted at TIMEOUT_MS. */
const STALE_RUN_MS = 2 * TIMEOUT_MS;

/**
 * Create a run's private directories. In subscription mode the stored login
 * is written to CODEX_HOME/auth.json, readable by this user only.
 */
export async function prepareCodexRun(credential: CodexCredential): Promise<CodexRunDir> {
  // mkdtemp creates the directory with mode 0700.
  const root = await mkdtemp(join(tmpdir(), RUN_DIR_PREFIX));
  const home = join(root, 'home');
  const work = join(root, 'work');
  const pictures = join(root, 'pictures');
  const loginPath = join(home, 'auth.json');
  try {
    await mkdir(home, { mode: 0o700 });
    await mkdir(work, { mode: 0o700 });
    if (credential.mode === 'subscription') {
      await writeFile(loginPath, credential.value, { mode: 0o600, flag: 'wx' });
    }
  } catch (err) {
    await rm(root, { recursive: true, force: true });
    throw err;
  }
  return {
    home,
    work,
    savePictures: async (jpegs) => {
      await mkdir(pictures, { mode: 0o700, recursive: true });
      const paths = jpegs.map((_, i) => join(pictures, `${i + 1}.jpg`));
      await Promise.all(paths.map((path, i) => writeFile(path, jpegs[i], { mode: 0o600 })));
      return paths;
    },
    readLogin: async () => {
      try {
        return await readFile(loginPath, 'utf8');
      } catch {
        return null;
      }
    },
    remove: () => rm(root, { recursive: true, force: true }),
  };
}

/**
 * Delete the run directories a process that was killed mid-run left behind,
 * with the login in them. Only directories of this user that are older than
 * any run can last, so a run still going - in this process or another one on
 * the same host - is never touched. Returns how many were removed.
 */
export async function sweepStaleCodexRuns(now = Date.now(), dir = tmpdir()): Promise<number> {
  const uid = process.getuid?.();
  let removed = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!name.startsWith(RUN_DIR_PREFIX)) continue;
    const path = join(dir, name);
    try {
      const entry = await lstat(path);
      if (!entry.isDirectory() || (uid !== undefined && entry.uid !== uid)) continue;
      if (now - entry.mtimeMs < STALE_RUN_MS) continue;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Removed meanwhile, or not ours to remove.
    }
  }
  return removed;
}

/**
 * The Codex client options for one run. Split out so the isolation can be
 * asserted without a credential or a network.
 */
export function codexClientOptions(
  credential: CodexCredential,
  run: Pick<CodexRunDir, 'home'>,
  system: string | undefined,
  inherited: NodeJS.ProcessEnv = process.env,
): CodexOptions {
  const env: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = inherited[name];
    if (value) env[name] = value;
  }
  env.HOME = run.home;
  env.CODEX_HOME = run.home;
  return {
    env,
    // The SDK hands the key to the CLI as CODEX_API_KEY in the child's
    // environment, never on its command line.
    ...(credential.mode === 'api_key' ? { apiKey: credential.value } : {}),
    config: {
      // The login is read from, and refreshed into, CODEX_HOME/auth.json -
      // never a keyring that outlives the run.
      cli_auth_credentials_store: 'file',
      // Only the kind of credential this run was given signs it in.
      forced_login_method: credential.mode === 'subscription' ? 'chatgpt' : 'api',
      project_doc_max_bytes: 0,
      check_for_update_on_startup: false,
      shell_environment_policy: { inherit: 'none' },
      features: Object.fromEntries(DISABLED_FEATURES.map((feature) => [feature, false])),
      ...(system ? { developer_instructions: system } : {}),
    },
  };
}

/** The thread options for one run: the sandbox, the directory and the search switch. */
export function codexThreadOptions(
  opts: Pick<ChatOptions, 'search'>,
  model: string,
  run: Pick<CodexRunDir, 'work'>,
): ThreadOptions {
  return {
    model,
    sandboxMode: 'read-only',
    workingDirectory: run.work,
    skipGitRepoCheck: true,
    approvalPolicy: 'never',
    networkAccessEnabled: false,
    webSearchMode: opts.search ? 'live' : 'disabled',
  };
}

/** Where a subscription login saved in admin Settings is read and replaced. */
export interface CodexLoginStore {
  /** The login saved in admin Settings right now, read past any cache. */
  read(): Promise<string | undefined>;
  /** Save `next` only if `previous` is still the saved login. True when it was saved. */
  replace(previous: string, next: string): Promise<boolean>;
}

/** The slice of the Codex SDK one run uses, so a test can stand in for the CLI. */
export interface CodexClient {
  startThread(options: ThreadOptions): {
    run(input: Input, turnOptions?: TurnOptions): Promise<Pick<RunResult, 'finalResponse' | 'usage'>>;
  };
}

/**
 * What a run is asked. The CLI attaches pictures as files, apart from the text,
 * so the text names them in the order they are attached.
 */
async function codexInput(
  prompt: string,
  images: ChatOptions['images'] = [],
  run: Pick<CodexRunDir, 'savePictures'>,
): Promise<Input> {
  if (images.length === 0) return prompt;
  const paths = await run.savePictures(images.map(({ jpeg }) => jpeg));
  return [
    { type: 'text', text: `The attached pictures are, in order: ${images.map(({ label }) => label).join(', ')}.\n\n${prompt}` },
    ...paths.map((path) => ({ type: 'local_image' as const, path })),
  ];
}

export interface CodexDeps {
  createCodex?: (options: CodexOptions) => CodexClient;
  /** How often a run's auth.json is checked for a refresh. */
  loginCheckMs?: number;
}

/** A refreshed login is saved within this long of the CLI writing it. */
const LOGIN_CHECK_MS = 2_000;

/**
 * One subscription run at a time in this process. A ChatGPT refresh token is
 * single use: two runs that both found the login due for a refresh would
 * spend the same token, and the loser's refresh fails - or, where the provider
 * treats reuse as theft, ends the login altogether. Runs on an API key refresh
 * nothing and are not held.
 */
let loginQueue: Promise<unknown> = Promise.resolve();

function oneLoginAtATime<T>(work: () => Promise<T>): Promise<T> {
  const turn = loginQueue.then(work);
  loginQueue = turn.catch(() => {});
  return turn;
}

export async function codexChat(
  opts: ChatOptions,
  settings: LlmSettings,
  store: CodexLoginStore,
  deps: CodexDeps = {},
): Promise<LlmResult> {
  const first = resolveCodexCredential(settings);
  if (!first) throw new Error(codexNotConfigured(settings.codex_auth_mode));
  if (first.mode === 'api_key') return runCodex(opts, first, store, deps);
  return oneLoginAtATime(async () => {
    // Read again inside the turn: the run before this one may have saved a
    // refreshed login, and the copy in `settings` would be the spent one.
    const credential = resolveCodexCredential({ ...settings, codex_auth: await store.read() });
    if (!credential) throw new Error(codexNotConfigured(settings.codex_auth_mode));
    return runCodex(opts, credential, store, deps);
  });
}

async function runCodex(
  opts: ChatOptions,
  credential: CodexCredential,
  store: CodexLoginStore,
  deps: CodexDeps,
): Promise<LlmResult> {
  const model = opts.model.replace(/^openai\//, '');
  const prompt = opts.jsonMode
    ? `${opts.prompt}\n\nReply with ONLY the JSON value — no prose, no code fences.`
    : opts.prompt;
  const createCodex = deps.createCodex ?? ((options: CodexOptions) => new Codex(options));

  const run = await prepareCodexRun(credential);
  const keeper = credential.mode === 'subscription' ? keepLogin(credential, run, store) : null;
  // Saved as soon as the CLI writes it, not only when the run ends: a process
  // that is stopped or restarted mid-run never reaches the end, and the
  // refresh token it took would go with the run's directory.
  const checking = keeper ? setInterval(() => void keeper.save(), deps.loginCheckMs ?? LOGIN_CHECK_MS) : null;
  checking?.unref();
  if (keeper) runningLogins.add(keeper);
  try {
    const codex = createCodex(codexClientOptions(credential, run, opts.system));
    const thread = codex.startThread(codexThreadOptions(opts, model, run));
    const input = await codexInput(prompt, opts.images, run);
    const abort = new AbortController();
    let expired: Error | undefined;
    let turn: Pick<RunResult, 'finalResponse' | 'usage'>;
    try {
      turn = await withDeadline(
        TIMEOUT_MS,
        () => thread.run(input, { signal: abort.signal }),
        () => {
          // The abort kills the CLI child process.
          abort.abort();
          expired = new Error(`Codex engine did not answer within ${TIMEOUT_MS / 60_000} minutes`);
          return expired;
        },
      );
    } catch (err) {
      if (err === expired) throw err;
      throw codexFailure(err, credential);
    }
    if (!turn.finalResponse) throw new Error('Codex engine returned an empty completion');
    return {
      text: turn.finalResponse,
      model,
      usage: {
        // OpenAI counts cached input inside input_tokens, unlike Anthropic.
        tokensInput: turn.usage?.input_tokens ?? 0,
        tokensOutput: turn.usage?.output_tokens ?? 0,
        // Nothing on a subscription. On an API key the provider bills per
        // token, but the SDK reports no price, so this stays 0 like Gemini's.
        costUsd: 0,
      },
    };
  } finally {
    // A refresh can happen before a run fails, so the login is kept whatever
    // the outcome - before the directory holding it is deleted.
    if (checking) clearInterval(checking);
    if (keeper) {
      await keeper.save();
      runningLogins.delete(keeper);
    }
    await run.remove();
  }
}

/** One run's ChatGPT login, saved back each time the CLI changes it. */
interface LoginKeeper {
  /** Save auth.json if the CLI changed it since the last save. Calls run one after another. */
  save(): Promise<void>;
}

/** The logins of the runs in flight, for saveRefreshedCodexLogins. */
const runningLogins = new Set<LoginKeeper>();

/**
 * Save every login a run in flight has refreshed and not saved yet. The agent
 * calls this on its way out, so a refresh made in a run's last moments is not
 * lost with the directory that held it.
 */
export async function saveRefreshedCodexLogins(): Promise<void> {
  await Promise.all([...runningLogins].map((keeper) => keeper.save()));
}

const ENV_LOGIN_REFRESHED =
  'Codex refreshed the CODEX_AUTH_JSON login, and this process keeps the new one in memory only: ' +
  'the value in the environment is now spent and stops signing in at the next restart. Paste a ' +
  'login only the agent uses in admin Settings instead, where every refresh is saved';

/**
 * Keep one run's login. Each save replaces the stored login with auth.json
 * only while the stored one is still the login this run last saved: an
 * operator who pasted a new login meanwhile keeps theirs, and the run saves
 * nothing more.
 */
function keepLogin(credential: CodexCredential, run: CodexRunDir, store: CodexLoginStore): LoginKeeper {
  let saved = credential.value;
  let overtaken = false;
  let saving: Promise<void> = Promise.resolve();
  const saveOnce = async (): Promise<void> => {
    if (overtaken) return;
    try {
      const after = await run.readLogin();
      // A file read while the CLI is still writing it does not parse, and is
      // picked up by the next save.
      if (!after || after === saved || !isLoginFile(after)) return;
      if (credential.source !== 'admin-settings') {
        refreshedEnvLogin = { original: config.codex.authJson, latest: after };
        saved = after;
        log.warn(ENV_LOGIN_REFRESHED);
        return;
      }
      if (await store.replace(saved, after)) {
        saved = after;
        log.info('saved the refreshed ChatGPT login in admin Settings');
      } else {
        overtaken = true;
        log.warn('the CLI refreshed the ChatGPT login, but a different one was saved meanwhile; kept that one');
      }
    } catch (err) {
      log.error('could not save the refreshed ChatGPT login', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  };
  return {
    save: () => (saving = saving.then(saveOnce)),
  };
}

/** Phrases the CLI uses when the login or the key itself was refused. */
const SIGN_IN_REFUSED =
  /could not be refreshed|sign in again|Failed to refresh token|no Codex credentials were found|stored credentials are incomplete|login is required|\b401 Unauthorized\b|invalid_api_key|Incorrect API key/i;

/** The line of an SDK error worth showing: the last one that names a failure. */
function telling(message: string): string {
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const failures = lines.filter((line) => /error|fail|refus|denied|unauthori|exceed|limit|invalid/i.test(line));
  return (failures.at(-1) ?? lines[0] ?? 'no detail').slice(0, 300);
}

/** Every value in a credential long enough to be secret, for removal from an error. */
function secretsIn(credential: CodexCredential): string[] {
  if (credential.mode === 'api_key') return [credential.value];
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.length >= 16) found.push(value);
    } else if (value && typeof value === 'object') {
      for (const nested of Object.values(value)) walk(nested);
    }
  };
  try {
    walk(JSON.parse(credential.value));
  } catch {
    found.push(credential.value);
  }
  return found;
}

/**
 * The error a failed run is reported with. A refused sign-in reads as a
 * missing credential, which the pipeline does not retry - no retry fixes it.
 * Everything else is an engine fault, which it does. Neither ever carries a
 * value from the credential.
 */
function codexFailure(err: unknown, credential: CodexCredential): Error {
  const raw = err instanceof Error ? err.message : String(err);
  let detail = telling(raw);
  for (const secret of secretsIn(credential)) detail = detail.split(secret).join('[redacted]');
  if (SIGN_IN_REFUSED.test(raw)) {
    return new Error(
      credential.mode === 'api_key'
        ? `Codex engine not configured — the OpenAI API key was refused (${detail}). Paste a working key in admin Settings`
        : `Codex engine not configured — the ChatGPT login was refused (${detail}). Run \`codex login\` again, ` +
            'paste the new ~/.codex/auth.json in admin Settings, and stop using that login on the machine it came from',
    );
  }
  return new Error(`Codex engine failed (${detail})`);
}
