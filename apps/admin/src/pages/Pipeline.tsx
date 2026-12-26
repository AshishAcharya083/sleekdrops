import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ACTIONS, EVENTS, SURFACES, captureError, track, type ErrorAction } from '../analytics';
import type {
  ArticleApproval,
  ArticleDetail,
  ArticleList,
  ArticleSummary,
  EditorialAngle,
  KeywordPlan,
  ResearchDetail,
  Session,
  StructureShape,
  TestStageResult,
} from '../api';
import {
  api,
  apiUpload,
  duration,
  elapsedSeconds,
  fmtCost,
  fmtSeconds,
  fmtTime,
  groupAttempts,
  isLeaseLapsed,
  isEventExpired,
  isRetryableRun,
  isTestableStage,
  offersEnabled,
  outOfDateStages,
  OUT_OF_DATE_LABEL,
  readTestStageResult,
  retryBlockedReason,
  REVIEW_STALE_BANNER,
  REVIEW_STALE_REASON,
  sessionBudgetSeconds,
  sessionStage,
  stageBudgetLine,
  stageBudgetSeconds,
  STAGE_LABELS,
  STAGE_ORDER,
  stagesKeptBy,
  stagesRegeneratedBy,
  stoppedSession,
  timedOutSentence,
  untestableStageHint,
} from '../api';
import { toApiError, type ApiError } from '../api-error';
import { goPath } from '../betting-links';
import {
  ApiErrorBanner,
  Badge,
  ConfirmDialog,
  Drawer,
  Elapsed,
  ExpiredBadge,
  OutOfDateBadge,
  ScrollTable,
  ToneBadge,
} from '../components';
import { dailyPlanNote } from '../daily-plan';
import { failureBadge, failureNote, RUN_AGAIN_BY_ITSELF } from '../failure';
import { primaryAction, type PrimaryAction } from '../primary-action';
import { sentBackNote, WRITE_LANE_STAGES } from '../send-back';
import { HeroImageField } from '../HeroImageField';
import { usePlatform, usePoll } from '../hooks';
import { Offers } from './Offers';

/** The article routes the detail panel posts to, and the failure action each reports. */
type ArticleActionPath = 'cancel' | 'approve-publish' | 'republish' | 'retry-stage' | 'rerun-all';

const ARTICLE_ERROR_ACTIONS: Record<ArticleActionPath, ErrorAction> = {
  cancel: ACTIONS.articleCancel,
  'approve-publish': ACTIONS.articlePublishApprove,
  republish: ACTIONS.articleRepublish,
  'retry-stage': ACTIONS.stageRetry,
  'rerun-all': ACTIONS.articleRerun,
};

const LANES: Array<{ title: string; stages: string[] }> = [
  { title: 'Research & Brief', stages: ['research', 'keyword', 'angle', 'outline'] },
  { title: 'Write & Optimize', stages: [...WRITE_LANE_STAGES] },
  { title: 'Assemble & Publish', stages: ['assemble', 'image', 'approve', 'publish'] },
  { title: 'Done', stages: ['done'] },
];

export function Pipeline({
  openArticleId,
  onOpened,
}: {
  /** A run the operator picked on another tab - the stuck surface links here. */
  openArticleId?: string | null;
  onOpened?: () => void;
} = {}) {
  const platform = usePlatform();
  const { data, error, refresh } = usePoll<ArticleList>('/api/articles');
  const [openId, setOpenId] = useState<string | null>(openArticleId ?? null);
  // The offer screens take over the tab rather than stacking a second overlay
  // on the article panel: the coverage table needs the width, and the card it
  // belongs to is the context column beside it.
  const [offersFor, setOffersFor] = useState<string | null>(null);
  const articles = data?.articles ?? [];
  const planNote = data?.daily_plan ? dailyPlanNote(data.daily_plan, fmtTime) : null;
  const boardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openArticleId) return;
    setOpenId(openArticleId);
    onOpened?.();
    // Consumed once: the request is a navigation, not a piece of panel state.
  }, [openArticleId]); // eslint-disable-line react-hooks/exhaustive-deps

  // No board-level error banner over the offer screens: they poll their own
  // endpoint and say so in the panel, with the Retry that actually retries it.
  // Two copies of the same failure sentence is noise, and only one of them is
  // actionable.
  if (offersFor) {
    return <Offers articleId={offersFor} onClose={() => setOffersFor(null)} onChanged={refresh} />;
  }

  return (
    <>
      <ApiErrorBanner error={error} />
      {planNote && (
        <div className={planNote.tone === 'warn' ? 'warn-banner' : 'info-banner'} role="status">
          {planNote.text}
        </div>
      )}
      <div className="board" ref={boardRef} tabIndex={-1} role="region" aria-label="Pipeline board">
        {LANES.map((lane, index) => {
          const items = articles.filter((a) => lane.stages.includes(a.stage));
          const headingId = `pipeline-lane-${index}`;
          return (
            <section className="lane" key={lane.title} aria-labelledby={headingId}>
              <h2 className="lane-h" id={headingId}>
                {lane.title} <span className="lane-count">{items.length}</span>
              </h2>
              {items.length === 0 ? (
                <p className="lane-empty">empty</p>
              ) : (
                <ul className="lane-list">
                  {items.map((a) => (
                    <li key={a.id}>
                      <LaneCard
                        article={a}
                        maxRewriteRounds={data?.max_assembly_rewrite_rounds}
                        onOpen={() => setOpenId(a.id)}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
      {openId && (
        <ArticlePanel
          id={openId}
          summary={articles.find((a) => a.id === openId) ?? null}
          onClose={() => setOpenId(null)}
          onChanged={refresh}
          onOpenOffers={offersEnabled(platform) ? () => setOffersFor(openId) : null}
          returnFocus={() =>
            boardRef.current?.querySelector<HTMLElement>(`[data-article-id="${CSS.escape(openId)}"]`) ??
            boardRef.current
          }
        />
      )}
    </>
  );
}

/** One article on the board: a button that opens its panel. */
function LaneCard({
  article,
  maxRewriteRounds,
  onOpen,
}: {
  article: ArticleSummary;
  maxRewriteRounds: number | undefined;
  onOpen: () => void;
}) {
  const sentBack = sentBackNote(article, maxRewriteRounds);
  const heldFor = article.status === 'waiting_approval' ? article.approval_reason : null;
  const reason = article.error ?? sentBack?.reason ?? heldFor;
  return (
    <button type="button" className="cardlet" data-article-id={article.id} onClick={onOpen}>
      {article.title}
      <span className="cardlet-meta">
        {/* A Done card's stage and status are both 'done': one badge says it. */}
        {article.stage !== article.status && <Badge value={article.stage} />}
        <Badge value={article.status} />
        <FailureBadge article={article} />
        {sentBack && <ToneBadge value={{ tone: 'amber', label: sentBack.badge }} />}
        {isEventExpired(article.event_starts_at) && <ExpiredBadge />}
        {article.seo_score && <ToneBadge value={{ tone: 'neutral', label: `SEO ${article.seo_score}` }} />}
        {article.hero_image_url && <ToneBadge value={{ tone: 'violet', label: 'hero' }} />}
      </span>
      {reason && <span className="cardlet-reason">{reason.slice(0, 120)}</span>}
    </button>
  );
}

/**
 * Whether a failed card needs a person or just another run, at a glance. Shows
 * nothing at all on a card that has not failed, or on one that failed before
 * the pipeline classified its failures.
 */
function FailureBadge({
  article,
}: {
  article: Pick<ArticleSummary, 'status' | 'failure_class' | 'stage_attempts'>;
}) {
  const badge = failureBadge(article);
  return badge && <ToneBadge value={badge} />;
}


/**
 * The same verdict spelled out above the error message, where an operator who
 * has opened the card is deciding what to do about it. The hover on the badge
 * is not discoverable enough to carry this on its own.
 */
function FailureExplainer({
  article,
}: {
  article: Pick<ArticleSummary, 'status' | 'failure_class' | 'stage_attempts'>;
}) {
  const note = failureNote(article);
  if (!note) return null;
  return (
    <>
      <strong>
        {article.failure_class} failure, {article.stage_attempts}{' '}
        {article.stage_attempts === 1 ? 'attempt' : 'attempts'} - {note.label}
      </strong>
      <span className="fail-why">{note.title}</span>
    </>
  );
}

/** One of the panel's three groups - Run, Draft, Brief - opened by an ink rule. */
function PanelGroup({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className="ap-group" aria-labelledby={headingId}>
      <h3 className="ap-group-h" id={headingId}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A labelled section inside a group, with an optional control at the end of its heading. */
function PanelSection({
  heading,
  action,
  className,
  children,
}: {
  heading: ReactNode;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section className={className ? `ap-sec ${className}` : 'ap-sec'}>
      <h4 className="ap-sec-h">
        {heading}
        {action}
      </h4>
      {children}
    </section>
  );
}

/**
 * The axes a review can carry. The first five are what the reviewer grades
 * today; the rest are the pre-rebuild axes, kept so an article reviewed before
 * the change still explains its own badges.
 */
const DIMENSION_HELP: Record<string, string> = {
  evidence: 'Specifics traceable to the dossier, sourced by name and dated where recency matters.',
  position: 'Does the piece argue something and pay for it - a named loser, cons that cost the buyer.',
  structure: 'Fit to the structure shape it was commissioned in, rather than the house skeleton.',
  citability: 'What a generative engine can lift: extractable answers, named entities, FAQ, recency.',
  links: 'The /go/ affiliate contract and the placement rules.',
  seo: 'Retired axis: keyword placement, headings, intent match, depth.',
  geo: 'Retired axis: extractable answers, named sources, entities, FAQ schema.',
  voice: 'Retired axis: reads as a person. Now measured by the anti-slop scan alone.',
  eeat: 'Retired axis: methodology, evidence, honest trade-offs.',
};

/**
 * The axes in DIMENSION_HELP order, current set first. JSONB does not preserve
 * key order, so a review read back out of the column arrives sorted by key
 * length; the reading order is restored here.
 */
function orderedDimensions(dimensions: Record<string, number>): Array<[string, number]> {
  const rank = (name: string): number => {
    const at = Object.keys(DIMENSION_HELP).indexOf(name);
    return at === -1 ? Object.keys(DIMENSION_HELP).length : at;
  };
  return Object.entries(dimensions).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The counts worth showing, in the order an operator reads them. */
const EVIDENCE_COUNTS: Array<[string, string]> = [
  ['primaryFacts', 'primary facts'],
  ['expertFacts', 'expert facts'],
  ['ownerFacts', 'owner facts'],
  ['aggregatorFacts', 'aggregator facts'],
  ['untieredFacts', 'untiered facts'],
  ['testedClaims', 'tested claims'],
  ['attributedOwnerComplaints', 'attributed owner complaints'],
  ['aggregateFaultRates', 'aggregate fault rates'],
  ['failureModes', 'failure modes'],
  ['groundedExclusions', 'sourced buyer exclusions'],
  ['datedPriceObservations', 'dated prices'],
  ['products', 'products'],
];

/**
 * The evidence density this piece was written from, as the deterministic gate
 * measured it. A dossier that does not clear the bar never reaches the writer
 * - the research stage stops the article and the shortfall is on the error
 * banner above - so what this panel answers is the other question: an article
 * that reads thin, and what its evidence actually looked like.
 *
 * The shortfall table renders whatever verdict the stored dossier carries; it
 * is the panel's job to show the document, not to assume it passed.
 */
function EvidenceSection({ research }: { research: ResearchDetail }) {
  const gate = research.sufficiency;
  if (!gate) return null;
  return (
    <PanelSection
      heading={
        <>
          Evidence{' '}
          <ToneBadge value={gate.pass ? { tone: 'green', label: 'sufficient' } : { tone: 'red', label: 'too thin' }} />
        </>
      }
    >
      <div className="ap-card">
        <div className="ap-chips">
          {EVIDENCE_COUNTS.filter(([key]) => gate.counts[key] !== undefined).map(([key, label]) => (
            <ToneBadge key={key} value={{ tone: 'neutral', label: `${label}: ${gate.counts[key]}` }} />
          ))}
        </div>
        <p className="note">
          Deterministic gate, run in code at the end of research. Checked {fmtTime(gate.checkedAt)}.
          A {gate.postType} clears it by carrying attributed owner complaints, failure modes and
          dated prices - the material a spec sheet cannot supply. A piece that came up short failed
          at research instead, with the thin strata named on its error.
        </p>
      </div>
      {gate.shortfalls.length > 0 && (
        <ScrollTable label="Evidence strata that came up short">
          <table>
            <thead>
              <tr>
                <th>Stratum</th>
                <th>Missing</th>
                <th>Where it comes from</th>
              </tr>
            </thead>
            <tbody>
              {gate.shortfalls.map((s) => (
                <tr key={s.label}>
                  <td className="mono">{s.stratum}</td>
                  <td>
                    {s.label}{' '}
                    <span className="ap-short">
                      {s.have}/{s.need}
                    </span>
                  </td>
                  <td className="muted">{s.fix}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollTable>
      )}
    </PanelSection>
  );
}

/**
 * What the piece is built to win, and why. Shown above the review because it
 * is the thing the review scores against: a low SEO dimension usually means
 * the draft drifted off this plan rather than that the plan was wrong.
 */
function KeywordPlanSection({ plan }: { plan: KeywordPlan }) {
  const [open, setOpen] = useState(false);
  const chips: Array<[string, string]> = [
    ['intent', plan.intent],
    ['difficulty', plan.difficulty],
    ['zero-click', plan.zeroClickRisk],
    ['format', plan.winningFormat],
    ['target', `${plan.wordCountTarget} words`],
  ];
  return (
    <PanelSection
      heading="Keyword plan"
      action={
        <button className="btn secondary small push" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'hide' : 'show'} detail
        </button>
      }
    >
      <div className="ap-card">
        <p className="ap-kw">{plan.primaryKeyword}</p>
        <div className="ap-chips">
          {chips
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <ToneBadge key={label} value={{ tone: 'neutral', label: `${label}: ${value}` }} />
            ))}
        </div>
        <p className="note">{plan.rationale}</p>
        {open && (
          <>
            <PlanList label="Gaps we're exploiting" items={plan.contentGaps} />
            <PlanList label="People Also Ask" items={plan.paaQuestions} />
            <PlanList label="Entities to name (GEO)" items={plan.entities} />
            <PlanList label="Secondary keywords" items={plan.secondaryKeywords} />
            <PlanList label="SERP features" items={plan.serpFeatures} />
            {plan.snippetTarget?.question && (
              <>
                <h5>Snippet target ({plan.snippetTarget.format})</h5>
                <p>
                  <strong>{plan.snippetTarget.question}</strong>
                  <br />
                  <span className="muted">{plan.snippetTarget.answer}</span>
                </p>
              </>
            )}
            <PlanList
              label="Top results to beat"
              items={(plan.competitors ?? []).map((c) => `${c.url} — ${c.format}: ${c.angle}`)}
            />
            <PlanList
              label="Candidates rejected"
              items={(plan.rejected ?? []).map((r) => `${r.keyword} — ${r.reason}`)}
            />
          </>
        )}
      </div>
    </PanelSection>
  );
}

/**
 * What the piece argues, decided before it was outlined. This sits between the
 * keyword plan and the review because it is the record both are judged
 * against: a draft that covers the topic and takes no position is the defect
 * this stage exists to catch, and the thesis here is what an operator reads
 * the draft back against.
 *
 * "No defensible take" is shown as loudly as a thesis, not hidden. It is a
 * real outcome - the evidence supported no position - and an operator seeing
 * it knows the piece is competing on completeness rather than on a claim.
 */
function EditorialAngleSection({ angle }: { angle: EditorialAngle }) {
  const gain = angle.informationGain ?? [];
  return (
    <PanelSection
      heading={
        <>
          Editorial angle{' '}
          <ToneBadge
            value={
              angle.defensible
                ? { tone: 'green', label: 'has a take' }
                : { tone: 'amber', label: 'no defensible take' }
            }
          />
        </>
      }
    >
      <div className="ap-card">
        <p className="lede">{angle.thesis || '(no thesis recorded)'}</p>
        <div className="ap-chips">
          <ToneBadge value={{ tone: 'neutral', label: `shape: ${angle.shape}` }} />
          <ToneBadge value={{ tone: 'neutral', label: `beat: ${angle.byline}` }} />
          <ToneBadge
            value={{
              tone: 'neutral',
              label: `${gain.length} claim${gain.length === 1 ? '' : 's'} the top results miss`,
            }}
          />
        </div>
        {angle.reader && (
          <p className="note">
            <strong>Written for:</strong> {angle.reader}
          </p>
        )}
        <p className="note">
          {angle.defensible ? (
            <>
              <strong>The take:</strong> {angle.contrarianTake}
            </>
          ) : (
            <>
              <strong>Why there is no take:</strong> {angle.weakness}. The writer was told not
              to invent one and to compete on evidence instead.
            </>
          )}
        </p>
        {gain.length > 0 && (
          <>
            <h5>What this piece says that the top results don't</h5>
            <ul>
              {gain.map((g, i) => (
                <li key={i}>
                  {g.claim}
                  {g.absentFrom && <span className="muted"> - absent from {g.absentFrom}</span>}
                  {g.evidence && (
                    <>
                      <br />
                      <span className="muted">Evidence: {g.evidence}</span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {angle.shapeRationale && <p className="note">Shape: {angle.shapeRationale}</p>}
        {angle.bylineRationale && <p className="note">Beat: {angle.bylineRationale}</p>}
      </div>
    </PanelSection>
  );
}

/**
 * Which silhouette the piece was built to. Small on purpose: the operator
 * question this answers is "why does this one not look like the last one", and
 * the running order plus where the shape came from answers it.
 */
function StructureShapeSection({ shape }: { shape: StructureShape }) {
  const { passages, words } = shape.passageBudget;
  return (
    <PanelSection heading="Structure">
      <div className="ap-card">
        <div className="ap-chips">
          <ToneBadge value={{ tone: 'neutral', label: shape.name }} />
          <ToneBadge
            value={{
              tone: 'neutral',
              label: `${passages} extractable answer${passages === 1 ? '' : 's'} · ${words.min}-${words.max} words`,
            }}
          />
          <ToneBadge value={{ tone: 'neutral', label: `FAQ: ${shape.faq}` }} />
          {shape.selectedBy && <ToneBadge value={{ tone: 'neutral', label: `from the ${shape.selectedBy}` }} />}
        </div>
        <p className="note keep-lines">
          <strong>Opening:</strong> {shape.openingStyle}
        </p>
        <ul>
          {shape.sections.map((section) => (
            <li key={section.kind}>
              {section.label}
              <span className="muted">
                {' '}
                - {section.slot}
                {section.required ? '' : ', optional'}
                {section.repeats ? ', repeats' : ''}
                {section.carriesAnswer ? ', extractable answer' : ''}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </PanelSection>
  );
}

function PlanList({ label, items }: { label: string; items: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <>
      <h5>{label}</h5>
      <ul>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </>
  );
}

/** What the approver decided about the finished page, and every change it made to it. */
function ApprovalSection({ approval, waiting }: { approval: ArticleApproval; waiting: boolean }) {
  return (
    <PanelSection
      heading={
        <>
          Approval{' '}
          <ToneBadge
            value={
              approval.decision === 'approved'
                ? { tone: 'green', label: 'approved' }
                : { tone: 'amber', label: waiting ? 'held for you' : 'was held' }
            }
          />
        </>
      }
    >
      <div className="ap-card">
        <p>{approval.summary}</p>
        <PlanList label={waiting ? 'To settle before it goes out' : 'What it was held for'} items={approval.reasons} />
        {approval.edits.map((edit, i) => (
          <p className="ap-issue" key={i}>
            <ToneBadge
              value={{ tone: 'neutral', label: `${edit.after === '' ? 'cut from' : 'shortened in'} the ${edit.field}` }}
            />{' '}
            {edit.before}
            {edit.after !== '' && <span className="fix">Now: {edit.after}</span>}
          </p>
        ))}
        <p className="note">Decided {fmtTime(approval.decidedAt)}</p>
      </div>
    </PanelSection>
  );
}

/** The SEO reviewer's verdict on the current draft. */
function SeoReviewSection({
  review,
  outOfDate,
}: {
  review: NonNullable<ArticleDetail['article']['seo_review']>;
  outOfDate: boolean;
}) {
  return (
    <PanelSection
      heading={
        <>
          SEO review — {review.score}/100 {outOfDate && <OutOfDateBadge />}
        </>
      }
    >
      <div className="ap-card">
        {review.dimensions && (
          <div className="ap-chips">
            {orderedDimensions(review.dimensions).map(([name, value]) => (
              <ToneBadge
                key={name}
                value={{
                  tone: value >= 80 ? 'green' : value >= 60 ? 'amber' : 'red',
                  label: `${name} ${value}`,
                  title: DIMENSION_HELP[name] ?? name,
                }}
              />
            ))}
          </div>
        )}
        {review.competitorDelta && (
          <p className="note">
            Versus the top {review.competitorDelta.comparedWith.length} captured result(s):{' '}
            <strong>{review.competitorDelta.verdict}</strong>.{' '}
            {review.competitorDelta.additions.length === 0
              ? 'Nothing this piece carries that they do not.'
              : review.competitorDelta.additions.map((a) => a.claim).join(' · ')}
          </p>
        )}
        {review.claimAudit && (
          <p className="note">
            Claim audit: {review.claimAudit.unsupported} of {review.claimAudit.checked} specific(s) are
            not carried by the dossier.{' '}
            {review.claimAudit.unsupported > 0
              ? 'Each one blocks a pass on its own.'
              : 'Every figure in the draft traces back to the research.'}
          </p>
        )}
        {review.slop && (
          <p className="note">
            Anti-slop scan: {review.slop.score}/100 over {review.slop.words} words,{' '}
            {review.slop.findings} finding(s). Run in code before the reviewer saw the draft — banned
            vocabulary blocks a pass on its own.
          </p>
        )}
        <p>{review.summary}</p>
        {(review.issues ?? []).map((issue, i) => (
          <p className="ap-issue" key={i}>
            <Badge value={issue.severity} /> {issue.issue}
            <span className="fix">Fix: {issue.fix}</span>
          </p>
        ))}
      </div>
    </PanelSection>
  );
}

function ArticlePanel({
  id,
  summary,
  onClose,
  onChanged,
  onOpenOffers,
  returnFocus,
}: {
  id: string;
  /** The board's row for this article, so the drawer is named before its detail loads. */
  summary: ArticleSummary | null;
  onClose: () => void;
  onChanged: () => void;
  /** Null on a platform with no monetisation: it has no offers to review. */
  onOpenOffers: (() => void) | null;
  /** Where focus goes on close when the control that opened the panel is gone. */
  returnFocus: () => HTMLElement | null;
}) {
  const [detail, setDetail] = useState<ArticleDetail | null>(null);
  // Classified, so a refused action names its own cause: the agent's sentence
  // on a 409, the token field on a 401, the server logs on a 5xx.
  const [err, setErr] = useState<ApiError | null>(null);
  const [showDraft, setShowDraft] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [feedbackSent, setFeedbackSent] = useState(false);
  /** The action currently in flight, so its own control can say so. */
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestStageResult | null>(null);
  const feedbackId = useId();

  const load = () => {
    api<ArticleDetail>(`/api/articles/${id}`)
      .then(setDetail)
      .catch((e: unknown) => {
        captureError(e, { action: ACTIONS.articleLoad, article_id: id, surface: SURFACES.pipeline });
        setErr(toApiError(e));
      });
  };
  // The panel polls as well as the board behind it: a cancel lands on the row
  // asynchronously (the stage is stopped by the reaper, not by the request),
  // and a retry moves the article through stages while the panel is open.
  useEffect(() => {
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const article = detail?.article;

  const action = async (
    path: ArticleActionPath,
    body?: Record<string, unknown>,
    props?: Record<string, unknown>,
  ) => {
    const name = path.replace(/-/g, '_');
    setBusy(name);
    setErr(null);
    try {
      await api(`/api/articles/${id}/${path}`, {
        method: 'POST',
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      track(EVENTS.articleActioned, {
        action: name,
        article_id: id,
        stage: article?.stage,
        status: article?.status,
        attempt: article?.attempt,
        ...props,
      });
      load();
      onChanged();
    } catch (e) {
      captureError(e, { action: ARTICLE_ERROR_ACTIONS[path], article_id: id, surface: SURFACES.pipeline });
      setErr(toApiError(e));
    } finally {
      setBusy(null);
    }
  };

  /**
   * One stage, in isolation. Synchronous and slow - the agent runs the model
   * call before it answers - so the control stays disabled and named while it
   * is out, and the result lands in its own panel rather than in the article.
   */
  const testStage = async (stage: string) => {
    setTesting(stage);
    setErr(null);
    setTestResult(null);
    try {
      const res = await api<unknown>(`/api/articles/${id}/test-stage`, {
        method: 'POST',
        body: JSON.stringify({ stage }),
      });
      // A body this panel cannot read is still the output of a call that was
      // billed, so it is shown raw rather than swallowed.
      setTestResult(readTestStageResult(res) ?? { stage, output: res });
      track(EVENTS.articleActioned, {
        action: 'test_stage',
        article_id: id,
        stage,
        status: article?.status,
      });
    } catch (e) {
      captureError(e, { action: ACTIONS.stageTest, article_id: id, stage, surface: SURFACES.pipeline });
      setErr(toApiError(e));
    } finally {
      setTesting(null);
    }
  };

  const sendFeedback = async () => {
    if (!feedback.trim()) return;
    try {
      await api(`/api/articles/${id}/feedback`, {
        method: 'POST',
        body: JSON.stringify({ feedback: feedback.trim() }),
      });
      track(EVENTS.articleFeedbackSubmitted, {
        article_id: id,
        feedback_length: feedback.trim().length,
        stage: detail?.article.stage,
      });
      setFeedback('');
      setFeedbackSent(true);
      setTimeout(() => setFeedbackSent(false), 4000);
      load();
      onChanged();
    } catch (e) {
      captureError(e, { action: ACTIONS.articleFeedbackSend, article_id: id, surface: SURFACES.pipeline });
      setErr(toApiError(e));
    }
  };

  const sessions = detail?.sessions ?? [];
  /**
   * The agent answers this itself, and its answer is the one its retry guards
   * and its publisher are written against, so a stage it has re-passed stops
   * being labelled here at the same moment it stops being blocked there. The
   * local derivation stands in for an agent that does not send it.
   */
  const outOfDate = detail?.outOfDateStages
    ? new Set(detail.outOfDateStages)
    : article
      ? outOfDateStages(article, sessions)
      : new Set<string>();
  /**
   * The session the budget stopped, which is what the detail block quotes.
   * Pipeline runs only: an isolated test can hit the same budget, and a run
   * that wrote nothing must never be what the stop card, the stage it names
   * or the scrubbed detail below it describe.
   */
  const timedOutSession = stoppedSession(sessions);
  const stoppedStage = (timedOutSession && sessionStage(timedOutSession)) ?? article?.stage ?? null;
  const budgetSeconds = stageBudgetSeconds(stoppedStage, detail?.budgets ?? null);
  /**
   * Whether the retry engine would take this run at all. A live claim is the
   * one thing it refuses outright; a claim nothing is renewing is the stalled
   * run this panel exists to recover, and it is accepted.
   */
  const leaseLapsed = isLeaseLapsed(article?.lease_expires_at);
  const retryable = article ? isRetryableRun(article.status, leaseLapsed) : false;
  /** Blocked publishing, and the agent's own sentence for it when it sends one. */
  const reviewStale = Boolean(article?.review_stale ?? detail?.reviewStale);
  const reviewStaleReason = detail?.reviewStaleReason ?? REVIEW_STALE_REASON;

  const controls = article
    ? runControls({
        article,
        retryable,
        leaseLapsed,
        reviewStale,
        reviewStaleReason,
        busy,
        testing,
        onRetry: (stage) => setConfirming({ kind: 'retry', stage }),
        onRerunAll: () => setConfirming({ kind: 'rerun' }),
        onTest: (stage) => void testStage(stage),
        onCancel: () => void action('cancel'),
        onApprove: () => void action('approve-publish'),
        onRepublish: () => void action('republish'),
      })
    : null;
  const primary = article ? primaryAction(article.status, article.stage) : null;
  const awaitingApproval = article?.status === 'waiting_approval';
  const approval = article?.approval && <ApprovalSection approval={article.approval} waiting={awaitingApproval} />;
  const primaryControl = controls && primary && controls[primary].button ? controls[primary] : null;

  return (
    <>
      <Drawer
        size="wide"
        title={article?.title ?? summary?.title ?? 'Article'}
        intro={article ? <RunStrip article={article} /> : undefined}
        // A confirmation over the panel takes Escape for itself.
        busy={confirming !== null}
        onClose={onClose}
        returnFocus={returnFocus}
        footer={primaryControl ? <PrimaryFooter control={primaryControl} /> : undefined}
      >
        <ApiErrorBanner error={err} />
        {!detail || !article ? (
          // An error has already said what went wrong above; a skeleton under
          // it would claim the run is still arriving.
          err ? null : <RunDetailSkeleton />
        ) : (
          <>
            <PanelGroup title="Run">
              {reviewStale && (
                <div className="warn-banner" role="status">
                  {REVIEW_STALE_BANNER}
                </div>
              )}

              {/* What the operator is being asked to settle comes before the
                  controls that answer it; afterwards it belongs with the draft. */}
              {awaitingApproval && approval}

              {article.status === 'timed_out' ? (
                <div className="stop-card">
                  <div className="stop-h">
                    <strong>
                      <span aria-hidden="true">⏱</span> Timed out
                    </strong>
                    <span className="muted mono">{stoppedStage ?? '—'}</span>
                  </div>
                  <p className="oneline">
                    {timedOutSentence(budgetSeconds, {
                      error: timedOutSession?.error ?? article.error,
                    })}{' '}
                    {RUN_AGAIN_BY_ITSELF}
                  </p>
                  <BudgetLine budgetSeconds={budgetSeconds} />
                  {/* Already scrubbed by the agent, and rendered exactly as it
                      arrived: it names the stage and the last call it made. */}
                  {(timedOutSession?.error ?? article.error) && (
                    <pre>{timedOutSession?.error ?? article.error}</pre>
                  )}
                </div>
              ) : (
                // The budget is on the run detail whatever state it is in - the
                // stop card carries it when the budget is what ended the run.
                article.error && (
                  // pre-wrap because the evidence gate's message is a list: which
                  // stratum came up short, and where that evidence is gathered.
                  // Collapsed to one line it is unreadable at exactly the moment
                  // an operator needs to read it.
                  <div className="fail-card">
                    <FailureExplainer article={article} />
                    {article.error}
                  </div>
                )
              )}

              {article.status !== 'timed_out' && <BudgetLine budgetSeconds={budgetSeconds} />}

              {controls && <RunActions controls={controls} primary={primary} />}

              {testResult && (
                <TestResultPanel result={testResult} onClose={() => setTestResult(null)} />
              )}

              <StageTimeline
                article={article}
                sessions={sessions}
                budgets={detail.budgets}
                outOfDate={outOfDate}
              />

              <AttemptHistory
                sessions={sessions}
                budgets={detail.budgets}
                outOfDate={outOfDate}
                testing={testing}
                busy={busy}
                running={article.status === 'running'}
                retryable={retryable}
                onRetry={(stage) => setConfirming({ kind: 'retry', stage })}
                onTest={(stage) => void testStage(stage)}
              />
            </PanelGroup>

            <PanelGroup title="Draft">
              {article.draft_md && article.status !== 'running' && (
                <PanelSection heading={<label htmlFor={feedbackId}>Feedback to the writer</label>}>
                  <div className="ap-card">
                    <textarea
                      id={feedbackId}
                      className="textarea"
                      rows={3}
                      placeholder='e.g. "Lead with the Dyson, drop the price table, add a section on battery life"'
                      value={feedback}
                      onChange={(e) => setFeedback(e.target.value)}
                    />
                    <div className="fb-row">
                      <button className="btn" disabled={!feedback.trim()} onClick={sendFeedback}>
                        Send to editor
                      </button>
                      <span className="ahint">
                        re-runs every stage from edit on, with your notes applied
                      </span>
                      <span className="fb-ok" role="status">
                        {feedbackSent && (
                          <>
                            <span aria-hidden="true">✓</span> queued
                          </>
                        )}
                      </span>
                    </div>
                  </div>
                </PanelSection>
              )}

              {!awaitingApproval && approval}

              {article.seo_review && (
                <SeoReviewSection review={article.seo_review} outOfDate={outOfDate.has('seo_review')} />
              )}

              {article.draft_md && (
                <PanelSection
                  heading="Draft"
                  action={
                    <button
                      className="btn secondary small push"
                      aria-expanded={showDraft}
                      onClick={() => setShowDraft(!showDraft)}
                    >
                      {showDraft ? 'hide' : 'show'} ({article.draft_md.split(/\s+/).length} words)
                    </button>
                  }
                >
                  {showDraft && (
                    <pre className="ap-draft" tabIndex={0} aria-label="Draft">
                      {article.draft_md}
                    </pre>
                  )}
                </PanelSection>
              )}

              <HeroImageSection
                key={article.id}
                article={article}
                onSaved={() => {
                  load();
                  onChanged();
                }}
              />

              {onOpenOffers && (
                <PanelSection
                  heading="Offer coverage"
                  action={
                    <button className="btn secondary small push" onClick={onOpenOffers}>
                      review offers
                    </button>
                  }
                >
                  <div className="ap-card">
                    <p className="note">
                      Which products in this card carry a commissionable link and a dated price, and
                      which fall back to a search. A launch-window SKU is in no feed and cannot be
                      polled, so an offer only gets there by hand.
                    </p>
                  </div>
                </PanelSection>
              )}

              {article.affiliate_links && article.affiliate_links.length > 0 && (
                <PanelSection heading="Affiliate links" className="ap-links">
                  <ScrollTable label="Affiliate links">
                    <table>
                      <tbody>
                        {article.affiliate_links.map((l) => (
                          <tr key={l.slug}>
                            <td className="mono">{goPath(l.slug)}</td>
                            <td className="mono muted ap-url">{l.default_url}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </ScrollTable>
                </PanelSection>
              )}
            </PanelGroup>

            {hasBrief(article) && (
              <PanelGroup title="Brief">
                {article.research && <EvidenceSection research={article.research} />}
                {article.keyword_plan && <KeywordPlanSection plan={article.keyword_plan} />}
                {article.editorial_angle && <EditorialAngleSection angle={article.editorial_angle} />}
                {article.structure_shape && <StructureShapeSection shape={article.structure_shape} />}
              </PanelGroup>
            )}
          </>
        )}
      </Drawer>

      {article && confirming?.kind === 'retry' && (
        <RetryConfirm
          title={article.title}
          stage={confirming.stage}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            void action('retry-stage', { stage: confirming.stage }, { stage: confirming.stage });
          }}
        />
      )}
      {article && confirming?.kind === 'rerun' && (
        <RerunAllConfirm
          title={article.title}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            void action('rerun-all');
          }}
        />
      )}
    </>
  );
}

/** Whether the article carries any of the Brief group's sections. */
const hasBrief = (article: ArticleDetail['article']): boolean =>
  Boolean(
    article.research?.sufficiency ||
      article.keyword_plan ||
      article.editorial_angle ||
      article.structure_shape,
  );

/** Where the run stands, under the drawer's title. */
function RunStrip({ article }: { article: ArticleDetail['article'] }) {
  return (
    <span className="run-strip">
      <Badge value={article.stage} />
      <Badge value={article.status} />
      <FailureBadge article={article} />
      <span className="mono">{article.slug ?? 'no slug yet'}</span>
      <span className="rev">rev {article.revision_round}</span>
      {(article.attempt ?? 1) > 1 && <ToneBadge value={{ tone: 'gray', label: `attempt ${article.attempt}` }} />}
    </span>
  );
}

/**
 * First load of one run. Sized to the real panel - 44px action buttons, ~20px
 * badges - so the status card and the action bar do not shove the stage
 * timeline down the page as they arrive.
 */
function RunDetailSkeleton() {
  return (
    <div className="ap-skel" aria-busy="true" aria-label="Loading the run">
      <div className="skel-row">
        <span className="skel pill" />
        <span className="skel pill" />
        <span className="skel pill wide" />
      </div>
      <div className="skel-card">
        <span className="skel line short" />
        <span className="skel line" />
        <span className="skel line short" />
      </div>
      <div className="skel-card">
        {[0, 1].map((i) => (
          <Fragment key={i}>
            <span className="skel line short" />
            <div className="skel-row">
              <span className="skel sbtn" />
              <span className="skel sbtn alt" />
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

/** Which confirmation is open, and what it is about to do. */
type Confirmation = { kind: 'retry'; stage: string } | { kind: 'rerun' };

/**
 * The stage budget, as text. It is server configuration with a hard ceiling in
 * the agent's code, so the panel prints it and says who owns it rather than
 * offering a field that would turn a safety guard into a support surface.
 */
function BudgetLine({ budgetSeconds }: { budgetSeconds: number }) {
  return (
    <div className="budget">
      <span>{stageBudgetLine(budgetSeconds)}</span>
      <span className="lock">
        <span aria-hidden="true">🔒</span> read-only
      </span>
    </div>
  );
}

/** What the run controls act on, and the handlers they call. */
interface RunControlInput {
  article: ArticleDetail['article'];
  /** Whether the agent's retry engine would accept this run at all. */
  retryable: boolean;
  /** Nothing is renewing the claim, so no worker is writing to this run. */
  leaseLapsed: boolean;
  reviewStale: boolean;
  reviewStaleReason: string;
  busy: string | null;
  testing: string | null;
  onRetry: (stage: string) => void;
  onRerunAll: () => void;
  onTest: (stage: string) => void;
  onCancel: () => void;
  onApprove: () => void;
  onRepublish: () => void;
}

/** One run control: its button (null when the state does not offer it) and the line that explains it. */
interface RunControl {
  button: ((describedBy?: string) => ReactNode) | null;
  hint: ReactNode;
}

type RunControls = Record<PrimaryAction | 'test' | 'rerun', RunControl>;

/**
 * Every recovery the API supports, one click from the run that needs it. The
 * panel puts the one its state waits on in the drawer footer and the rest in
 * the body, grouped by what it costs you.
 */
function runControls({
  article,
  retryable,
  leaseLapsed,
  reviewStale,
  reviewStaleReason,
  busy,
  testing,
  onRetry,
  onRerunAll,
  onTest,
  onCancel,
  onApprove,
  onRepublish,
}: RunControlInput): RunControls {
  const stage = article.stage === 'done' ? 'publish' : article.stage;
  /**
   * The stage the primary retry actually re-runs. It is the run's own stage,
   * except on an article held at publish by a stale review: the agent refuses
   * a retry of `publish` for exactly that reason, so offering it would be a
   * button whose only outcome is a 409. The review is what has to run again,
   * and re-running it carries the article forward through publish anyway.
   */
  const retryStage = reviewStale && stage === 'publish' ? 'seo_review' : stage;
  const label = STAGE_LABELS[stage] ?? stage;
  const retryLabel = STAGE_LABELS[retryStage] ?? retryStage;
  const running = article.status === 'running';
  const testable = isTestableStage(stage);
  /** A cancel that has been accepted but whose row has not moved yet. */
  const cancelling = busy === 'cancel';
  const queueingRetry = busy === 'retry_stage';
  const cancellable = ['running', 'queued', 'failed', 'timed_out', 'waiting_approval'].includes(
    article.status,
  );

  return {
    retry: {
      button: (describedBy) => (
        <button
          className="btn"
          disabled={!retryable || queueingRetry}
          aria-describedby={describedBy}
          onClick={() => onRetry(retryStage)}
        >
          {queueingRetry
            ? 'Queuing retry…'
            : retryStage === stage
              ? `Retry from this stage (${stage})`
              : `Retry from ${retryStage}`}
        </button>
      ),
      hint: retryable ? (
        <>
          Re-runs {retryLabel} against the output already stored for the stage before it, then
          carries on forward.{' '}
          {retryStage !== stage && `${label} itself cannot re-run while its review is out of date. `}
          Everything after {retryLabel} is regenerated.
        </>
      ) : (
        retryBlockedReason(article.status)
      ),
    },
    test: {
      button: () => (
        <button
          className="btn secondary"
          disabled={running || testing !== null || !testable}
          onClick={() => onTest(stage)}
        >
          {testing ? `Testing ${testing}…` : 'Test this step only'}
        </button>
      ),
      hint: testable
        ? `Runs ${label} on its own and shows you what came back. Writes nothing to the article - the model call is still billed, and shows up in the attempt history as a test run.`
        : `${untestableStageHint(stage)} Test an earlier stage from the attempt history below.`,
    },
    approve: {
      button: (describedBy) => (
        <button
          className="btn"
          disabled={reviewStale || busy === 'approve_publish'}
          aria-disabled={reviewStale ? 'true' : undefined}
          aria-describedby={describedBy}
          onClick={onApprove}
        >
          <span aria-hidden="true">✅</span> Approve &amp; publish
        </button>
      ),
      hint: reviewStale
        ? // Led in rather than opened with: the reason is the agent's own
          // sentence and starts on a stage name, not a capital.
          `Publishing is blocked: ${reviewStaleReason}. Retry from ${STAGE_LABELS.seo_review} above, and this unlocks once the review passes on the current draft.`
        : 'Pushes the assembled article to the live site.',
    },
    rerun: {
      // Refused only under a live claim - a stalled run is rebuilt from the
      // top the same as a stopped one.
      button: () => (
        <button className="btn secondary" disabled={running && !leaseLapsed} onClick={onRerunAll}>
          Run whole pipeline again
        </button>
      ),
      hint: `Re-running the whole pipeline re-bills every stage from ${STAGE_LABELS.research} onward, including the ones that already succeeded.`,
    },
    republish: {
      button: (describedBy) => (
        <button className="btn ghost" aria-describedby={describedBy} onClick={onRepublish}>
          <span aria-hidden="true">♻️</span> Publish again
        </button>
      ),
      hint: null,
    },
    cancel: {
      // Kept live while a retry is being queued: a run that has just been
      // committed to spend must never be the one thing nothing can stop.
      button: cancellable
        ? (describedBy) => (
            <button
              className="btn danger"
              disabled={cancelling}
              aria-describedby={describedBy}
              onClick={onCancel}
            >
              {cancelling ? 'Cancelling…' : 'Cancel run'}
            </button>
          )
        : null,
      hint: queueingRetry
        ? 'Cancel stops the queued retry before it starts, or the running stage once it begins.'
        : cancelling
          ? 'The stage is being stopped; the run lands on cancelled once it lets go.'
          : null,
    },
  };
}

/** The action the article's state waits on, with the line that says what it does. */
function PrimaryFooter({ control }: { control: RunControl }) {
  const hintId = useId();
  return (
    <>
      {control.hint && (
        <span className="foot-status" id={hintId}>
          {control.hint}
        </span>
      )}
      <div className="action-group push-end">{control.button?.(control.hint ? hintId : undefined)}</div>
    </>
  );
}

/**
 * The controls the footer does not carry, one ruled row per consequence:
 * repair this run, check a stage without changing anything, start over or
 * stop. Recover this run stays while the run is live, so the reason its retry
 * is held is still on screen.
 */
function RunActions({ controls, primary }: { controls: RunControls; primary: PrimaryAction | null }) {
  const cancel = primary === 'cancel' ? null : controls.cancel.button;
  return (
    <div className="run-actions" role="group" aria-label="Run actions">
      {primary !== 'retry' && (
        <ActionRow label="Recover this run" hint={controls.retry.hint}>
          {controls.retry.button?.()}
        </ActionRow>
      )}
      <ActionRow label="Check without changing anything" hint={controls.test.hint}>
        {controls.test.button?.()}
      </ActionRow>
      <ActionRow label="Start over, or stop" hint={(cancel && controls.cancel.hint) || controls.rerun.hint}>
        {controls.rerun.button?.()}
        {cancel?.()}
      </ActionRow>
    </div>
  );
}

function ActionRow({ label, hint, children }: { label: string; hint: ReactNode; children: ReactNode }) {
  return (
    <div className="agroup">
      <span className="alabel">{label}</span>
      <div className="abtns">{children}</div>
      <span className="ahint">{hint}</span>
    </div>
  );
}

/** What an isolated test run returned. Nothing here reached the article. */
function TestResultPanel({ result, onClose }: { result: TestStageResult; onClose: () => void }) {
  return (
    <PanelSection heading={`Test run - ${result.stage}`}>
      <div className="test-result" role="status">
        <div className="trh">
          <ToneBadge value={{ tone: 'violet', label: 'wrote nothing' }} />
          {result.agent && <span className="mono muted">{result.agent}</span>}
          {result.model && <span className="mono muted">{result.model}</span>}
          {result.cost_usd !== undefined && (
            <span className="mono">{fmtCost(result.cost_usd)}</span>
          )}
          {result.started_at ? (
            <span className="mono muted">{duration(result.started_at, result.ended_at ?? null)}</span>
          ) : result.duration_ms !== undefined ? (
            <span className="mono muted">{fmtSeconds(result.duration_ms / 1000)}</span>
          ) : null}
          <span className="spacer" />
          <button className="btn ghost small" onClick={onClose}>
            Dismiss
          </button>
        </div>
        <p className="muted">
          This ran {result.stage} in isolation. The article, its stages and its stored output are
          untouched - only the spend is recorded.
        </p>
        {result.summary && <p>{result.summary}</p>}
        {result.output !== undefined && (
          <pre tabIndex={0} aria-label="Test run output">
            {formatOutput(result.output)}
          </pre>
        )}
      </div>
    </PanelSection>
  );
}

/** The agent's raw stage output, as readable JSON (it can be any shape). */
function formatOutput(output: unknown): string {
  if (typeof output === 'string') return output;
  try {
    return JSON.stringify(output, null, 2);
  } catch {
    return String(output);
  }
}

/**
 * The run, stage by stage. Out-of-date stages carry the marker and the amber
 * edge: their stored output was superseded by a retry upstream and has not
 * been regenerated yet, which is the state that gets published on a false
 * assumption if nobody labels it.
 */
function StageTimeline({
  article,
  sessions,
  budgets,
  outOfDate,
}: {
  article: ArticleDetail['article'];
  sessions: Session[];
  budgets?: ArticleDetail['budgets'];
  outOfDate: Set<string>;
}) {
  const { groups } = groupAttempts(sessions);
  const byStage = new Map(groups.map((g) => [g.stage, g.sessions]));
  const currentAt = STAGE_ORDER.indexOf(article.stage as (typeof STAGE_ORDER)[number]);

  return (
    <PanelSection heading="Stages">
      <div className="stages">
        {STAGE_ORDER.filter(
          // Only a site that publishes on its own runs the approver, so its row
          // shows once the article has reached it.
          (stage) => stage !== 'done' && (stage !== 'approve' || stage === article.stage || byStage.has(stage)),
        ).map((stage) => {
          const attempts = byStage.get(stage) ?? [];
          // A test run writes nothing, so it never speaks for the stage's
          // state - only for its spend.
          const runs = attempts.filter((s) => s.kind !== 'test');
          const last = runs[runs.length - 1];
          const stale = outOfDate.has(stage);
          const current = stage === article.stage;
          const stopped = current && ['timed_out', 'failed'].includes(article.status);
          const cls = stale
            ? 'stale'
            : stopped
              ? 'stopped'
              : current
                ? 'now'
                : last?.status === 'done'
                  ? 'ok'
                  : '';
          const cost = attempts.reduce((sum, s) => sum + Number(s.cost_usd ?? 0), 0);
          const at = STAGE_ORDER.indexOf(stage);
          return (
            <div className={`stage-row ${cls}`} key={stage}>
              <span className="dot" aria-hidden="true" />
              <div className="sname">
                {stage}
                <small>
                  {STAGE_LABELS[stage] ?? stage}
                  {last?.agent ? ` · ${last.agent}` : ''}
                </small>
              </div>
              <div className="sbadges">
                {stale && <OutOfDateBadge />}
                {last ? (
                  <Badge value={last.status} />
                ) : stale ? null : currentAt > at ? (
                  <ToneBadge value={{ tone: 'gray', label: 'no record' }} />
                ) : (
                  <span className="notrun">not run yet</span>
                )}
                {current && <ToneBadge value={{ tone: 'blue', label: 'current' }} />}
              </div>
              <div className="num">
                {last ? (
                  <Elapsed
                    seconds={elapsedSeconds(last.started_at, last.ended_at)}
                    budgetSeconds={stageBudgetSeconds(stage, budgets ?? null)}
                    status={last.status}
                  />
                ) : (
                  '—'
                )}
              </div>
              <div className="cost">
                {attempts.length > 0 && (
                  <>
                    {runs.length} attempt{runs.length === 1 ? '' : 's'}
                    <div>{fmtCost(cost)}</div>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </PanelSection>
  );
}

/**
 * Attempt history, grouped per stage on the one article. A flat session list
 * cannot answer "how many times has the reviewer tried this, and what did it
 * cost"; three rows under `seo_review` can.
 */
function AttemptHistory({
  sessions,
  budgets,
  outOfDate,
  testing,
  busy,
  running,
  retryable,
  onRetry,
  onTest,
}: {
  sessions: Session[];
  budgets?: ArticleDetail['budgets'];
  outOfDate: Set<string>;
  testing: string | null;
  busy: string | null;
  running: boolean;
  retryable: boolean;
  onRetry: (stage: string) => void;
  onTest: (stage: string) => void;
}) {
  const { groups, ungrouped } = groupAttempts(sessions);
  if (groups.length === 0 && ungrouped.length === 0) return null;

  return (
    <>
      {groups.length > 0 && (
        <PanelSection heading="Attempt history">
          {groups.map((group) => {
            const budget = stageBudgetSeconds(group.stage, budgets ?? null);
            const runs = group.sessions.filter((s) => s.kind !== 'test');
            const last = runs[runs.length - 1];
            const cost = group.sessions.reduce((sum, s) => sum + Number(s.cost_usd ?? 0), 0);
            const tests = group.sessions.length - runs.length;
            return (
              <details className="attempt" key={group.stage} open={outOfDate.has(group.stage)}>
                <summary>
                  <span className="chev" aria-hidden="true">
                    ▶
                  </span>
                  <span className="sum-name">{group.stage}</span>
                  {outOfDate.has(group.stage) && <OutOfDateBadge />}
                  {last && <Badge value={last.status} />}
                  <span className="sum-meta">
                    {runs.length} attempt{runs.length === 1 ? '' : 's'}
                    {tests > 0 ? ` · ${tests} test run${tests === 1 ? '' : 's'}` : ''} · {fmtCost(cost)}
                  </span>
                </summary>
                <ScrollTable label={`Attempt history table for ${group.stage}`}>
                  <table>
                    <thead>
                      <tr>
                        <th>Attempt</th>
                        <th>Status</th>
                        <th>Model</th>
                        <th>Started</th>
                        <th>Elapsed</th>
                        <th>Cost</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.sessions.map((s) => (
                        <tr key={s.id}>
                          <td className="mono">
                            #{s.attempt ?? 1}
                            {s.kind === 'test' && (
                              <>
                                {' '}
                                <ToneBadge value={{ tone: 'violet', label: 'test' }} />
                              </>
                            )}
                          </td>
                          <td>
                            <Badge value={s.status} />
                          </td>
                          <td className="mono muted">{s.model ?? '—'}</td>
                          <td className="muted">{fmtTime(s.started_at)}</td>
                          <td>
                            <Elapsed
                              seconds={elapsedSeconds(s.started_at, s.ended_at)}
                              budgetSeconds={budget}
                              status={s.status}
                            />
                          </td>
                          <td className="mono">{fmtCost(s.cost_usd)}</td>
                          <td className="muted result">{s.error ?? s.summary ?? '…'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollTable>
                <div className="attempt-actions">
                  <button
                    className="btn small"
                    disabled={!retryable || busy === 'retry_stage'}
                    aria-label={`Retry from this stage: ${group.stage}`}
                    onClick={() => onRetry(group.stage)}
                  >
                    Retry from this stage
                  </button>
                  <button
                    className="btn secondary small"
                    disabled={running || testing !== null || !isTestableStage(group.stage)}
                    aria-label={`Test this step only: ${group.stage}`}
                    onClick={() => onTest(group.stage)}
                  >
                    {testing === group.stage ? 'Testing…' : 'Test this step only'}
                  </button>
                  <span className="ahint">
                    {isTestableStage(group.stage)
                      ? `Retry re-runs ${group.stage} and everything after it. Test runs it on its own and writes nothing.`
                      : `Retry re-runs ${group.stage} and everything after it. ${untestableStageHint(group.stage)}`}
                  </span>
                </div>
              </details>
            );
          })}
          <p className="attempt-hint">
            Each attempt table scrolls sideways for model, started and result - drag it, or focus it
            and use the arrow keys.
          </p>
        </PanelSection>
      )}

      {ungrouped.length > 0 && (
        <PanelSection heading="Sessions without a stage">
          <ScrollTable label="Agent sessions with no recorded stage">
            <table>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Status</th>
                  <th>Summary</th>
                  <th>Cost</th>
                  <th>Elapsed</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                {ungrouped.map((s) => (
                  <tr key={s.id}>
                    <td className="mono">{s.agent}</td>
                    <td>
                      <Badge value={s.status} />
                    </td>
                    <td className="muted result">{s.error ?? s.summary ?? '…'}</td>
                    <td className="mono">{fmtCost(s.cost_usd)}</td>
                    <td>
                      <Elapsed
                        seconds={elapsedSeconds(s.started_at, s.ended_at)}
                        budgetSeconds={sessionBudgetSeconds(s, budgets ?? null)}
                        status={s.status}
                      />
                    </td>
                    <td className="muted">{fmtTime(s.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollTable>
          <p className="sessions-note">
            Topic searches and topic picks, and runs recorded before attempts were tracked per stage.
            The panel does not guess which stage they belonged to.
          </p>
        </PanelSection>
      )}
    </>
  );
}

/**
 * The retry confirmation. It names the article and splits the pipeline in two:
 * what is kept and read from storage, and what is thrown away and regenerated.
 * That second list is the whole point - retrying `write` silently invalidates
 * the SEO review of a draft that no longer exists.
 */
function RetryConfirm({
  title,
  stage,
  onCancel,
  onConfirm,
}: {
  title: string;
  stage: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const kept = stagesKeptBy(stage);
  const regenerated = stagesRegeneratedBy(stage);
  return (
    <ConfirmDialog
      wide
      title={`Retry from ${stage}?`}
      busy={false}
      onCancel={onCancel}
      actions={
        <>
          <button className="btn secondary" onClick={onCancel}>
            Keep it as it is
          </button>
          <button className="btn" onClick={onConfirm}>
            Retry from {stage}
          </button>
        </>
      }
    >
      <p className="confirm-topic">{title}</p>
      <div className="stage-split">
        <div>
          <h4>Kept, read from storage</h4>
          <ul className="kept">
            {kept.length === 0 ? <li>nothing - this is the first stage</li> : null}
            {kept.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
        <div>
          <h4>Regenerated, and re-billed</h4>
          <ul className="regen">
            {regenerated.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="confirm-note">
        Until each regenerated stage has run again it is marked “{OUT_OF_DATE_LABEL}”, and an
        article whose review is out of date cannot be approved for publishing.
      </p>
    </ConfirmDialog>
  );
}

/** The expensive one: it re-bills every stage, so it gates on an acknowledgement. */
function RerunAllConfirm({
  title,
  onCancel,
  onConfirm,
}: {
  title: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <ConfirmDialog
      wide
      title="Run the whole pipeline again?"
      busy={false}
      onCancel={onCancel}
      actions={
        <>
          <button className="btn secondary" onClick={onCancel}>
            Keep it as it is
          </button>
          <button className="btn danger" disabled={!acknowledged} onClick={onConfirm}>
            Run everything again
          </button>
        </>
      }
    >
      <p className="confirm-topic">{title}</p>
      <div className="stage-split">
        <div>
          <h4>Kept, read from storage</h4>
          <ul className="kept">
            <li>nothing - the run starts at research</li>
          </ul>
        </div>
        <div>
          <h4>Regenerated, and re-billed</h4>
          <ul className="regen">
            {stagesRegeneratedBy('research').map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
      <label className="ack">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        <span>
          I understand every stage re-runs from scratch and every model call is billed again. To
          fix one stage, retry from that stage instead.
        </span>
      </label>
    </ConfirmDialog>
  );
}

/**
 * Hero image for one article. The image agent misses often enough that the
 * operator needs a way in: drop a file here and it becomes the hero, outranking
 * anything the agent found. On a published article the change reaches the site
 * on the next publish - the "Publish again" action in the footer, which is free.
 */
function HeroImageSection({
  article,
  onSaved,
}: {
  article: ArticleDetail['article'];
  onSaved: () => void;
}) {
  const frontmatter = (article.frontmatter ?? {}) as { heroImage?: string; heroAlt?: string };
  const attached = article.hero_image_url ?? frontmatter.heroImage ?? null;
  const storedAlt = article.hero_alt ?? frontmatter.heroAlt ?? '';
  const fromOperator = Boolean(article.hero_image_url);

  const [alt, setAlt] = useState(storedAlt);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Attach a file, or (file omitted) re-label the image already attached. */
  const save = async (file: File | null) => {
    setBusy(true);
    setError(null);
    setStatus(file ? 'uploading…' : 'saving alt text…');
    const action = file ? 'hero_image_attached' : 'hero_alt_saved';
    try {
      await apiUpload(`/api/articles/${article.id}/hero-image`, {
        file,
        fields: { alt: alt.trim() },
      });
      track(EVENTS.articleActioned, {
        action,
        article_id: article.id,
        stage: article.stage,
        status: article.status,
      });
      setStatus(file ? '✓ attached' : '✓ alt text saved');
      onSaved();
    } catch (e) {
      captureError(e, {
        action: file ? ACTIONS.heroImageAttach : ACTIONS.heroAltSave,
        article_id: article.id,
        surface: SURFACES.pipeline,
      });
      setError((e as Error).message);
      setStatus(null);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/articles/${article.id}/hero-image`, { method: 'DELETE' });
      track(EVENTS.articleActioned, {
        action: 'hero_image_removed',
        article_id: article.id,
        stage: article.stage,
        status: article.status,
      });
      setAlt('');
      setStatus(null);
      onSaved();
    } catch (e) {
      captureError(e, { action: ACTIONS.heroImageRemove, article_id: article.id, surface: SURFACES.pipeline });
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelSection
      heading={
        <>
          Hero image{' '}
          {attached && (
            <ToneBadge
              value={
                fromOperator
                  ? { tone: 'violet', label: 'yours' }
                  : { tone: 'neutral', label: 'found by the image agent' }
              }
            />
          )}
        </>
      }
    >
      <div className="ap-card">
        <HeroImageField
          label={null}
          url={attached}
          alt={alt}
          busy={busy || article.status === 'running'}
          status={status}
          error={error}
          onPick={(file) => void save(file)}
          onRemove={() => void remove()}
          onAltChange={setAlt}
          hint={
            article.published_at
              ? 'Already published — hit “Publish again” below to push the new image to the live site (deterministic, no LLM cost).'
              : 'Used as the hero when the article publishes. With one attached the image agent stands down.'
          }
        />
        {attached && alt.trim() !== storedAlt && (
          <button className="btn secondary small" disabled={busy} onClick={() => void save(null)}>
            Save alt text
          </button>
        )}
      </div>
    </PanelSection>
  );
}
