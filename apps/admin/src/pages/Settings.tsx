import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  advertisingProblem,
  advertisingReportLine,
  advertisingSaveBody,
  blockedSaveHint,
  exampleContactEmail,
  fromAdvertising,
  isAdvertisingDirty,
  isOpenSpaces,
  OPEN_SPACES,
  OPEN_SPACES_LABELS,
  type AdvertisingDraft,
} from '../advertising';
import { ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import type {
  Advertising,
  AdvertisingReply,
  AdvertisingSaveReply,
  AuthMode,
  ClaudeUsage,
  CredentialStatus,
  EngineReadiness,
  LinkPlacement,
  LlmCredentialKey,
  LlmSettings,
  ProseEngine,
  Settings,
  SocialPostingReply,
} from '../api';
import { ADVERTISING_PATH, api, CLAUDE_USAGE_CHECK_PATH, SETTINGS_PATH, SOCIAL_POSTING_PATH } from '../api';
import { agentRefusalText, describeApiError, toApiError, type ApiError } from '../api-error';
import { providerLabel } from '../channels';
import { rollbackBadge, type RollbackState } from '../claude-pool';
import { claudeUsageLine, claudeUsageNote, claudeUsageOutcome } from '../claude-usage';
import { autoArticlesBlocker, MAX_AUTO_ARTICLES_PER_DAY } from '../daily-plan';
import {
  ApiErrorBanner,
  BusyButton,
  DisclosurePanel,
  Field,
  FieldGroup,
  Panel,
  ToneBadge,
  UnsavedBadge,
  type FieldControlProps,
} from '../components';
import { useAction, useFieldErrors, usePlatform, usePoll } from '../hooks';
import { IMAGE_MODEL_LABELS, IMAGE_MODELS, isImageModel, shownImageModel } from '../image-models';
import { authFromChoice, codexLoginProblem, engineBadge, engineReady, shownAuth } from '../settings-engines';
import { settingsSavedProps } from '../settings-saved';
import {
  distributionBadge,
  isPanelDirty,
  networkPlacementKeys,
  overrideSummary,
  type PendingCredentials,
  type SettingsPanel,
} from '../settings-panels';
import {
  END_HOURS,
  fromSocialPosting,
  hourLabel,
  isSocialPostingDirty,
  postingAwaitsGamblingRules,
  postTypeLabel,
  socialPostingErrors,
  socialPostingRefusal,
  socialPostingSaveBody,
  START_HOURS,
  toggleChoice,
  VOICE_NOTES_MAX_CHARS,
  type SocialPostingDraft,
  type SocialPostingField,
} from '../social-posting';
import { AGENT_LABELS, AGENTS } from '../stages';
import { ClaudeTokenPool } from './ClaudeTokenPool';
import { PlatformProfileEditor } from './PlatformProfile';

const SOURCE_LABEL: Record<string, string> = {
  'admin-settings': 'set here in Settings',
  'token-pool': 'from the Claude token pool',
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

/** The Advertising form against what is saved. */
interface AdvertisingForm {
  saved: AdvertisingDraft;
  draft: AdvertisingDraft;
}

/** The Social posting form against what is saved, and what the site may pick from. */
interface SocialPostingForm {
  saved: SocialPostingDraft;
  draft: SocialPostingDraft;
  choices: SocialPostingReply['choices'];
}

/** One write's outcome in the save bar, or the reason nothing was sent. */
interface ReportLine {
  key: 'settings' | 'advertising' | 'social' | 'blocked';
  tone: 'ok' | 'warn' | 'fail';
  subject: string;
  text: string;
}

const REPORT_GLYPH: Record<ReportLine['tone'], string> = { ok: '✓', warn: '▲', fail: '✕' };

/**
 * Everything here belongs to the selected platform - the profile its prompts
 * are built from, the engine and pipeline settings and its Advertising -
 * except the AI engine keys, which every platform shares.
 */
export function SettingsPage({ onSaved }: { onSaved?: () => void } = {}) {
  return (
    <div className="settings">
      <PlatformProfileEditor />
      <PipelineSettings onSaved={onSaved} />
    </div>
  );
}

/** `onSaved` lets the shell re-read what it shows per platform, e.g. Channels. */
function PipelineSettings({ onSaved }: { onSaved?: () => void }) {
  const platform = usePlatform();
  const explainerRotationId = useId();
  const [settings, setSettings] = useState<Settings | null>(null);
  // What the agent last answered with, so each panel can say it holds edits.
  const [savedSettings, setSavedSettings] = useState<Settings | null>(null);
  const [pending, setPending] = useState<PendingCredentials>({});
  // Bumped on every save, so each credential field starts over from what the
  // API now reports rather than from a Replace left open.
  const [saves, setSaves] = useState(0);
  // A page that could not load has nothing to show; a save that failed keeps
  // the form, and every edit in it, and says why in the save bar.
  const [loadErr, setLoadErr] = useState<ApiError | null>(null);
  const advertisingPoll = usePoll<AdvertisingReply>(ADVERTISING_PATH, 30_000);
  // The operator's edits; null shows what is saved.
  const [advertisingDraft, setAdvertisingDraft] = useState<AdvertisingDraft | null>(null);
  // A save's reply stands in for the poll it made stale until the refresh it
  // asked for lands, so the form does not flick back to the old values.
  const [advertisingSave, setAdvertisingSave] = useState<{
    advertising: Advertising;
    over: AdvertisingReply | null;
  } | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const action = useAction(advertisingPoll.refresh);
  // Stays until the next edit, so a failed rebuild request cannot fade unread.
  const [report, setReport] = useState<ReportLine[] | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const socialPoll = usePoll<SocialPostingReply>(SOCIAL_POSTING_PATH, 30_000);
  // The operator's edits; null shows what is saved.
  const [socialDraft, setSocialDraft] = useState<SocialPostingDraft | null>(null);
  // As with Advertising, a save's reply stands in for the poll it made stale.
  const [socialSave, setSocialSave] = useState<{ reply: SocialPostingReply; over: SocialPostingReply | null } | null>(
    null,
  );
  const [socialRefusal, setSocialRefusal] = useState<{ field: SocialPostingField; message: string } | null>(null);
  const savedSocial = socialSave && socialSave.over === socialPoll.data ? socialSave.reply : socialPoll.data;
  const social: SocialPostingForm | null = savedSocial
    ? (() => {
        const saved = fromSocialPosting(savedSocial.social_posting, savedSocial.choices);
        return { saved, draft: socialDraft ?? saved, choices: savedSocial.choices };
      })()
    : null;
  const socialDirty = social !== null && isSocialPostingDirty(social.draft, social.saved);
  const socialFields = useFieldErrors<SocialPostingField>(social ? socialPostingErrors(social.draft) : {});

  const loadSettings = useCallback(() => {
    setLoadErr(null);
    api<Settings>(SETTINGS_PATH)
      .then((loaded) => {
        setSettings(loaded);
        setSavedSettings(loaded);
      })
      .catch((e: unknown) => {
        captureError(e, { action: ACTIONS.settingsLoad, surface: SURFACES.settings });
        setLoadErr(toApiError(e));
      });
  }, []);

  useEffect(loadSettings, [loadSettings]);

  if (loadErr) return <ApiErrorBanner error={loadErr} onRetry={loadSettings} />;
  if (!settings || !savedSettings) {
    return (
      <p className="muted" role="status">
        Loading…
      </p>
    );
  }

  const exampleEmail = exampleContactEmail(platform.site_url);
  const savedAdvertising =
    advertisingSave && advertisingSave.over === advertisingPoll.data
      ? advertisingSave.advertising
      : advertisingPoll.data?.advertising;
  const advertising: AdvertisingForm | null = savedAdvertising
    ? { saved: fromAdvertising(savedAdvertising), draft: advertisingDraft ?? fromAdvertising(savedAdvertising) }
    : null;
  const advertisingDirty = advertising !== null && isAdvertisingDirty(advertising.draft, advertising.saved);

  const goToEmail = () => {
    const input = emailRef.current;
    if (!input) return;
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
  };

  const save = async () => {
    if (socialDirty && !socialFields.submit()) {
      setReport([
        { key: 'social', tone: 'fail', subject: 'Nothing saved.', text: 'Fix the fields marked in Social posting.' },
      ]);
      return;
    }
    const problem = advertising ? advertisingProblem(advertising.draft, exampleEmail) : null;
    if (advertising && problem) {
      setEmailError(problem);
      setReport([
        { key: 'blocked', tone: 'fail', subject: 'Nothing saved.', text: blockedSaveHint(advertising.draft) },
      ]);
      goToEmail();
      return;
    }
    const advertisingWrite = advertisingDirty ? advertising.draft : null;
    const socialWrite = socialDirty ? social.draft : null;
    setReport(null);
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
    const [settingsResult, advertisingResult, socialResult] = await Promise.allSettled([
      api<Settings>(SETTINGS_PATH, {
        method: 'PUT',
        body: JSON.stringify({ ...writable, llm: { ...writable.llm, ...pending } }),
      }),
      advertisingWrite
        ? api<AdvertisingSaveReply>(ADVERTISING_PATH, {
            method: 'PUT',
            body: JSON.stringify(advertisingSaveBody(advertisingWrite)),
          })
        : null,
      socialWrite
        ? api<SocialPostingReply>(SOCIAL_POSTING_PATH, {
            method: 'PUT',
            body: JSON.stringify(socialPostingSaveBody(socialWrite)),
          })
        : null,
    ]);

    const lines: ReportLine[] = [];
    if (settingsResult.status === 'fulfilled') {
      const next = settingsResult.value;
      setSettings(next);
      setSavedSettings(next);
      setPending({});
      setSaves((n) => n + 1);
      onSaved?.();
      track(EVENTS.settingsSaved, settingsSavedProps(next));
      lines.push({ key: 'settings', tone: 'ok', subject: 'Settings', text: 'saved.' });
    } else {
      captureError(settingsResult.reason, { action: ACTIONS.settingsSave, surface: SURFACES.settings });
      const message = describeApiError(toApiError(settingsResult.reason));
      lines.push({ key: 'settings', tone: 'fail', subject: 'Settings', text: `not saved: ${message}` });
    }

    if (advertisingResult.status === 'fulfilled' && advertisingResult.value) {
      const reply = advertisingResult.value;
      setAdvertisingSave({ advertising: reply.advertising, over: advertisingPoll.data });
      setAdvertisingDraft(null);
      setEmailError(null);
      advertisingPoll.refresh();
      track(EVENTS.advertisingSaved, {
        open_spaces: reply.advertising.open_spaces,
        contact_email_set: reply.advertising.contact_email !== null,
        status: reply.rebuild.dispatched ? 'rebuild_dispatched' : 'rebuild_failed',
      });
      lines.push({ key: 'advertising', subject: 'Advertising', ...advertisingReportLine(reply) });
    } else if (advertisingResult.status === 'rejected') {
      captureError(advertisingResult.reason, { action: ACTIONS.advertisingSave, surface: SURFACES.settings });
      const error = toApiError(advertisingResult.reason);
      const refusal = agentRefusalText(error);
      // A refused value is shown on the field it names; an outage is not the field's fault.
      if (error.kind === 'request') setEmailError(refusal);
      lines.push({ key: 'advertising', tone: 'fail', subject: 'Advertising', text: `not saved: ${refusal}` });
    }

    if (socialResult.status === 'fulfilled' && socialResult.value) {
      const reply = socialResult.value;
      setSocialSave({ reply, over: socialPoll.data });
      setSocialDraft(null);
      setSocialRefusal(null);
      socialPoll.refresh();
      track(EVENTS.socialPostingSaved, {
        post_types: reply.social_posting.post_types.length,
        categories: reply.social_posting.categories.length,
        daily_limit: reply.social_posting.daily_limit,
        min_gap_minutes: reply.social_posting.min_gap_minutes,
        hashtags: reply.social_posting.hashtags.length,
      });
      lines.push({ key: 'social', tone: 'ok', subject: 'Social posting', text: 'saved.' });
    } else if (socialResult.status === 'rejected') {
      captureError(socialResult.reason, { action: ACTIONS.socialPostingSave, surface: SURFACES.settings });
      const error = toApiError(socialResult.reason);
      const refusal = agentRefusalText(error);
      // A refused value is shown on the field it names; an outage is not the field's fault.
      setSocialRefusal(error.kind === 'request' ? socialPostingRefusal(refusal) : null);
      lines.push({ key: 'social', tone: 'fail', subject: 'Social posting', text: `not saved: ${refusal}` });
    }

    setReport(lines);
  };

  const llm = settings.llm ?? {};
  const engines = settings.engines;
  const credentials = settings.llm_credentials;
  const edit = (next: Settings) => {
    setReport(null);
    setSettings(next);
  };
  const setLlm = (next: LlmSettings) => edit({ ...settings, llm: { ...llm, ...next } });
  const unsaved = (panel: SettingsPanel) => isPanelDirty(panel, settings, savedSettings, pending);
  const articlesBlocker = autoArticlesBlocker(settings);
  const engine: ProseEngine = llm.prose_engine ?? 'claude';
  // The credential field each sign-in choice shows: the kind chosen, or on
  // Automatic the kind the engine signs in with now.
  const claudeAuth: AuthMode = shownAuth(llm.claude_auth, engines?.claude?.auth);
  const codexAuth: AuthMode = shownAuth(llm.codex_auth_mode, engines?.codex?.auth);
  // The engine the pipeline is about to use, and whether it can actually run.
  // This is the warning that was missing: the toggle said Claude, no token was
  // set anywhere, and every stage quietly ran on Gemini instead.
  const engineBroken = engineReady(engine, llm, credentials, engines) === false;
  const engineStatus = (panel: ProseEngine, auth: AuthMode) => (
    <ToneBadge
      value={engineBadge(panel, engine, engineReady(panel, llm, credentials, engines), engines?.[panel], auth)}
    />
  );
  const editAdvertising = (patch: Partial<AdvertisingDraft>) => {
    if (!advertising) return;
    const draft = { ...advertising.draft, ...patch };
    setReport(null);
    setAdvertisingDraft(draft);
    // Once a problem is shown, it follows the typing until it is fixed.
    if (emailError !== null) setEmailError(advertisingProblem(draft, exampleEmail));
  };
  const editSocial = (patch: Partial<SocialPostingDraft>) => {
    if (!social) return;
    setReport(null);
    setSocialRefusal(null);
    setSocialDraft({ ...social.draft, ...patch });
  };
  const socialError = (field: SocialPostingField) =>
    socialFields.shown(field) ?? (socialRefusal?.field === field ? socialRefusal.message : undefined);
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
        setReport(null);
        setPending(next);
      }}
    />
  );

  return (
    <div className="settings-form">
      <p className="settings-intro">
        AI engine keys, tokens and logins are shared by every site, and once saved they are never
        shown again: replace or clear them instead. Everything else here belongs to{' '}
        <strong>{platform.name}</strong>.
      </p>
      {engineBroken && (
        <div className="warn-banner" role="alert">
          <MissingCredential
            engine={engine}
            mode={engine === 'claude' ? llm.claude_auth : engine === 'codex' ? llm.codex_auth_mode : undefined}
          />
        </div>
      )}

      <Panel title="Article writing" unsaved={unsaved('writing')}>
        <p className="panel-help">
          The engine every stage that writes or judges the article runs on: topic scout, topic picker,
          researcher, keyword strategist, angle editor, outliner, writer, SEO reviewer, editor, approver
          and the image agent, which looks for a real photo on the web and picks one. Making a picture,
          for an article that no photo suits, always takes a Gemini key.
        </p>
        <div className="fields">
          <Field id="settings-prose-engine" label="Every article stage uses">
            {(control) => (
              <select
                {...control}
                className="select"
                value={engine}
                onChange={(e) => setLlm({ prose_engine: e.target.value as ProseEngine })}
              >
                <option value="claude">
                  Claude - best judgement and prose, on your Claude plan or an API key
                </option>
                <option value="codex">OpenAI Codex - on your ChatGPT plan or an OpenAI API key</option>
                <option value="gemini">Gemini - the engine that also makes pictures</option>
              </select>
            )}
          </Field>
        </div>
      </Panel>

      <DisclosurePanel
        title="Claude engine"
        defaultOpen={engine === 'claude'}
        unsaved={unsaved('claude')}
        status={engineStatus('claude', claudeAuth)}
      >
        <p className="panel-help">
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
        <ClaudeTokenPool
          rollbackRow={(rollback) => (
            <>
              {settings.claude_usage && (
                <ClaudeUsageRow
                  usage={settings.claude_usage}
                  rollback={rollback}
                  onChecked={(claude_usage) =>
                    setSettings((current) => (current ? { ...current, claude_usage } : current))
                  }
                />
              )}
            </>
          )}
        />
        <div className="fields">
          <Field id="settings-claude-auth" label="Sign in with">
            {(control) => (
              <select
                {...control}
                className="select"
                value={llm.claude_auth ?? ''}
                onChange={(e) => setLlm({ claude_auth: authFromChoice(e.target.value) })}
              >
                <option value="">Automatic - the subscription token if one is set, else an API key</option>
                <option value="subscription">Subscription token only - your Claude plan</option>
                <option value="api_key">API key only - billed per token</option>
              </select>
            )}
          </Field>
          {claudeAuth === 'subscription'
            ? credentialField('claude_token', 'Claude subscription token', 'Paste the token from claude setup-token')
            : credentialField('anthropic_api_key', 'Anthropic API key', 'Paste an API key from console.anthropic.com')}
          <Field id="settings-claude-model" label="Claude model">
            {(control) => (
              <input
                {...control}
                className="input"
                placeholder="claude-opus-5 (default)"
                value={llm.claude_model ?? ''}
                onChange={(e) => setLlm({ claude_model: e.target.value })}
              />
            )}
          </Field>
        </div>
      </DisclosurePanel>

      <DisclosurePanel
        title="OpenAI Codex engine"
        defaultOpen={engine === 'codex'}
        unsaved={unsaved('codex')}
        status={engineStatus('codex', codexAuth)}
      >
        <p className="panel-help">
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
        <div className="fields">
          <Field id="settings-codex-auth-mode" label="Sign in with">
            {(control) => (
              <select
                {...control}
                className="select"
                value={llm.codex_auth_mode ?? ''}
                onChange={(e) => setLlm({ codex_auth_mode: authFromChoice(e.target.value) })}
              >
                <option value="">Automatic - the subscription login if one is set, else an API key</option>
                <option value="subscription">Subscription login only - your ChatGPT plan</option>
                <option value="api_key">API key only - billed per token</option>
              </select>
            )}
          </Field>
          {codexAuth === 'subscription'
            ? credentialField(
                'codex_auth',
                'ChatGPT login (auth.json)',
                'Paste the contents of ~/.codex/auth.json',
                codexLoginProblem,
              )
            : credentialField('openai_api_key', 'OpenAI API key', 'Paste an API key from platform.openai.com')}
          <Field id="settings-codex-model" label="Codex model">
            {(control) => (
              <input
                {...control}
                className="input"
                placeholder="gpt-6.2-sol (default)"
                value={llm.codex_model ?? ''}
                onChange={(e) => setLlm({ codex_model: e.target.value })}
              />
            )}
          </Field>
        </div>
      </DisclosurePanel>

      <DisclosurePanel
        title="Gemini engine"
        defaultOpen={engine === 'gemini'}
        unsaved={unsaved('gemini')}
        status={engineStatus('gemini', 'api_key')}
      >
        <p className="panel-help">
          Makes the pictures: a hero, with the image model below, for an article no photo from the web
          suits, and the social cards for channel posts. Without a key those articles go out without a
          hero. Runs every article stage as well when the engine above says so. Goes through Google ADK,
          with Google Search grounding on the stages that verify facts. Where a GCP service account runs
          the agent (Vertex ADC) the key is optional. Values are stored in the platform database.
          <Readiness engine="gemini" readiness={engines?.gemini} />
        </p>
        <div className="fields">
          {credentialField('gemini_api_key', 'AI Studio API key', 'Paste a key from aistudio.google.com')}
          <Field id="settings-gemini-model" label="Default model">
            {(control) => (
              <input
                {...control}
                className="input"
                placeholder="gemini-2.5-flash (default)"
                value={llm.gemini_model ?? ''}
                onChange={(e) => setLlm({ gemini_model: e.target.value })}
              />
            )}
          </Field>
          <Field id="settings-image-model" label="Image model">
            {(control) => (
              <select
                {...control}
                className="select"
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
            )}
          </Field>
        </div>
      </DisclosurePanel>

      <Panel title="Pipeline" unsaved={unsaved('pipeline')}>
        <div className="fields">
          <Field id="settings-scout-interval" label="Autonomous topic scout">
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(settings.scout_interval_hours ?? 24)}
                onChange={(e) => edit({ ...settings, scout_interval_hours: Number(e.target.value) })}
              >
                <option value="0">off - only run manually from the Topics tab</option>
                <option value="6">every 6 hours</option>
                <option value="12">every 12 hours</option>
                <option value="24">daily</option>
                <option value="72">every 3 days</option>
                <option value="168">weekly</option>
              </select>
            )}
          </Field>
          <Field id="settings-publish-mode" label="Publish mode">
            {(control) => (
              <select
                {...control}
                className="select"
                value={settings.publish_mode}
                onChange={(e) => edit({ ...settings, publish_mode: e.target.value })}
              >
                <option value="approval">approval - human approves before publishing (recommended)</option>
                <option value="auto">auto - the approver agent publishes, or holds it for you</option>
                <option value="draft">draft - write the post as a draft, never dispatch</option>
              </select>
            )}
          </Field>
          <Field
            id="auto-articles-per-day"
            label="Automated articles per day"
            hint={
              <>
                {articlesBlocker && <strong>{articlesBlocker} </strong>}
                The topic picker chooses what to write, and the approver publishes each finished article or holds it for
                you. These articles stay off social channels.
              </>
            }
          >
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(settings.auto_articles_per_day ?? 0)}
                onChange={(e) => edit({ ...settings, auto_articles_per_day: Number(e.target.value) })}
              >
                <option value="0">off - you pick the topics yourself</option>
                {Array.from({ length: MAX_AUTO_ARTICLES_PER_DAY }, (_, i) => i + 1).map((count) => (
                  <option key={count} value={count}>
                    {count} a day
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field
            id={explainerRotationId}
            label="Evergreen explainers"
            hint="Applies to the automated articles."
          >
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(settings.explainer_rotation === true)}
                onChange={(e) => edit({ ...settings, explainer_rotation: e.target.value === 'true' })}
              >
                <option value="false">off - the topic picker chooses freely</option>
                <option value="true">on - an explainer after each preview</option>
              </select>
            )}
          </Field>
          <Field id="settings-max-revision-rounds" label="Max revision rounds">
            {(control) => (
              <input
                {...control}
                className="input num"
                type="number"
                min={0}
                max={5}
                value={settings.max_revision_rounds}
                onChange={(e) => edit({ ...settings, max_revision_rounds: Number(e.target.value) })}
              />
            )}
          </Field>
          <Field id="max-assembly-rewrite-rounds" label="Max assembly rewrite rounds">
            {(control) => (
              <input
                {...control}
                className="input num"
                type="number"
                min={0}
                max={5}
                value={settings.max_assembly_rewrite_rounds}
                onChange={(e) => edit({ ...settings, max_assembly_rewrite_rounds: Number(e.target.value) })}
              />
            )}
          </Field>
          <Field id="settings-worker-enabled" label="Worker enabled">
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(settings.worker_enabled)}
                onChange={(e) => edit({ ...settings, worker_enabled: e.target.value === 'true' })}
              >
                <option value="true">yes - pipeline runs</option>
                <option value="false">no - pause all article stages</option>
              </select>
            )}
          </Field>
        </div>
      </Panel>

      <AdvertisingPanel
        form={advertising}
        error={advertisingPoll.error}
        unsaved={advertisingDirty}
        emailError={emailError}
        exampleEmail={exampleEmail}
        emailRef={emailRef}
        onEdit={editAdvertising}
        onEmailBlur={(draft) => setEmailError(advertisingProblem(draft, exampleEmail))}
        onRetry={advertisingPoll.refresh}
      />

      <DisclosurePanel
        title="Distribution"
        unsaved={unsaved('distribution') || socialDirty}
        status={<ToneBadge value={distributionBadge(settings.distribution_enabled ?? false)} />}
      >
        <p className="panel-help">
          Social posting for published articles. Channels, their tokens and their queues are on the
          Channels tab; these are the defaults a new queue item is created with. First comment keeps
          the link out of the caption and needs an image we may upload; in body earns the link
          preview card but spends the network's monthly body-link budget. A network's own setting
          wins over the default.
        </p>
        <div className="fields">
          <Field id="distribution-enabled" label="Distribution enabled">
            {(control) => (
              <select
                {...control}
                className="select"
                value={String(settings.distribution_enabled ?? false)}
                onChange={(e) => edit({ ...settings, distribution_enabled: e.target.value === 'true' })}
              >
                <option value="true">yes - queue published articles for every connected channel</option>
                <option value="false">no - queue nothing and post nothing</option>
              </select>
            )}
          </Field>
          <PlacementField
            id="distribution_link_placement"
            label="Default link placement"
            value={settings.distribution_link_placement}
            onChange={(v) => edit({ ...settings, distribution_link_placement: v })}
          />
          {networkPlacementKeys(settings).map((key) => (
            <PlacementField
              key={key}
              id={key}
              label={`${providerLabel(key.replace(/_link_placement$/, ''))} link placement`}
              value={settings[key]}
              onChange={(v) => edit({ ...settings, [key]: v })}
            />
          ))}
        </div>
        <SocialPostingSection
          siteName={platform.name}
          awaitsGamblingRules={postingAwaitsGamblingRules(platform)}
          form={social}
          error={socialPoll.error}
          unsaved={socialDirty}
          fieldError={socialError}
          onEdit={editSocial}
          onTouch={socialFields.touch}
          onRetry={socialPoll.refresh}
        />
      </DisclosurePanel>

      <DisclosurePanel
        title="Model per agent"
        unsaved={unsaved('models')}
        status={<span className="sum-meta">{overrideSummary(settings.models)}</span>}
      >
        <p className="panel-help">
          Empty = the engine defaults above. Model ids route the engine too: claude-* runs on Claude,
          gpt-* (and o3-style or codex-* ids) on OpenAI Codex, and anything else on Gemini - so you
          can put any single agent on any engine here, signed in the way that engine is set to above.
        </p>
        <div className="fields">
          {AGENTS.map((agent) => (
            <Field key={agent} id={`settings-model-${agent}`} label={AGENT_LABELS[agent]}>
              {(control) => (
                <input
                  {...control}
                  className="input"
                  placeholder="(default)"
                  value={settings.models?.[agent] ?? ''}
                  onChange={(e) => {
                    const models = { ...(settings.models ?? {}) };
                    if (e.target.value) models[agent] = e.target.value;
                    else delete models[agent];
                    edit({ ...settings, models });
                  }}
                />
              )}
            </Field>
          ))}
        </div>
      </DisclosurePanel>

      <div className="savebar">
        <div className="savebar-row">
          <BusyButton
            busy={action.busy === 'save'}
            busyLabel="Saving…"
            onClick={() => void action.runExclusive('save', save)}
          >
            Save settings
          </BusyButton>
          {advertisingDirty && (
            <span className="savebar-note">Saving Advertising rebuilds the live {platform.name} site.</span>
          )}
        </div>
        <div role="status">
          {report && (
            <ul className="report" aria-label="Save result">
              {report.map((line) => (
                <li key={line.key} className={line.tone}>
                  <span className="g" aria-hidden="true">
                    {REPORT_GLYPH[line.tone]}
                  </span>
                  <span>
                    <b>{line.subject}</b> {line.text}
                    {line.key === 'blocked' && (
                      <>
                        {' '}
                        <button type="button" className="linkish" onClick={goToEmail}>
                          Go to the contact email
                        </button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** The site's contact email and what its open offer spaces show, loaded on their own. */
function AdvertisingPanel({
  form,
  error,
  unsaved,
  emailError,
  exampleEmail,
  emailRef,
  onEdit,
  onEmailBlur,
  onRetry,
}: {
  form: AdvertisingForm | null;
  error: ApiError | null;
  unsaved: boolean;
  emailError: string | null;
  exampleEmail: string;
  emailRef: RefObject<HTMLInputElement | null>;
  onEdit: (patch: Partial<AdvertisingDraft>) => void;
  onEmailBlur: (draft: AdvertisingDraft) => void;
  onRetry: () => void;
}) {
  return (
    <Panel title="Advertising" unsaved={unsaved}>
      {error && (
        <div className="panel-error">
          <ApiErrorBanner error={error} onRetry={onRetry} />
        </div>
      )}
      {!form && !error && (
        <p className="muted panel-loading" role="status">
          Loading…
        </p>
      )}
      {form && (
        <div className="fields">
          <Field id="settings-contact-email" label="Contact email" error={emailError ?? undefined}>
            {(control) => (
              <input
                {...control}
                ref={emailRef}
                className="input"
                type="email"
                autoComplete="off"
                spellCheck={false}
                placeholder={exampleEmail}
                value={form.draft.contact_email}
                onChange={(e) => onEdit({ contact_email: e.target.value })}
                onBlur={() => onEmailBlur(form.draft)}
              />
            )}
          </Field>
          <Field id="settings-open-spaces" label="Open offer spaces">
            {(control) => (
              <select
                {...control}
                className="select"
                value={form.draft.open_spaces}
                onChange={(e) => {
                  if (isOpenSpaces(e.target.value)) onEdit({ open_spaces: e.target.value });
                }}
              >
                {OPEN_SPACES.map((mode) => (
                  <option key={mode} value={mode}>
                    {OPEN_SPACES_LABELS[mode]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      )}
    </Panel>
  );
}

/** What, when and how the site posts to its channels, loaded and saved on its own route. */
function SocialPostingSection({
  siteName,
  awaitsGamblingRules,
  form,
  error,
  unsaved,
  fieldError,
  onEdit,
  onTouch,
  onRetry,
}: {
  siteName: string;
  awaitsGamblingRules: boolean;
  form: SocialPostingForm | null;
  error: ApiError | null;
  unsaved: boolean;
  fieldError: (field: SocialPostingField) => string | undefined;
  onEdit: (patch: Partial<SocialPostingDraft>) => void;
  onTouch: (field: SocialPostingField) => void;
  onRetry: () => void;
}) {
  const ids = {
    postTypes: useId(),
    categories: useId(),
    hours: useId(),
    timeZone: useId(),
    dailyLimit: useId(),
    gap: useId(),
    voice: useId(),
    hashtags: useId(),
    networks: useId(),
  };
  return (
    <section className="social-posting" aria-labelledby={`${ids.postTypes}-heading`}>
      <h3 className="sub-h social-posting-h" id={`${ids.postTypes}-heading`}>
        Social posting <UnsavedBadge unsaved={unsaved} />
      </h3>
      {awaitsGamblingRules && (
        <p className="panel-help">
          Posting for {siteName} stays off until its gambling rules for social posts are added. Voice notes do not
          replace those rules.
        </p>
      )}
      {error && (
        <div className="panel-error">
          <ApiErrorBanner error={error} onRetry={onRetry} />
        </div>
      )}
      {!form && !error && (
        <p className="muted panel-loading" role="status">
          Loading…
        </p>
      )}
      {form && (
        <div className="fields">
          <ChoiceGroup
            id={ids.postTypes}
            legend="Post types"
            choices={form.choices.post_types}
            label={postTypeLabel}
            selected={form.draft.post_types}
            error={fieldError('post_types')}
            onChange={(post_types) => onEdit({ post_types })}
          />
          <ChoiceGroup
            id={ids.categories}
            legend="Categories"
            choices={form.choices.categories}
            selected={form.draft.categories}
            error={fieldError('categories')}
            onChange={(categories) => onEdit({ categories })}
          />
          <div className="fields-row">
            <FieldGroup id={ids.hours} legend="Posting hours" error={fieldError('start_hour') ?? fieldError('end_hour')}>
              <div className="hours-row">
                <select
                  className="select"
                  aria-label="Posting starts"
                  value={form.draft.start_hour}
                  onChange={(e) => onEdit({ start_hour: Number(e.target.value) })}
                  onBlur={() => onTouch('start_hour')}
                >
                  {START_HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </select>
                <span className="to" aria-hidden="true">
                  to
                </span>
                <select
                  className="select"
                  aria-label="Posting ends"
                  value={form.draft.end_hour}
                  onChange={(e) => onEdit({ end_hour: Number(e.target.value) })}
                  onBlur={() => onTouch('start_hour')}
                >
                  {END_HOURS.map((hour) => (
                    <option key={hour} value={hour}>
                      {hourLabel(hour)}
                    </option>
                  ))}
                </select>
              </div>
            </FieldGroup>
            <Field id={ids.timeZone} label="Time zone" error={fieldError('time_zone')}>
              {(control) => (
                <input
                  {...control}
                  className="input"
                  autoComplete="off"
                  spellCheck={false}
                  value={form.draft.time_zone}
                  onChange={(e) => onEdit({ time_zone: e.target.value })}
                  onBlur={() => onTouch('time_zone')}
                />
              )}
            </Field>
          </div>
          <div className="fields-row">
            <Field id={ids.dailyLimit} label="Daily limit per account" hint="1 to 24" error={fieldError('daily_limit')}>
              {(control) => (
                <div className="unit-row">
                  <input
                    {...control}
                    className="input num"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={24}
                    value={form.draft.daily_limit}
                    onChange={(e) => onEdit({ daily_limit: e.target.value })}
                    onBlur={() => onTouch('daily_limit')}
                  />
                  <span className="unit">posts</span>
                </div>
              )}
            </Field>
            <Field id={ids.gap} label="Minimum gap between posts" hint="0 to 720" error={fieldError('min_gap_minutes')}>
              {(control) => (
                <div className="unit-row">
                  <input
                    {...control}
                    className="input num"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={720}
                    value={form.draft.min_gap_minutes}
                    onChange={(e) => onEdit({ min_gap_minutes: e.target.value })}
                    onBlur={() => onTouch('min_gap_minutes')}
                  />
                  <span className="unit">minutes</span>
                </div>
              )}
            </Field>
          </div>
          <Field
            id={ids.voice}
            label={
              <>
                Voice notes{' '}
                <span className={form.draft.voice_notes.trim().length > VOICE_NOTES_MAX_CHARS ? 'count over' : 'count'}>
                  {form.draft.voice_notes.trim().length} / {VOICE_NOTES_MAX_CHARS}
                </span>
              </>
            }
            error={fieldError('voice_notes')}
          >
            {(control) => (
              <textarea
                {...control}
                className="textarea compact"
                placeholder="How captions for this site should sound"
                value={form.draft.voice_notes}
                onChange={(e) => onEdit({ voice_notes: e.target.value })}
                onBlur={() => onTouch('voice_notes')}
              />
            )}
          </Field>
          <Field id={ids.hashtags} label="Hashtags" hint="Up to 30, separated by spaces" error={fieldError('hashtags')}>
            {(control) => (
              <input
                {...control}
                className="input"
                autoComplete="off"
                spellCheck={false}
                placeholder="#hashtag"
                value={form.draft.hashtags}
                onChange={(e) => onEdit({ hashtags: e.target.value })}
                onBlur={() => onTouch('hashtags')}
              />
            )}
          </Field>
          <ChoiceGroup
            id={ids.networks}
            legend="Add hashtags on"
            choices={form.choices.networks}
            selected={form.draft.hashtag_networks}
            label={providerLabel}
            error={fieldError('hashtag_networks')}
            onChange={(hashtag_networks) => onEdit({ hashtag_networks })}
          />
        </div>
      )}
    </section>
  );
}

/** A grid of checkboxes under one legend, kept in the order the choices are offered. */
function ChoiceGroup({
  id,
  legend,
  choices,
  selected,
  label = (choice) => choice,
  error,
  onChange,
}: {
  id: string;
  legend: string;
  choices: readonly string[];
  selected: readonly string[];
  label?: (choice: string) => string;
  error?: string;
  onChange: (next: string[]) => void;
}) {
  return (
    <FieldGroup id={id} legend={legend} error={error}>
      <div className="check-grid">
        {choices.map((choice) => (
          <label key={choice} className="placement-option compact">
            <input
              type="checkbox"
              checked={selected.includes(choice)}
              onChange={(e) => onChange(toggleChoice(selected, choice, e.target.checked, choices))}
            />
            <span>{label(choice)}</span>
          </label>
        ))}
      </div>
    </FieldGroup>
  );
}

function PlacementField({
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
    <Field id={id} label={label}>
      {(control) => (
        <select
          {...control}
          className="select"
          value={value ?? 'first_comment'}
          onChange={(e) => onChange(e.target.value as LinkPlacement)}
        >
          <option value="first_comment">first comment - no link in the caption (recommended)</option>
          <option value="in_body">in body - link preview card, spends body-link budget</option>
        </select>
      )}
    </Field>
  );
}

/**
 * The Claude subscription token's usage and hold, with "Check usage now". A
 * check replaces only the usage, so edits on the page that are not saved yet
 * stay as they are.
 *
 * With the token pool shown, `rollback` labels it as the rollback in use while
 * the site runs on it (rotation off, or no pool to rotate across), or standing
 * by. The row is otherwise the same in both, so the rollback's usage stays in view.
 */
function ClaudeUsageRow({
  usage,
  rollback,
  onChecked,
}: {
  usage: ClaudeUsage;
  rollback: RollbackState | null;
  onChecked: (usage: ClaudeUsage) => void;
}) {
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
      setCheckErr(describeApiError(toApiError(e)));
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="usage-row">
      {rollback && <ToneBadge value={rollbackBadge(rollback)} />}
      <span role="status" className={usage.hold_until ? 'usage-line held' : 'usage-line'}>
        {claudeUsageLine(usage, clock)}
      </span>
      <BusyButton className="btn secondary" busy={checking} busyLabel="Checking…" onClick={check}>
        Check usage now
      </BusyButton>
      {checkErr && (
        <span role="alert" className="usage-error">
          Not checked: {checkErr}
        </span>
      )}
      {note && <p className="usage-note">{note}</p>}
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
      <span className="ready">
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
        longer downgrade themselves - a silent fallback is how a run ends up on{' '}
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
  const input = (control: FieldControlProps) => (
    <input
      {...control}
      className="input"
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder={placeholder}
      value={pending ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
    />
  );

  // With no input to label, the row itself carries the field's id and hint.
  let render: (control: FieldControlProps) => ReactNode;
  let hint: string | undefined;
  if (savedHere && pending === '') {
    render = (control) => (
      <div className="cred-row" id={control.id} aria-describedby={control['aria-describedby']}>
        <span className="badge amber">Cleared for every site when you save</span>
        <button
          type="button"
          className="btn ghost"
          aria-label={`Keep the saved ${label}`}
          onClick={() => onChange(undefined)}
        >
          Undo
        </button>
      </div>
    );
  } else if (savedHere && !replacing) {
    render = (control) => (
      <div className="cred-row" id={control.id} aria-describedby={control['aria-describedby']}>
        <span className="badge green">Saved</span>
        <button
          type="button"
          className="btn secondary"
          aria-label={`Replace the saved ${label}`}
          onClick={() => setReplacing(true)}
        >
          Replace
        </button>
        <button
          type="button"
          className="btn ghost"
          aria-label={`Clear the saved ${label}`}
          onClick={() => onChange('')}
        >
          Clear
        </button>
      </div>
    );
  } else if (savedHere) {
    render = (control) => (
      <div className="cred-row">
        {input(control)}
        <button
          type="button"
          className="btn ghost"
          aria-label={`Cancel replacing the saved ${label}`}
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
    render = (control) => <div className="cred-row">{input(control)}</div>;
    if (status?.source) hint = `Not saved here: using ${envName} from the agent's environment.`;
  }

  return (
    <Field
      id={id}
      label={
        <>
          {label} <span className="opt">(all sites)</span>
        </>
      }
      hint={hint}
      error={problem ?? undefined}
    >
      {render}
    </Field>
  );
}
