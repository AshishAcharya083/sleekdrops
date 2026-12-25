import { useState } from 'react';
import { ACTIONS, EVENTS, LIVE_LINK_TARGETS, SURFACES, track, type ErrorAction } from '../analytics';
import {
  api,
  apiUpload,
  findEdition,
  PUBLISHED_PATH,
  publishedHeroPath,
  publishedPostPath,
  siteArticleUrl,
  type PublishedDeleteReply,
  type PublishedList,
  type PublishedPost,
  type RebuildResult,
} from '../api';
import { describeApiError } from '../api-error';
import {
  ApiErrorBanner,
  Badge,
  BusyButton,
  ConfirmDialog,
  Drawer,
  EditionEvent,
  EmptyState,
  Notice,
  ScrollTable,
  StaleNote,
} from '../components';
import { HeroImageField } from '../HeroImageField';
import { useAction, usePlatform, usePoll } from '../hooks';
import { deletedNotice, HERO_CHANGES, heroNotice, type HeroChange, type PublishedNotice } from '../published';

/**
 * Published - the live site's content (the Supabase posts table). Deleting a
 * row removes it there and fires the content-updated dispatch, so the next
 * site build no longer includes the page (orphaned pipeline-authored affiliate
 * links are cleaned up with it).
 */
export function Published() {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<PublishedList>(PUBLISHED_PATH, 30_000);
  const deletion = useAction(refresh);
  const [notice, setNotice] = useState<PublishedNotice | null>(null);
  const [heroFor, setHeroFor] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PublishedPost | null>(null);
  const posts = data?.posts ?? [];
  const editing = posts.find((p) => p.slug === heroFor) ?? null;
  const stale = data !== null && error !== null;

  const openDelete = (post: PublishedPost) => {
    deletion.clearError();
    setDeleting(post);
  };

  const remove = async (post: PublishedPost) => {
    setNotice(null);
    const done = await deletion.run(
      post.slug,
      () => api<PublishedDeleteReply>(publishedPostPath(post.slug), { method: 'DELETE' }),
      {
        action: ACTIONS.publishedPostDelete,
        event: EVENTS.publishedPostDeleted,
        props: (res) => ({
          slug: post.slug,
          category: post.category,
          post_type: post.post_type,
          removed_links: res.removedLinks.length,
          status: res.dispatched ? 'rebuild_dispatched' : 'rebuild_failed',
        }),
        context: { slug: post.slug, surface: SURFACES.published },
      },
    );
    if (!done) return;
    setNotice(deletedNotice(post.slug, done.result));
    setDeleting(null);
  };

  return (
    <div className="published">
      <ApiErrorBanner error={error} onRetry={refresh} />
      {notice && (
        <Notice tone={notice.tone}>
          {notice.lead}
          <span className="mono">{notice.slug}</span>
          {notice.outcome}
        </Notice>
      )}

      {!data && !error && <EmptyState status="loading" />}

      {!data && error && (
        <EmptyState status="failed">
          <p className="muted">The published posts could not be loaded. Nothing here has changed.</p>
        </EmptyState>
      )}

      {data && posts.length === 0 && <EmptyState status="empty" title={`No ${platform.name} posts published yet`} />}

      {posts.length > 0 && (
        <>
          <ScrollTable label="Published posts" stack>
            <table className={stale ? 'stale' : undefined}>
              <thead>
                <tr>
                  <th>Hero</th>
                  <th>Title / slug</th>
                  <th>Category</th>
                  <th>Type</th>
                  <th>Edition / event</th>
                  <th>Author</th>
                  <th>Published</th>
                  <th>Status</th>
                  <th>
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {posts.map((p) => (
                  <tr key={p.slug}>
                    <td className="stack-media" data-label="Hero">
                      {p.hero_image ? (
                        <img className="hero-thumb" src={p.hero_image} alt="" loading="lazy" />
                      ) : (
                        <span className="hero-thumb empty" aria-hidden="true">
                          <ImageIcon />
                        </span>
                      )}
                    </td>
                    <td className="stack-lead" data-label="Title / slug">
                      <span className="post-title">{p.title}</span>
                      <span className="post-slug">
                        <PostLink url={siteArticleUrl(platform, p.slug, p.edition_id)} slug={p.slug} />
                      </span>
                    </td>
                    <td data-label="Category">{p.category}</td>
                    <td data-label="Type">{p.post_type}</td>
                    <td data-label="Edition / event">
                      {(p.edition_id !== null || p.event_starts_at !== null) && (
                        <EditionEvent
                          editionId={p.edition_id}
                          edition={findEdition(platform, p.edition_id)}
                          eventStartsAt={p.event_starts_at}
                        />
                      )}
                    </td>
                    <td data-label="Author">{p.author}</td>
                    <td className="muted pub-date" data-label="Published">
                      {p.pub_date}
                    </td>
                    <td data-label="Status">
                      <Badge value={p.status} />
                    </td>
                    <td className="stack-actions" data-label="Actions">
                      <div className="acts">
                        <button
                          className="btn secondary small"
                          disabled={deletion.busy === p.slug}
                          onClick={() => setHeroFor(p.slug)}
                          aria-label={`${p.hero_image ? 'Change' : 'Add'} hero image for ${p.title}`}
                        >
                          <ImageIcon />
                          {p.hero_image ? 'Change hero' : 'Add hero'}
                        </button>
                        <BusyButton
                          className="btn danger small"
                          busy={deletion.busy === p.slug}
                          busyLabel="Deleting…"
                          onClick={() => openDelete(p)}
                          aria-label={`Delete ${p.title}`}
                        >
                          Delete
                        </BusyButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          <StaleNote stale={stale} />
        </>
      )}

      {editing && (
        <PostHeroDrawer
          post={editing}
          onClose={() => setHeroFor(null)}
          onDone={refresh}
          onSaved={setNotice}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="Delete this post from the site?"
          busy={deletion.busy !== null}
          onCancel={() => setDeleting(null)}
          actions={
            <>
              <button className="btn secondary" onClick={() => setDeleting(null)} disabled={deletion.busy !== null}>
                Keep it
              </button>
              <BusyButton
                className="btn danger"
                busy={deletion.busy === deleting.slug}
                busyLabel="Deleting…"
                onClick={() => void remove(deleting)}
              >
                Delete
              </BusyButton>
            </>
          }
        >
          <p className="confirm-topic">
            {deleting.title} <span className="mono muted confirm-slug">({deleting.slug})</span>
          </p>
          <p className="muted">This removes it from Supabase - the next build drops the page.</p>
          <ApiErrorBanner error={deletion.error} />
        </ConfirmDialog>
      )}
    </div>
  );
}

/** The line image glyph on the hero button and the empty hero tile; decoration only. */
function ImageIcon() {
  return (
    <svg className="line-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="m4 17 5-5 4 4 2.5-2.5L20 18" />
      <circle cx="15.5" cy="9.5" r="1.5" />
    </svg>
  );
}

function PostLink({ url, slug }: { url: string | null; slug: string }) {
  if (!url) return <>{slug}</>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={() => track(EVENTS.liveLinkOpened, { target: LIVE_LINK_TARGETS.siteArticle, slug, surface: SURFACES.published })}
    >
      <span className="slug-text">{slug}</span>
      {'\u2060'}
      <span className="ext" aria-hidden="true">
        ↗
      </span>
      <span className="sr"> (opens the live post in a new tab)</span>
    </a>
  );
}

const HERO_BUSY_STATUS: Record<HeroChange, string | null> = {
  attached: 'uploading…',
  alt_saved: 'saving alt text…',
  removed: null,
};

const HERO_ERROR_ACTION: Record<HeroChange, ErrorAction> = {
  attached: ACTIONS.heroImageAttach,
  alt_saved: ACTIONS.heroAltSave,
  removed: ACTIONS.heroImageRemove,
};

const HERO_EVENT_ACTION: Record<HeroChange, string> = {
  attached: 'hero_image_attached',
  alt_saved: 'hero_alt_saved',
  removed: 'hero_image_removed',
};

/**
 * Hero image for a post that is already live. This edits the post row itself
 * rather than a pipeline article, which is the only way to re-image the older
 * posts - most of what is on the site was written before the agent platform and
 * has no article behind it. Saving fires a site rebuild.
 */
function PostHeroDrawer({
  post,
  onClose,
  onDone,
  onSaved,
}: {
  post: PublishedPost;
  onClose: () => void;
  onDone: () => void;
  onSaved: (notice: PublishedNotice) => void;
}) {
  const action = useAction(onDone);
  const [alt, setAlt] = useState(post.hero_alt ?? '');
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const busyChange = HERO_CHANGES.find((kind) => kind === action.busy) ?? null;
  const busy = busyChange !== null;

  const change = async (kind: HeroChange, request: () => Promise<RebuildResult>) => {
    const done = await action.run(kind, request, {
      action: HERO_ERROR_ACTION[kind],
      event: EVENTS.publishedHeroUpdated,
      props: (res) => ({
        action: HERO_EVENT_ACTION[kind],
        slug: post.slug,
        category: post.category,
        post_type: post.post_type,
        status: res.dispatched ? 'rebuild_dispatched' : 'rebuild_failed',
      }),
      context: { slug: post.slug, surface: SURFACES.published },
    });
    if (!done) return;
    onSaved(heroNotice(kind, post.slug, done.result));
    onClose();
  };

  /** Attach a file, or (file omitted) re-label the hero already there. */
  const save = (file: File | null) =>
    change(file ? 'attached' : 'alt_saved', () =>
      apiUpload<RebuildResult>(publishedHeroPath(post.slug), { file, fields: { alt: alt.trim() } }),
    );

  const remove = () =>
    change('removed', () => api<RebuildResult>(publishedHeroPath(post.slug), { method: 'DELETE' }));

  const openRemove = () => {
    action.clearError();
    setConfirmingRemove(true);
  };

  const cancelRemove = () => {
    action.clearError();
    setConfirmingRemove(false);
  };

  const altChanged = post.hero_image !== null && alt.trim() !== (post.hero_alt ?? '');

  return (
    <>
      <Drawer
        title={post.title}
        busy={busy || confirmingRemove}
        onClose={onClose}
        footer={
          <div className="action-group push-end">
            <button className="btn secondary" onClick={onClose} disabled={busy}>
              Close
            </button>
            {altChanged && (
              <BusyButton busy={busyChange === 'alt_saved'} busyLabel="Saving…" disabled={busy} onClick={() => void save(null)}>
                Save alt text
              </BusyButton>
            )}
          </div>
        }
      >
        <div className="row">
          <Badge value={post.status} />
          <span className="muted mono">{post.slug}</span>
        </div>
        <h3 className="sec-label">Hero image</h3>
        <HeroImageField
          label={null}
          url={post.hero_image}
          alt={alt}
          busy={busy}
          status={busyChange ? HERO_BUSY_STATUS[busyChange] : null}
          error={action.error && !confirmingRemove ? describeApiError(action.error) : null}
          onPick={(file) => void save(file)}
          onRemove={openRemove}
          onAltChange={setAlt}
          hint="Saved straight onto the live post and pushed out with a site rebuild (~90s). Works for posts written before the agent platform, which have no pipeline article behind them."
        />
      </Drawer>

      {confirmingRemove && (
        <ConfirmDialog
          title="Remove the hero image?"
          busy={busy}
          onCancel={cancelRemove}
          actions={
            <>
              <button className="btn secondary" onClick={cancelRemove} disabled={busy}>
                Keep it
              </button>
              <BusyButton
                className="btn danger"
                busy={busyChange === 'removed'}
                busyLabel="Removing…"
                onClick={() => void remove()}
              >
                Remove image
              </BusyButton>
            </>
          }
        >
          <p className="confirm-topic">{post.title}</p>
          <p className="muted">The page falls back to its cover fill.</p>
          <ApiErrorBanner error={action.error} />
        </ConfirmDialog>
      )}
    </>
  );
}
