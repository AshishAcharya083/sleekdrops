// How many articles a site starts and publishes on its own each day, and
// whether it is time for the next one.
//
// A day is the calendar day of the site's first edition, and an article counts
// towards the day it was started on. The day's articles are spread evenly over
// it, one in progress at a time. An article that fails, or that the approver
// holds for a person, does not count: another topic takes its place, up to
// TRIES_PER_ARTICLE tries for each article wanted, of which HELD_PER_ARTICLE
// may end held. One that stopped for a reason other than its content is tried
// again before a new topic is picked, and one the web search stopped keeps its
// topic until the search is back, for up to a day. Run again after midnight, it
// still counts towards the day it was started on, so it can go out on top of the
// new day's own.
//
// dailyPlan decides all of that from the numbers alone. The scheduler acts on
// its answer and the panel prints it, so the two cannot disagree.
import type pg from 'pg';
import { z } from 'zod';
import { getSetting, pool } from '../db/pool.js';
import { HOUR_MS } from '../lib/timeUnits.js';
import type { Platform } from '../platform/types.js';
import { ELIGIBLE_TOPICS_SQL, eligibleTopicsParams } from './dailyTopics.js';
import { stageMayStartSql } from './eventWindow.js';
import { SEARCH_DOWN, TURNED_DOWN } from './failures.js';
import { publishModeOf, type PublishMode } from './publishMode.js';
import { ACTIVE_ARTICLE_STATUSES, PENDING_SCOUT_STATUSES, STOPPED_ARTICLE_STATUSES } from './types.js';

/** The per-platform setting saying how many articles a day the site starts and publishes on its own. */
export const AUTO_ARTICLES_PER_DAY_SETTING = 'auto_articles_per_day';

/** What an operator may set it to: 0, which is off, up to ten. Mirrors apps/admin/src/daily-plan.ts (MAX_AUTO_ARTICLES_PER_DAY). */
export const autoArticlesPerDaySchema = z.number().int().min(0).max(10);

const DEFAULT_AUTO_ARTICLES_PER_DAY = 0;

export function autoArticlesPerDay(platformId: string): Promise<number> {
  return getSetting<number>(platformId, AUTO_ARTICLES_PER_DAY_SETTING, DEFAULT_AUTO_ARTICLES_PER_DAY);
}

/**
 * Tries each wanted article gets in a day, first runs and re-runs together. A
 * topic started on the last of them still gets its own re-runs.
 */
export const TRIES_PER_ARTICLE = 4;

/** Held articles each wanted article may leave in a day. Fewer than its tries: a held one has cost a whole run. */
export const HELD_PER_ARTICLE = 2;

// From here to RETRY_WINDOW_HOURS: when a stopped article is run again, which the panel tells an operator.
// Mirrors apps/admin/src/failure.ts (RUN_AGAIN_BY_ITSELF, RUN_AGAIN_AFTER_OUTAGE).

/** The least time after a new article, or a failure, before the next one starts. */
export const START_GAP_HOURS = 1;

/**
 * The same after a run the web search stopped. Longer, because such a run can
 * have paid for a whole research, and a search that is down stays down for hours.
 */
export const SEARCH_GAP_HOURS = 3;

/** Runs one article gets on its own, when what stopped it was not its content. One the web search stopped is not counted. */
export const MAX_ARTICLE_ATTEMPTS = 3;

/** How long after it was started an article is still worth trying again. */
const RETRY_WINDOW_HOURS = 24;

/** How long a requested topic search may keep the next pick waiting for it. */
const SCOUT_WAIT_HOURS = 1;

/** The settings the day's plan depends on. */
export interface DailySettings {
  perDay: number;
  publishMode: PublishMode;
  /** The worker and the topic search, both of which the daily articles need. */
  switchedOn: boolean;
}

export async function dailySettings(platformId: string): Promise<DailySettings> {
  return {
    perDay: await autoArticlesPerDay(platformId),
    publishMode: await publishModeOf(platformId),
    switchedOn:
      (await getSetting(platformId, 'worker_enabled', true)) === true &&
      Number(await getSetting(platformId, 'scout_interval_hours', 24)) > 0,
  };
}

/** Whether this site starts articles on its own and publishes them without a person. */
export async function dailyPublishingOn(platformId: string): Promise<boolean> {
  return (await autoArticlesPerDay(platformId)) > 0 && (await publishModeOf(platformId)) === 'auto';
}

/** What a site's own articles have done today, on the database clock. */
export interface DaySoFar {
  now: Date;
  startsAt: Date;
  endsAt: Date;
  /** Of the articles started today, how many have gone out. */
  published: number;
  /** And how many wait for a person. */
  held: number;
  /** Runs spent on the articles started today. */
  tries: number;
  /**
   * One is queued or running. A run whose lease has lapsed counts: the next
   * sweep queues it again, and it would then be written beside a second one.
   */
  inProgress: boolean;
  /** The latest start or failure; null when there has been none lately. */
  lastEventAt: Date | null;
  /** An article that stopped for a reason other than its content and has a run left. */
  retryId: string | null;
  /** The reason was that the web search was down. */
  searchWasDown: boolean;
  /** A topic search is under way. */
  scouting: boolean;
  /** Topics that could be picked now. */
  topics: number;
}

/**
 * Where a site stands with today's articles:
 *  - off: it is set to none.
 *  - needs_auto: it is not set to publish on its own, so nothing is started.
 *  - paused: the worker or the topic search is switched off.
 *  - running: one is in progress.
 *  - done: all of today's have gone out.
 *  - waiting: the next one starts at `next_at`.
 *  - out_of_tries: today's tries are used until `next_at`.
 *  - scouting: the next pick waits for a topic search to finish.
 *  - no_topic: nothing suitable is waiting to be picked.
 *  - due: the next one starts now.
 *
 * Mirrors apps/admin/src/daily-plan.ts (DAILY_PLAN_STATES), which has a line for each.
 */
export const DAILY_PLAN_STATES = [
  'off',
  'needs_auto',
  'paused',
  'running',
  'done',
  'waiting',
  'out_of_tries',
  'scouting',
  'no_topic',
  'due',
] as const;

export type DailyPlanState = (typeof DAILY_PLAN_STATES)[number];

export function isDailyPlanState(value: unknown): value is DailyPlanState {
  return DAILY_PLAN_STATES.some((state) => state === value);
}

export interface DailyPlan {
  state: DailyPlanState;
  per_day: number;
  published: number;
  held: number;
  /** ISO 8601: when the next one may start; null when it does not wait on the clock. */
  next_at: string | null;
}

/** Whether a site's next article is due, and if not, what it waits for. */
export function dailyPlan(settings: DailySettings, day: DaySoFar): DailyPlan {
  const { perDay } = settings;
  const plan = (state: DailyPlanState, nextAt: Date | null = null): DailyPlan => ({
    state,
    per_day: perDay,
    published: day.published,
    held: day.held,
    next_at: nextAt?.toISOString() ?? null,
  });
  if (perDay <= 0) return plan('off');
  if (settings.publishMode !== 'auto') return plan('needs_auto');
  if (!settings.switchedOn) return plan('paused');
  if (day.inProgress) return plan('running');

  const gapHours = day.searchWasDown ? SEARCH_GAP_HOURS : START_GAP_HOURS;
  const gapEndsAt = day.lastEventAt && new Date(day.lastEventAt.getTime() + gapHours * HOUR_MS);
  const inGap = gapEndsAt !== null && day.now < gapEndsAt;
  if (day.retryId !== null) return inGap ? plan('waiting', gapEndsAt) : plan('due');
  if (day.published >= perDay) return plan('done', day.endsAt);

  // The day is cut into one slot per article, and each slot opens one more.
  const slotMs = (day.endsAt.getTime() - day.startsAt.getTime()) / perDay;
  const open = Math.min(perDay, Math.floor((day.now.getTime() - day.startsAt.getTime()) / slotMs) + 1);
  const nextSlotAt = new Date(day.startsAt.getTime() + open * slotMs);
  if (day.published >= open) return plan('waiting', nextSlotAt);
  if (day.tries >= open * TRIES_PER_ARTICLE || day.held >= open * HELD_PER_ARTICLE) {
    return plan('out_of_tries', nextSlotAt);
  }
  if (inGap) return plan('waiting', gapEndsAt);
  if (day.scouting) return plan('scouting');
  return plan(day.topics > 0 ? 'due' : 'no_topic');
}

interface DaySoFarRow {
  now: Date;
  starts_at: Date;
  ends_at: Date;
  published: number;
  held: number;
  tries: number;
  in_progress: boolean;
  last_event_at: Date | null;
  retry_id: string | null;
  search_was_down: boolean;
  scouting: boolean;
  topics: number;
}

/**
 * What this site's own articles have done today. `db` is the transaction the
 * answer has to hold in; the pool when it is only being read.
 */
export async function daySoFar(platform: Platform, db: pg.Pool | pg.PoolClient = pool): Promise<DaySoFar> {
  const [home] = platform.editions;
  if (!home) throw new Error(`platform ${platform.id} has no edition to take its day from`);
  const { rows } = await (db as pg.Pool).query<DaySoFarRow>(
    `WITH day AS (
       SELECT date_trunc('day', now(), $5) AS starts_at,
              ((now() AT TIME ZONE $5)::date + 1)::timestamp AT TIME ZONE $5 AS ends_at
     ), own AS (
       SELECT a.id, a.status, a.attempt, a.failure_class, a.created_at, a.updated_at, a.pub_date,
              a.created_at >= day.starts_at AS today,
              a.status = ANY($6::text[]) AND (a.status = 'running' OR ${stageMayStartSql('a')}) AS in_progress,
              a.status = ANY($7::text[]) AS stopped,
              a.status = ANY($7::text[]) AND a.failure_class IS DISTINCT FROM $8
                AND (a.attempt < $9 OR a.failure_class = $13) AND a.created_at > now() - make_interval(hours => $10)
                AND ${stageMayStartSql('a')} AS retryable
         FROM articles a, day
        WHERE a.platform_id = $1 AND a.daily_auto
          AND (a.created_at >= day.starts_at OR a.created_at > now() - make_interval(hours => $10)
               OR a.status = ANY($6::text[]))
     ), again AS (
       SELECT id, failure_class FROM own WHERE retryable ORDER BY updated_at, id LIMIT 1
     )
     SELECT now() AS now, day.starts_at, day.ends_at,
            (SELECT count(*)::int FROM own WHERE today AND pub_date IS NOT NULL) AS published,
            (SELECT count(*)::int FROM own WHERE today AND status = 'waiting_approval') AS held,
            (SELECT COALESCE(sum(attempt), 0)::int FROM own WHERE today) AS tries,
            EXISTS (SELECT 1 FROM own WHERE in_progress) AS in_progress,
            (SELECT max(GREATEST(created_at, CASE WHEN stopped THEN updated_at END)) FROM own) AS last_event_at,
            (SELECT id FROM again) AS retry_id,
            EXISTS (SELECT 1 FROM again WHERE failure_class = $13) AS search_was_down,
            EXISTS (SELECT 1 FROM scout_runs r WHERE r.platform_id = $1 AND r.status = ANY($11::text[])
                       AND r.started_at > now() - make_interval(hours => $12)) AS scouting,
            (SELECT count(*)::int FROM ${ELIGIBLE_TOPICS_SQL}) AS topics
       FROM day`,
    [
      ...eligibleTopicsParams(platform.id),
      home.timeZone,
      ACTIVE_ARTICLE_STATUSES,
      STOPPED_ARTICLE_STATUSES,
      TURNED_DOWN,
      MAX_ARTICLE_ATTEMPTS,
      RETRY_WINDOW_HOURS,
      PENDING_SCOUT_STATUSES,
      SCOUT_WAIT_HOURS,
      SEARCH_DOWN,
    ],
  );
  const [row] = rows;
  return {
    now: row.now,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    published: row.published,
    held: row.held,
    tries: row.tries,
    inProgress: row.in_progress,
    lastEventAt: row.last_event_at,
    retryId: row.retry_id,
    searchWasDown: row.search_was_down,
    scouting: row.scouting,
    topics: row.topics,
  };
}

/** Where a site stands with today's articles, as the panel shows it. */
export async function currentDailyPlan(platform: Platform): Promise<DailyPlan> {
  return dailyPlan(await dailySettings(platform.id), await daySoFar(platform));
}
