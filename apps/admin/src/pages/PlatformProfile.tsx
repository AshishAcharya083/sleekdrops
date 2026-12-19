import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ACTIONS, EVENTS, SURFACES, captureError, track } from '../analytics';
import type { PlatformProfile, ProfileForm, ProfileVersion, ProfileVersionList } from '../api';
import {
  AGENT_GOALS,
  api,
  authorProblem,
  conflictMessage,
  findEdition,
  fmtTime,
  getProfileAuthor,
  isProfileDirty,
  MAX_AUTHOR_LENGTH,
  profileChanges,
  profileSaveBody,
  profileToForm,
  setProfileAuthor,
} from '../api';
import { ApiError, describeApiError, toApiError } from '../api-error';
import { ApiErrorBanner, BusyButton, DisclosurePanel, Field, Panel } from '../components';
import { usePlatform } from '../hooks';

/**
 * The selected platform's profile: the brand text, rules, goals and scout
 * queries its prompts are built from, plus each edition's queries and
 * compliance footer. Every save is a new version signed by the operator, and a
 * save made against a version someone else has since replaced is refused
 * rather than silently overwriting their edit.
 */
export function PlatformProfileEditor() {
  const platform = usePlatform();
  const [current, setCurrent] = useState<PlatformProfile | null>(null);
  const [versions, setVersions] = useState<ProfileVersion[]>([]);
  const [form, setForm] = useState<ProfileForm | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [author, setAuthor] = useState(getProfileAuthor());
  const [authorTouched, setAuthorTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    Promise.all([
      api<PlatformProfile>('/api/platform/profile'),
      api<ProfileVersionList>('/api/platform/profile/versions'),
    ])
      .then(([profile, history]) => {
        setCurrent(profile);
        setForm(profileToForm(profile.profile));
        setVersions(history.versions);
        setConflict(null);
        setSaveError(null);
      })
      .catch((e: unknown) => {
        captureError(e, { action: ACTIONS.platformProfileLoad, surface: SURFACES.settings });
        setLoadError(toApiError(e));
      });
  }, []);

  useEffect(load, [load]);

  const editionName = useCallback(
    (id: string) => findEdition(platform, id)?.name ?? id,
    [platform],
  );

  // Each version against the one before it, so the history says what moved.
  const history = useMemo(
    () =>
      versions.map((v, i) => ({
        ...v,
        changes: profileChanges(versions[i + 1]?.profile ?? null, v.profile, editionName),
      })),
    [versions, editionName],
  );

  if (!current || !form) {
    return (
      <Panel title="Platform profile">
        {loadError ? (
          <div className="panel-error">
            <ApiErrorBanner error={loadError} onRetry={load} />
          </div>
        ) : (
          <p className="muted panel-loading" role="status">
            Loading…
          </p>
        )}
      </Panel>
    );
  }

  const dirty = isProfileDirty(form, current.profile);
  const authorError = authorProblem(author);
  const canSave = dirty && !saving && authorError === null && conflict === null;

  const update = (patch: Partial<ProfileForm>) => {
    setNotice(null);
    setForm({ ...form, ...patch });
  };
  const updateEdition = (id: string, patch: Partial<ProfileForm['editions'][number]>) =>
    update({ editions: form.editions.map((e) => (e.id === id ? { ...e, ...patch } : e)) });

  const save = async () => {
    setAuthorTouched(true);
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    const body = profileSaveBody(current.version, author, form);
    try {
      const saved = await api<PlatformProfile>('/api/platform/profile', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      setProfileAuthor(author);
      setCurrent(saved);
      setForm(profileToForm(saved.profile));
      track(EVENTS.platformProfileSaved, {
        platform_id: platform.id,
        version: saved.version,
        count: profileChanges(current.profile, saved.profile).length,
      });
      setNotice(`Saved as version ${saved.version}.`);
      api<ProfileVersionList>('/api/platform/profile/versions')
        .then((h) => setVersions(h.versions))
        .catch((e: unknown) => captureError(e, { action: ACTIONS.platformProfileHistoryLoad, surface: SURFACES.settings }));
    } catch (e) {
      captureError(e, { action: ACTIONS.platformProfileSave, surface: SURFACES.settings });
      const error = toApiError(e);
      if (error.status === 409) {
        const latest = Number(error.body.current_version);
        setConflict(conflictMessage(Number.isFinite(latest) ? latest : null));
      } else {
        setSaveError(describeApiError(error));
      }
    } finally {
      setSaving(false);
    }
  };

  const restore = (v: ProfileVersion) => {
    setForm(profileToForm(v.profile));
    setNotice(
      `Version ${v.version} is in the form. Save to make it current - that adds a new version rather than rewriting history.`,
    );
  };

  const savedAt = fmtTime(current.created_at);
  const editionFields = (edition: ProfileForm['editions'][number]) => (
    <div className="fields">
      <Field
        id={`pp-ed-queries-${edition.id}`}
        label={
          <>
            Scout queries <span className="opt">ONE PER LINE</span>
          </>
        }
      >
        {(control) => (
          <textarea
            {...control}
            className="textarea compact mono-input"
            value={edition.scout_queries}
            onChange={(e) => updateEdition(edition.id, { scout_queries: e.target.value })}
          />
        )}
      </Field>
      <Field
        id={`pp-ed-footer-${edition.id}`}
        label="Compliance footer"
        hint="Markdown the assembler appends to every article in this edition - the model never writes it. Empty for no footer."
      >
        {(control) => (
          <textarea
            {...control}
            className="textarea compact"
            value={edition.compliance_footer}
            onChange={(e) => updateEdition(edition.id, { compliance_footer: e.target.value })}
          />
        )}
      </Field>
    </div>
  );

  return (
    <DisclosurePanel
      title={`Platform profile - ${platform.name}`}
      unsaved={dirty}
      status={
        <span className="sum-meta">
          Version {current.version} · {current.author} · {savedAt}
        </span>
      }
    >
      <p className="panel-help">
        What the agents are told about {platform.name}. Version {current.version}, saved by{' '}
        <strong>{current.author}</strong> on {savedAt}. Categories, post types, article layouts,
        monetisation, blocked links and topics, and where it publishes are set in code and are not
        edited here.
      </p>

      <h3 className="sub-h">Brand and audience</h3>
      <div className="fields">
        <Field id="pp-brand" label="Brand text" hint={`The paragraph every prompt opens with: who ${platform.name} is.`}>
          {(control) => (
            <textarea
              {...control}
              className="textarea"
              value={form.brand_text}
              onChange={(e) => update({ brand_text: e.target.value })}
            />
          )}
        </Field>
        <Field id="pp-audience" label="Audience">
          {(control) => (
            <textarea
              {...control}
              className="textarea compact"
              value={form.audience}
              onChange={(e) => update({ audience: e.target.value })}
            />
          )}
        </Field>
        <Field id="pp-rules" label="Editorial rules">
          {(control) => (
            <textarea
              {...control}
              className="textarea tall"
              value={form.editorial_rules}
              onChange={(e) => update({ editorial_rules: e.target.value })}
            />
          )}
        </Field>
        <Field
          id="pp-queries"
          label={
            <>
              Scout queries <span className="opt">ONE PER LINE</span>
            </>
          }
          hint="Searched for every edition, before that edition's own queries below."
        >
          {(control) => (
            <textarea
              {...control}
              className="textarea mono-input"
              value={form.scout_queries}
              onChange={(e) => update({ scout_queries: e.target.value })}
            />
          )}
        </Field>
      </div>

      <h3 className="sub-h">Agent goals</h3>
      <p className="panel-help">One goal per agent, added to that agent's prompt. Leave a goal empty for none.</p>
      <div className="fields">
        {AGENT_GOALS.map(({ id, label }) => (
          <Field key={id} id={`pp-goal-${id}`} label={label}>
            {(control) => (
              <textarea
                {...control}
                className="textarea compact"
                value={form.agent_goals[id]}
                onChange={(e) => update({ agent_goals: { ...form.agent_goals, [id]: e.target.value } })}
              />
            )}
          </Field>
        ))}
      </div>

      {form.editions.map((edition) => {
        const info = findEdition(platform, edition.id);
        return (
          <Fragment key={edition.id}>
            <h3 className="sub-h">Edition - {info?.name ?? edition.id}</h3>
            {info && (
              <p className="panel-help">
                {info.time_zone} · {info.locale} · {info.currency ?? 'no currency amounts'}
              </p>
            )}
            {editionFields(edition)}
          </Fragment>
        );
      })}

      <div className="author-row">
        <Field
          id="pp-author"
          label={
            <>
              Your name <span className="req">REQUIRED</span>
            </>
          }
          error={authorTouched && authorError ? authorError : undefined}
        >
          {(control) => (
            <input
              {...control}
              className={`input${authorTouched && authorError ? ' invalid' : ''}`}
              maxLength={MAX_AUTHOR_LENGTH}
              placeholder="Recorded with the version you save"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              onBlur={() => setAuthorTouched(true)}
            />
          )}
        </Field>
        <div className="row">
          <BusyButton busy={saving} busyLabel="Saving…" disabled={!canSave} onClick={save}>
            Save new version
          </BusyButton>
          {dirty && (
            <button
              type="button"
              className="btn ghost"
              disabled={saving}
              onClick={() => {
                setForm(profileToForm(current.profile));
                setNotice(null);
              }}
            >
              Discard changes
            </button>
          )}
          {!dirty && !notice && <span className="muted">No unsaved changes.</span>}
          {notice && (
            <span className="notice-ok" role="status">
              {notice}
            </span>
          )}
        </div>
        {saveError && (
          <div className="error-banner" role="alert">
            <span className="banner-text">{saveError}</span>
          </div>
        )}
        {conflict && (
          <div className="warn-banner" role="alert">
            <span className="banner-text">{conflict}</span>
            <button type="button" className="btn secondary" onClick={load}>
              Load the latest version
            </button>
          </div>
        )}
      </div>

      <h3 className="sub-h">Version history</h3>
      <ol className="versions" aria-label="Profile version history">
        {history.map((v) => (
          <li key={v.version}>
            <span className="v">
              v{v.version}
              {v.version === current.version && <span className="badge green">current</span>}
            </span>
            <span className="who">
              {v.author} <span>· {fmtTime(v.created_at)}</span>
              <span className="what">{v.changes.length > 0 ? v.changes.join(', ') : 'No changes'}</span>
            </span>
            {v.version !== current.version && (
              <button
                type="button"
                className="btn secondary"
                aria-label={`Load into form - version ${v.version}`}
                disabled={saving}
                onClick={() => restore(v)}
              >
                Load into form
              </button>
            )}
          </li>
        ))}
        {history.length === 0 && (
          <li>
            <span className="empty">No saved versions yet.</span>
          </li>
        )}
      </ol>
    </DisclosurePanel>
  );
}
