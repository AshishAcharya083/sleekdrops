import { useEffect, useState } from 'react';
import { ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import type {
  AuthMode,
  ClaudeUsage,
  CredentialStatus,
  EngineReadiness,
  LinkPlacement,
  LlmCredentialKey,
  LlmSettings,
  ProseEngine,
  Settings,
} from '../api';
import { api, CLAUDE_USAGE_CHECK_PATH, SETTINGS_PATH } from '../api';
import { providerLabel } from '../channels';
import { claudeUsageLine, claudeUsageNote, claudeUsageOutcome } from '../claude-usage';
import { usePlatform } from '../hooks';
import { IMAGE_MODEL_LABELS, IMAGE_MODELS, isImageModel, shownImageModel } from '../image-models';
import { authFromChoice, codexLoginProblem, engineReady, shownAuth } from '../settings-engines';
import { PlatformProfileEditor } from './PlatformProfile';

// Every agent that runs a prompt, and therefore has a model worth overriding.
// `assembler` and `publisher` run deterministic code; `image_agent` is pinned
// to Gemini for vision and hero generation. An override on any of the three
// would either do nothing or break the stage, so none of them is offered.
const AGENTS = [
  'topic_scout',
  'researcher',
  'keyword_strategist',
  'angle_editor',
  'outliner',
  'writer',
  'seo_reviewer',
  'editor',
] as const;

const SOURCE_LABEL: Record<string, string> = {
  'admin-settings': 'set here in Settings',
  'env-oauth-token': 'from CLAUDE_CODE_OAUTH_TOKEN',
  'env-api-key': 'from an API key in the environment',
  'env-auth-file': 'from CODEX_AUTH_JSON',
  'vertex-adc': 'via a GCP service account (Vertex ADC)',
};

/** What each way of signing in is called, for the two engines that offer a choice. */
const AUTH_LABEL: Record<'claude' | 'codex', Record<AuthMode, string>> = {
  claude: { subscription: 'subscription token', api_key: 'Anthropic API key' },
  codex: { subscription: 'ChatGPT subscription login', api_key: 'OpenAI API key' },
};

/** The environment variable each credential falls back to when none is saved here. */
const CREDENTIAL_ENV: Record<LlmCredentialKey, string> = {
  gemini_api_key: 'GEMINI_API_KEY',
  claude_token: 'CLAUDE_CODE_OAUTH_TOKEN',
  anthropic_api_key: 'ANTHROPIC_API_KEY',
  codex_auth: 'CODEX_AUTH_JSON',
  openai_api_key: 'OPENAI_API_KEY',
};

/**
 * Credentials typed on this page and not saved yet. A key that is absent is
 * left as it is; an empty string clears it for every site.
 */
type PendingCredentials = Partial<Record<LlmCredentialKey, string>>;

/**
 * Everything here belongs to the selected platform - the engine and pipeline
 * settings below, and the profile its prompts are built from - except the AI
 * engine keys, which every platform shares.
 */
export function SettingsPage({ onSaved }: { onSaved?: () => void } = {}) {
  return (
    <>
      <PipelineSettings onSaved={onSaved} />
      <PlatformProfileEditor />
    </>
  );
}

/** `onSaved` lets the shell re-read what it shows per platform, e.g. Channels. */
function PipelineSettings({ onSaved }: { onSaved?: () => void }) {
  const platform = usePlatform();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [pending, setPending] = useState<PendingCredentials>({});
  // Bumped on every save, so each credential field starts over from what the
  // API now reports rather than from a Replace left open.
  const [saves, setSaves] = useState(0);
  // A page that could not load has nothing to show; a save that failed keeps
  // the form, and every edit in it, and says why beside the Save button.
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api<Settings>(SETTINGS_PATH)
      .then(setSettings)
      .catch((e: Error) => {
        captureError(e, { action: ACTIONS.settingsLoad, surface: SURFACES.settings });
        setLoadErr(e.message);
      });
  }, []);

  if (loadErr) return <div className="error-banner">{loadErr}</div>;
  if (!settings) return <p className="muted">Loading…</p>;

  const save = async () => {
    setSaveErr(null);
    setSaved(false);
    try {
      // `engines`, `llm_credentials` and `claude_usage` are derived
      // server-side and read-only; the API ignores them, but sending back a
      // field we were handed invites a round-trip bug later. Credentials go
      // only as typed here: the API never sent one, so there is nothing to
      // send back.
      const {
        engines: _engines,
        llm_credentials: _credentials,
        claude_usage: _usage,
        ...writable
      } = settings;
      const next = await api<Settings>(SETTINGS_PATH, {
        method: 'PUT',
        body: JSON.stringify({ ...writable, llm: { ...writable.llm, ...pending } }),
      });
      setSettings(next);
      setPending({});
      setSaves((n) => n + 1);
      setSaved(true);
      onSaved?.();
      // Shape only: which engines and sign-ins are chosen, and which
      // credentials are set. Never a credential value.
      const status = next.llm_credentials;
      track(EVENTS.settingsSaved, {
        publish_mode: next.publish_mode,
        worker_enabled: next.worker_enabled,
        scout_interval_hours: next.scout_interval_hours,
        max_revision_rounds: next.max_revision_rounds,
        max_assembly_rewrite_rounds: next.max_assembly_rewrite_rounds,
        prose_engine: next.llm?.prose_engine,
        claude_auth: next.llm?.claude_auth,
        codex_auth_mode: next.llm?.codex_auth_mode,
        models_configured: Object.keys(next.models ?? {}).length,
        gemini_key_set: Boolean(status?.gemini_api_key?.set),
        claude_token_set: Boolean(status?.claude_token?.set),
        anthropic_key_set: Boolean(status?.anthropic_api_key?.set),
        codex_login_set: Boolean(status?.codex_auth?.set),
        openai_key_set: Boolean(status?.openai_api_key?.set),
      });
      setTimeout(() => setSaved(false), 2500);
    } catch (e) {
      captureError(e, { action: ACTIONS.settingsSave, surface: SURFACES.settings });
      setSaveErr((e as Error).message);
    }
  };

  const llm = settings.llm ?? {};
  const engines = settings.engines;
  const credentials = settings.llm_credentials;
  const setLlm = (next: LlmSettings) => setSettings({ ...settings, llm: { ...llm, ...next } });
  const engine: ProseEngine = llm.prose_engine ?? 'claude';
  // The credential field each sign-in choice shows: the kind chosen, or on
  // Automatic the kind the engine signs in with now.
  const claudeAuth: AuthMode = shownAuth(llm.claude_auth, engines?.claude?.auth);
  const codexAuth: AuthMode = shownAuth(llm.codex_auth_mode, engines?.codex?.auth);
  // The engine the pipeline is about to use, and whether it can actually run.
  // This is the warning that was missing: the toggle said Claude, no token was
  // set anywhere, and every stage quietly ran on Gemini instead.
  const engineBroken = engineReady(engine, llm, credentials, engines) === false;
  const credentialField = (
    key: LlmCredentialKey,
    label: string,
    placeholder: string,
    check?: (value: string) => string | null,
  ) => (
    <CredentialField
      key={`${key}-${saves}`}
      id={`settings-${key.replaceAll('_', '-')}`}
      label={label}
      envName={CREDENTIAL_ENV[key]}
      placeholder={placeholder}
      status={credentials?.[key]}
      pending={pending[key]}
      problem={pending[key] && check ? check(pending[key]) : null}
      onChange={(value) => {
        const next = { ...pending };
        if (value === undefined) delete next[key];
        else next[key] = value;
        setPending(next);
      }}
    />
  );

  return (
    <div className="card">
      <p className="muted" style={{ marginTop: 0 }}>
        AI engine keys, tokens and logins are shared by every site, and once saved they are never
        shown again: replace or clear them instead. Everything else here belongs to{' '}
        <strong>{platform.name}</strong>.
      </p>
      {engineBroken && (
        <div className="warn-banner">
          <MissingCredential
            engine={engine}
            mode={engine === 'claude' ? llm.claude_auth : engine === 'codex' ? llm.codex_auth_mode : undefined}
          />
        </div>
      )}

      <div className="section" style={{ marginTop: 0 }}>
        <h2>Article writing</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          The engine every stage that writes or judges the article runs on: topic scout, researcher,
          keyword strategist, angle editor, outliner, writer, SEO reviewer and editor. The image agent
          always runs on Gemini.
        </p>
        <div className="settings-grid">
          <label htmlFor="settings-prose-engine">Every article stage uses</label>
          <select
            id="settings-prose-engine"
            value={engine}
            onChange={(e) => setLlm({ prose_engine: e.target.value as ProseEngine })}
          >
            <option value="claude">
              Claude — best judgement and prose, on your Claude plan or an API key
            </option>
            <option value="codex">OpenAI Codex — on your ChatGPT plan or an OpenAI API key</option>
            <option value="gemini">Gemini — same engine as the image agent</option>
          </select>
        </div>
      </div>

      <div className="section">
        <h2>Claude engine</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Runs through the Claude Agent SDK, with Opus 5 as the default model. A subscription token
          runs on your Claude plan at $0 marginal cost: mint a one-year token on any machine with{' '}
          <code>claude setup-token</code> (Pro/Max/Team/Enterprise) and paste it here. An Anthropic
          API key is billed per token instead. No restart needed. Without the credential you choose,
          Claude stages fail with that message rather than falling back to another engine behind
          your back. On the subscription token the agent reads the token's 5-hour and 7-day usage the
          way Hera does, and when a window is at its limit Claude stages wait for it to reset instead
          of failing.
          <Readiness engine="claude" readiness={engines?.claude} />
        </p>
        {settings.claude_usage && (
          <ClaudeUsageRow
            usage={settings.claude_usage}
            onChecked={(claude_usage) =>
              setSettings((current) => (current ? { ...current, claude_usage } : current))
            }
          />
        )}
        <div className="settings-grid">
          <label htmlFor="settings-claude-auth">Sign in with</label>
          <select
            id="settings-claude-auth"
            value={llm.claude_auth ?? ''}
            onChange={(e) => setLlm({ claude_auth: authFromChoice(e.target.value) })}
          >
            <option value="">Automatic — the subscription token if one is set, else an API key</option>
            <option value="subscription">Subscription token only — your Claude plan</option>
            <option value="api_key">API key only — billed per token</option>
          </select>
          {claudeAuth === 'subscription'
            ? credentialField('claude_token', 'Claude subscription token', 'Paste the token from claude setup-token')
            : credentialField('anthropic_api_key', 'Anthropic API key', 'Paste an API key from console.anthropic.com')}
          <label htmlFor="settings-claude-model">Claude model</label>
          <input
            id="settings-claude-model"
            placeholder="claude-opus-5 (default)"
            value={llm.claude_model ?? ''}
            onChange={(e) => setLlm({ claude_model: e.target.value })}
          />
        </div>
      </div>

      <div className="section">
        <h2>OpenAI Codex engine</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Runs GPT models through the Codex SDK, with no tools beyond web search on the stages that
          verify facts. A ChatGPT subscription login runs on your ChatGPT plan: run{' '}
          <code>codex login</code> and paste the contents of <code>~/.codex/auth.json</code> here.
          Codex refreshes that login as it runs, and the agent saves the refreshed one back. Each
          refresh spends the last one, so use a login only the agent uses: after copying it, stop
          using Codex with that login on the machine it came from. A login set as{' '}
          <code>CODEX_AUTH_JSON</code> stops working at the first restart after a refresh, so paste
          it here instead. An OpenAI API key is billed per token.
          <Readiness engine="codex" readiness={engines?.codex} />
        </p>
        <div className="settings-grid">
          <label htmlFor="settings-codex-auth-mode">Sign in with</label>
          <select
            id="settings-codex-auth-mode"
            value={llm.codex_auth_mode ?? ''}
            onChange={(e) => setLlm({ codex_auth_mode: authFromChoice(e.target.value) })}
          >
            <option value="">Automatic — the subscription login if one is set, else an API key</option>
            <option value="subscription">Subscription login only — your ChatGPT plan</option>
            <option value="api_key">API key only — billed per token</option>
          </select>
          {codexAuth === 'subscription'
            ? credentialField(
                'codex_auth',
                'ChatGPT login (auth.json)',
                'Paste the contents of ~/.codex/auth.json',
                codexLoginProblem,
              )
            : credentialField('openai_api_key', 'OpenAI API key', 'Paste an API key from platform.openai.com')}
          <label htmlFor="settings-codex-model">Codex model</label>
          <input
            id="settings-codex-model"
            placeholder="gpt-6.2-sol (default)"
            value={llm.codex_model ?? ''}
            onChange={(e) => setLlm({ codex_model: e.target.value })}
          />
        </div>
      </div>

      <div className="section">
        <h2>Gemini engine</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Runs the image agent — vision-checking candidate photos and generating a
          hero with the image model below when none is usable, which is why that one
          stage is pinned here — plus every other stage when the engine above says so.
          Social cards for channel posts are generated with the same image model.
          Goes through Google ADK, with Google Search grounding on the stages that
          verify facts. Where a GCP service account runs the agent (Vertex ADC) the
          key is optional.
          Values are stored in the platform database — set ADMIN_TOKEN if the API is
          reachable by others.
          <Readiness engine="gemini" readiness={engines?.gemini} />
        </p>
        <div className="settings-grid">
          {credentialField('gemini_api_key', 'AI Studio API key', 'Paste a key from aistudio.google.com')}
          <label htmlFor="settings-gemini-model">Default model</label>
          <input
            id="settings-gemini-model"
            placeholder="gemini-2.5-flash (default)"
            value={llm.gemini_model ?? ''}
            onChange={(e) => setLlm({ gemini_model: e.target.value })}
          />
          <label htmlFor="settings-image-model">Image model</label>
          <select
            id="settings-image-model"
            value={shownImageModel(llm.image_model)}
            onChange={(e) => {
              if (isImageModel(e.target.value)) setLlm({ image_model: e.target.value });
            }}
          >
            {IMAGE_MODELS.map((model) => (
              <option key={model} value={model}>
                {IMAGE_MODEL_LABELS[model]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="section">
        <h2>Pipeline</h2>
      <div className="settings-grid">
        <label>Autonomous topic scout</label>
        <select
          value={String(settings.scout_interval_hours ?? 24)}
          onChange={(e) =>
            setSettings({ ...settings, scout_interval_hours: Number(e.target.value) })
          }
        >
          <option value="0">off — only run manually from the Topics tab</option>
          <option value="6">every 6 hours</option>
          <option value="12">every 12 hours</option>
          <option value="24">daily</option>
          <option value="72">every 3 days</option>
          <option value="168">weekly</option>
        </select>

        <label>Publish mode</label>
        <select
          value={settings.publish_mode}
          onChange={(e) => setSettings({ ...settings, publish_mode: e.target.value })}
        >
          <option value="approval">approval — human approves before publishing (recommended)</option>
          <option value="auto">auto — publish to the live site without approval</option>
          <option value="draft">draft — write the post as a draft, never dispatch</option>
        </select>

        <label htmlFor="daily-topic">Daily website article</label>
        <div>
          <select
            id="daily-topic"
            value={String(settings.daily_auto_topic === true)}
            onChange={(e) => setSettings({ ...settings, daily_auto_topic: e.target.value === 'true' })}
          >
            <option value="false">off — editors pick topics</option>
            <option value="true">on — pick one fresh topic every 24 hours</option>
          </select>
          <p className="muted">
            Requires auto publish, scouting and the worker. Uses the usual editorial checks.
            Scheduled articles stay off social channels.
          </p>
        </div>

        <label>Max revision rounds</label>
        <input
          type="number"
          min={0}
          max={5}
          value={settings.max_revision_rounds}
          onChange={(e) => setSettings({ ...settings, max_revision_rounds: Number(e.target.value) })}
        />

        <label htmlFor="max-assembly-rewrite-rounds">Max assembly rewrite rounds</label>
        <input
          id="max-assembly-rewrite-rounds"
          type="number"
          min={0}
          max={5}
          value={settings.max_assembly_rewrite_rounds}
          onChange={(e) => setSettings({ ...settings, max_assembly_rewrite_rounds: Number(e.target.value) })}
        />

        <label>Worker enabled</label>
        <select
          value={String(settings.worker_enabled)}
          onChange={(e) => setSettings({ ...settings, worker_enabled: e.target.value === 'true' })}
        >
          <option value="true">yes — pipeline runs</option>
          <option value="false">no — pause all article stages</option>
        </select>
      </div>
      </div>

      <div className="section">
        <h2>Distribution</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Social posting for published articles. Channels, their tokens and their queues are on the
          Channels tab; these are the defaults a new queue item is created with. First comment keeps
          the link out of the caption and needs an image we may upload; in body earns the link
          preview card but spends the network's monthly body-link budget. A network's own setting
          wins over the default.
        </p>
        <div className="settings-grid">
          <label htmlFor="distribution-enabled">Distribution enabled</label>
          <select
            id="distribution-enabled"
            value={String(settings.distribution_enabled ?? false)}
            onChange={(e) =>
              setSettings({ ...settings, distribution_enabled: e.target.value === 'true' })
            }
          >
            <option value="true">yes - queue published articles for every connected channel</option>
            <option value="false">no - queue nothing and post nothing</option>
          </select>
          <PlacementRow
            id="distribution_link_placement"
            label="Default link placement"
            value={settings.distribution_link_placement}
            onChange={(v) => setSettings({ ...settings, distribution_link_placement: v })}
          />
          {networkPlacementKeys(settings).map((key) => (
            <PlacementRow
              key={key}
              id={key}
              label={`${providerLabel(key.replace(/_link_placement$/, ''))} link placement`}
              value={settings[key]}
              onChange={(v) => setSettings({ ...settings, [key]: v })}
            />
          ))}
        </div>
      </div>

      <div className="section">
        <h2>Model per agent</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          Empty = the engine defaults above. Model ids route the engine too:
          claude-* runs on Claude, gpt-* (and o3-style or codex-* ids) on OpenAI
          Codex, and anything else on Gemini — so you can put any single agent on
          any engine here, signed in the way that engine is set to above. The image
          agent is not listed: it needs Gemini's vision and image generation and
          always runs there.
        </p>
        <div className="settings-grid">
          {AGENTS.map((agent) => (
            <SettingRow
              key={agent}
              agent={agent}
              value={settings.models?.[agent] ?? ''}
              onChange={(v) => {
                const models = { ...(settings.models ?? {}) };
                if (v) models[agent] = v;
                else delete models[agent];
                setSettings({ ...settings, models });
              }}
            />
          ))}
        </div>
      </div>

      <div className="row" style={{ marginTop: 18 }}>
        <button className="btn" onClick={save}>
          Save settings
        </button>
        {saved && <span style={{ color: 'var(--green)' }}>Saved ✓</span>}
        {saveErr && (
          <span role="alert" style={{ color: 'var(--red)' }}>
            Not saved: {saveErr}
          </span>
        )}
      </div>
    </div>
  );
}

/** The per-network placement settings present, e.g. `facebook_link_placement`. */
function networkPlacementKeys(settings: Settings): Array<`${string}_link_placement`> {
  return Object.keys(settings)
    .filter(
      (key): key is `${string}_link_placement` =>
        key.endsWith('_link_placement') && key !== 'distribution_link_placement',
    )
    .sort();
}

function PlacementRow({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: LinkPlacement | undefined;
  onChange: (v: LinkPlacement) => void;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value ?? 'first_comment'} onChange={(e) => onChange(e.target.value as LinkPlacement)}>
        <option value="first_comment">first comment - no link in the caption (recommended)</option>
        <option value="in_body">in body - link preview card, spends body-link budget</option>
      </select>
    </>
  );
}

function SettingRow({
  agent,
  value,
  onChange,
}: {
  agent: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <>
      <label className="mono">{agent}</label>
      <input placeholder="(default)" value={value} onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

/**
 * The Claude subscription token's usage and hold, with "Check usage now". A
 * check replaces only the usage, so edits on the page that are not saved yet
 * stay as they are.
 */
function ClaudeUsageRow({ usage, onChecked }: { usage: ClaudeUsage; onChecked: (usage: ClaudeUsage) => void }) {
  const [checking, setChecking] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const clock = { now: new Date() };
  const note = claudeUsageNote(usage, clock);

  const check = async () => {
    setChecking(true);
    setCheckErr(null);
    try {
      const reply = await api<{ claude_usage: ClaudeUsage }>(CLAUDE_USAGE_CHECK_PATH, { method: 'POST' });
      onChecked(reply.claude_usage);
      track(EVENTS.claudeUsageChecked, { status: claudeUsageOutcome(reply.claude_usage), surface: SURFACES.settings });
    } catch (e) {
      captureError(e, { action: ACTIONS.claudeUsageCheck, surface: SURFACES.settings });
      setCheckErr((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row">
        <span role="status" style={usage.hold_until ? { color: 'var(--amber)' } : undefined}>
          {claudeUsageLine(usage, clock)}
        </span>
        <button type="button" className="btn secondary small" onClick={check} disabled={checking}>
          {checking ? 'Checking…' : 'Check usage now'}
        </button>
        {checkErr && (
          <span role="alert" style={{ color: 'var(--red)' }}>
            Not checked: {checkErr}
          </span>
        )}
      </div>
      {note && (
        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          {note}
        </div>
      )}
    </div>
  );
}

/** "Ready (…)." after an engine's description, once it has a credential. */
function Readiness({ engine, readiness }: { engine: ProseEngine; readiness?: EngineReadiness }) {
  if (!readiness?.configured) return null;
  const how = engine !== 'gemini' && readiness.auth ? `${AUTH_LABEL[engine][readiness.auth]}, ` : '';
  return (
    <>
      {' '}
      <span style={{ color: 'var(--green)' }}>
        Ready ({how}
        {SOURCE_LABEL[readiness.source ?? ''] ?? 'configured'}).
      </span>
    </>
  );
}

/** The warning for an article engine that cannot sign in the way it is set to. */
function MissingCredential({ engine, mode }: { engine: ProseEngine; mode?: AuthMode }) {
  if (engine === 'gemini') {
    return (
      <>
        <strong>Gemini is selected but has no credential.</strong> Add an AI
        Studio key below, or run the agent with{' '}
        <code>GOOGLE_GENAI_USE_VERTEXAI=true</code> so the service account
        bills Vertex AI directly.
      </>
    );
  }
  if (engine === 'claude' && mode === 'api_key') {
    return (
      <>
        <strong>Claude is set to sign in with an Anthropic API key, but none is saved.</strong> Every
        stage will refuse to start until you paste one below or set <code>ANTHROPIC_API_KEY</code> on
        the agent service.
      </>
    );
  }
  if (engine === 'claude') {
    return (
      <>
        <strong>Claude is selected but has no credential.</strong> Every stage
        will refuse to start until you paste a subscription token below (mint
        one with <code>claude setup-token</code>) or set{' '}
        <code>CLAUDE_CODE_OAUTH_TOKEN</code> on the agent service. Stages no
        longer downgrade themselves — a silent fallback is how a run ends up on{' '}
        <code>gemini-2.5-flash</code> while this page says Opus 5.
      </>
    );
  }
  if (mode === 'api_key') {
    return (
      <>
        <strong>OpenAI Codex is set to sign in with an OpenAI API key, but none is saved.</strong>{' '}
        Every stage will refuse to start until you paste one below or set <code>OPENAI_API_KEY</code>{' '}
        on the agent service.
      </>
    );
  }
  return (
    <>
      <strong>OpenAI Codex is selected but has no ChatGPT login.</strong> Every stage will refuse to
      start until you run <code>codex login</code> on any machine and paste the contents of{' '}
      <code>~/.codex/auth.json</code> below, or set <code>CODEX_AUTH_JSON</code> on the agent service.
    </>
  );
}

/**
 * One engine credential. Write-only: the API never sends a value back, so a
 * saved one shows as Saved with Replace and Clear, and the input only ever
 * holds what was typed here since the last save.
 */
function CredentialField({
  id,
  label,
  envName,
  placeholder,
  status,
  pending,
  problem,
  onChange,
}: {
  id: string;
  label: string;
  envName: string;
  placeholder: string;
  status: CredentialStatus | undefined;
  /** What a save will send: undefined leaves it alone, '' clears it. */
  pending: string | undefined;
  /** Why what was typed will be refused on save, if it will. */
  problem?: string | null;
  onChange: (value: string | undefined) => void;
}) {
  const [replacing, setReplacing] = useState(false);
  const savedHere = status?.source === 'admin-settings';
  const input = (
    <input
      id={id}
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      value={pending ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      style={{ flex: 1, minWidth: 0 }}
    />
  );

  let control;
  let hint: string | null = null;
  if (savedHere && pending === '') {
    control = (
      <div className="row">
        <span className="badge amber">Cleared for every site when you save</span>
        <button
          type="button"
          className="btn ghost small"
          aria-label={`Keep the saved ${label}`}
          onClick={() => onChange(undefined)}
        >
          Undo
        </button>
      </div>
    );
  } else if (savedHere && !replacing) {
    control = (
      <div className="row">
        <span className="badge green">Saved</span>
        <button
          type="button"
          className="btn secondary small"
          aria-label={`Replace the saved ${label}`}
          onClick={() => setReplacing(true)}
        >
          Replace
        </button>
        <button
          type="button"
          className="btn ghost small"
          aria-label={`Clear the saved ${label}`}
          onClick={() => onChange('')}
        >
          Clear
        </button>
      </div>
    );
  } else if (savedHere) {
    control = (
      <div className="row">
        {input}
        <button
          type="button"
          className="btn ghost small"
          onClick={() => {
            setReplacing(false);
            onChange(undefined);
          }}
        >
          Cancel
        </button>
      </div>
    );
    hint = 'The saved value stays until you save a new one.';
  } else {
    control = <div className="row">{input}</div>;
    if (status?.source) hint = `Not saved here: using ${envName} from the agent's environment.`;
  }

  return (
    <>
      <label htmlFor={id}>
        {label} <span className="muted">(all sites)</span>
      </label>
      <div>
        {control}
        {problem && <div className="field-error">{problem}</div>}
        {hint && (
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            {hint}
          </div>
        )}
      </div>
    </>
  );
}
