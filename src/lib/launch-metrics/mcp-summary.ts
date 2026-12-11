/**
 * The read-only `get_launch_metrics` MCP tool's answer (Brent 12/10): the
 * Launch page's numbers for an AI assistant, counts and dates only.
 *
 * - Reads through the page's own loader (`loadLaunchPageInput`, SELECTs only,
 *   every query scoped to the owner's user_id) and the page's own pure builder
 *   (`buildLaunchView`), so every total and window is the number the page
 *   shows. Nothing here writes: no sync, no "Refresh now", no run row, no
 *   alert task, no snapshot. It never calls the launch API routes (those stay
 *   closed to MCP, `route-guards.ts`).
 * - Leaves out every id, email, env value and free-text list (top searches,
 *   top pages, referrers, Reddit posts, milestone labels).
 * - Ratings: one GET to Apple's public, unauthenticated iTunes lookup (US
 *   storefront), 3 s timeout, never throws; the app id is never returned or
 *   logged.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/supabase.generated';
import { weekStart } from './activity';
import { addDays, dateInZone, etDate, LAUNCH_RELEASE_DATE, SEARCH_CONSOLE_TIMEZONE } from './dates';
import { sourceBadge } from './format';
import { buildLaunchView, loadLaunchPageInput, type DailyValue, type HeadlineWindow, type LaunchPageInput, type LaunchView } from './page-data';
import { APPLE_FAMILY_TOTALS, isRunUnfinished } from './stale';
import type { LaunchMetricSource, LaunchRunKind } from './types';

export const LAUNCH_MCP_WEEKS_DEFAULT = 8;
export const LAUNCH_MCP_WEEKS_MIN = 1;
export const LAUNCH_MCP_WEEKS_MAX = 26;
export const RATINGS_TIMEOUT_MS = 3_000;
export const ITUNES_LOOKUP_URL = 'https://itunes.apple.com/lookup';
const RATINGS_MAX_CHARS = 200_000;

/** Each source's own day, as the page labels it (see `dates.ts` and `apple.ts`). */
export const LAUNCH_DAY_BASIS = {
  apple: "Apple's report day (the Date in Apple's analytics reports, as Apple sends it)",
  app_db: 'New York day (America/New_York)',
  search_console: "Pacific day (America/Los_Angeles, Google's reporting day)",
  web: 'UTC day',
} as const satisfies Record<LaunchMetricSource, string>;

/** The day totals summed into each weekly row (rows with dimension '' only). */
export const WEEKLY_METRICS = {
  apple: ['impressions', 'impressions_unique', 'product_page_views', 'product_page_views_unique', 'first_downloads', 'redownloads'],
  app_db: ['signups_real', 'signups_apple', 'signups_email'],
  search_console: ['clicks', 'impressions'],
  web: ['visitors', 'pageviews', 'app_store_taps'],
} as const satisfies Record<LaunchMetricSource, readonly string[]>;

const WEEKLY_SOURCES = Object.keys(WEEKLY_METRICS) as LaunchMetricSource[];

type WeeklyValues<S extends LaunchMetricSource> = Record<(typeof WEEKLY_METRICS)[S][number], number | null>;

export interface LaunchWeeklyRow {
  /** Monday. */
  week_start: string;
  /** Sunday. */
  week_end: string;
  /** The week holding today's New York date. */
  current: boolean;
  /** The current week, a week some source's day hasn't finished yet, or any source with fewer than 7 stored days. */
  partial: boolean;
  /** Distinct days in the week with at least one of that source's weekly numbers stored. */
  days_covered: Record<LaunchMetricSource, number>;
  day_basis: typeof LAUNCH_DAY_BASIS;
  /** null = no stored day total for that number in the week (not 0). */
  apple: WeeklyValues<'apple'>;
  app: WeeklyValues<'app_db'>;
  search_console: WeeklyValues<'search_console'>;
  web: WeeklyValues<'web'>;
}

export type LaunchRatings =
  | { available: true; storefront: 'us'; average_rating: number; rating_count: number; source: string }
  | { available: false; reason: string };

/** "N of M"; null = not available yet (the page's dash). */
export interface ShareCount {
  count: number | null;
  of: number | null;
}

export function clampWeeks(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : LAUNCH_MCP_WEEKS_DEFAULT;
  return Math.min(LAUNCH_MCP_WEEKS_MAX, Math.max(LAUNCH_MCP_WEEKS_MIN, number));
}

function windowOut(window: HeadlineWindow | null) {
  return window ? { since: window.since, until: window.until, days_covered: window.days, span_days: window.spanDays } : null;
}

function maxDate(dates: Array<string | null | undefined>): string | null {
  const known = dates.filter((date): date is string => typeof date === 'string' && date.length > 0).sort();
  return known.length ? known[known.length - 1] : null;
}

/** Newest stored day total per source. */
function newestDays(daily: DailyValue[]): Record<LaunchMetricSource, string | null> {
  const newest = (source: LaunchMetricSource) => maxDate(daily.filter((row) => row.source === source && row.dimension === '').map((row) => row.metric_date));
  return { app_db: newest('app_db'), web: newest('web'), search_console: newest('search_console'), apple: newest('apple') };
}

/**
 * Unique impressions over the page's engagement window: the same covered days
 * the page's impressions headline adds up (days the engagement report covers,
 * inside the window), null when none of them has the number.
 */
function engagementUniqueImpressions(daily: DailyValue[], window: HeadlineWindow | null): number | null {
  if (!window) {
    return null;
  }
  const apple = daily.filter((row) => row.source === 'apple' && row.dimension === '' && row.metric_date >= window.since && row.metric_date <= window.until);
  const covered = new Set(apple.filter((row) => (APPLE_FAMILY_TOTALS.engagement as readonly string[]).includes(row.metric)).map((row) => row.metric_date));
  const values = apple.filter((row) => row.metric === 'impressions_unique' && covered.has(row.metric_date)).map((row) => row.value);
  return values.length ? values.reduce((total, value) => total + value, 0) : null;
}

function lastRunOfKind(input: LaunchPageInput, kind: LaunchRunKind, now: Date) {
  const run = [...input.runs].sort((a, b) => b.started_at.localeCompare(a.started_at)).find((entry) => entry.kind === kind);
  return run
    ? {
        started_at: run.started_at,
        finished_at: run.finished_at,
        status: run.status,
        trigger: run.trigger === 'manual' ? 'refresh_now' : 'scheduled',
        unfinished: isRunUnfinished(run, now),
      }
    : null;
}

/**
 * Monday–Sunday weeks, newest first, from each row's `metric_date` (each
 * source keeps its own day). The newest week is the one holding the latest of
 * today's New York and UTC dates; no week before the release week is listed
 * (the page loads nothing older). Up to `weeks` rows.
 */
export function weeklyRows(daily: DailyValue[], now: Date, weeks: number): LaunchWeeklyRow[] {
  const count = clampWeeks(weeks);
  const etToday = etDate(now);
  const utcToday = now.toISOString().slice(0, 10);
  const pacificToday = dateInZone(now, SEARCH_CONSOLE_TIMEZONE);
  // A week is finished only when its Sunday is over on every source's clock;
  // Pacific is the latest to finish a day.
  const earliestToday = [etToday, utcToday, pacificToday].sort()[0];
  const newestMonday = weekStart(maxDate([etToday, utcToday]) as string);
  const firstMonday = weekStart(LAUNCH_RELEASE_DATE);

  const totals = daily.filter((row) => row.dimension === '');
  const rows: LaunchWeeklyRow[] = [];
  for (let monday = newestMonday; rows.length < count && monday >= firstMonday; monday = addDays(monday, -7)) {
    const sunday = addDays(monday, 6);
    const inWeek = totals.filter((row) => row.metric_date >= monday && row.metric_date <= sunday);
    const sums = (source: LaunchMetricSource) => {
      const metrics = WEEKLY_METRICS[source] as readonly string[];
      const out: Record<string, number | null> = Object.fromEntries(metrics.map((metric) => [metric, null]));
      const days = new Set<string>();
      for (const row of inWeek) {
        if (row.source !== source || !metrics.includes(row.metric)) {
          continue;
        }
        out[row.metric] = (out[row.metric] ?? 0) + row.value;
        days.add(row.metric_date);
      }
      return { values: out, days: days.size };
    };
    const bySource = Object.fromEntries(WEEKLY_SOURCES.map((source) => [source, sums(source)])) as Record<LaunchMetricSource, ReturnType<typeof sums>>;
    const daysCovered = Object.fromEntries(WEEKLY_SOURCES.map((source) => [source, bySource[source].days])) as Record<LaunchMetricSource, number>;
    const current = etToday >= monday && etToday <= sunday;
    rows.push({
      week_start: monday,
      week_end: sunday,
      current,
      partial: current || sunday >= earliestToday || WEEKLY_SOURCES.some((source) => daysCovered[source] < 7),
      days_covered: daysCovered,
      day_basis: LAUNCH_DAY_BASIS,
      apple: bySource.apple.values as WeeklyValues<'apple'>,
      app: bySource.app_db.values as WeeklyValues<'app_db'>,
      search_console: bySource.search_console.values as WeeklyValues<'search_console'>,
      web: bySource.web.values as WeeklyValues<'web'>,
    });
  }
  return rows;
}

/** Everything but the ratings, from the page's own input and view. Pure. */
export function buildLaunchMetricsSummary(input: LaunchPageInput, view: LaunchView, now: Date, weeks: number) {
  const totals = view.totals;
  const appStore = view.appStore;
  const hasData: Record<LaunchMetricSource, boolean> = {
    app_db: view.signups.hasData,
    web: view.website.hasData,
    search_console: view.search.hasData,
    apple: appStore.hasData,
  };
  const share = (count: number | null | undefined, of: number | null | undefined): ShareCount => ({ count: count ?? null, of: of ?? null });

  return {
    read_only: true,
    as_of: {
      generated_at: now.toISOString(),
      today_new_york: view.today,
      newest_stored_day: newestDays(input.daily),
      app_numbers_as_of: totals?.asOfDate ?? null,
      plus_as_of: totals?.plusAsOfDate ?? null,
      apple_engagement_through: appStore.engagementThrough,
      apple_downloads_through: appStore.downloadsThrough,
      search_console_through: view.search.dataThrough,
    },
    health: {
      sources: view.health.map((health) => ({
        source: health.source,
        state: health.state,
        page_badge: sourceBadge(health, hasData[health.source])?.label ?? null,
        last_ok_at: health.lastOkAt,
        last_tried_at: health.lastTriedAt,
        last_code: health.lastCode,
        ...(health.appleData
          ? {
              apple_data: {
                engagement: { through: health.appleData.engagement.through, stale: health.appleData.engagement.stale },
                downloads: { through: health.appleData.downloads.through, stale: health.appleData.downloads.stale },
              },
            }
          : {}),
      })),
      last_run: view.lastRun
        ? {
            started_at: view.lastRun.started_at,
            status: view.lastRun.status,
            trigger: view.lastRun.trigger === 'manual' ? 'refresh_now' : 'scheduled',
            unfinished: view.lastRun.unfinished,
          }
        : null,
      last_full_run: lastRunOfKind(input, 'full', now),
      last_light_run: lastRunOfKind(input, 'light', now),
      // Only what the page warns about: days left, a month ahead; never the date itself.
      website_access_warning:
        view.tokenDaysLeft === null ? null : { days_left: view.tokenDaysLeft, expired: view.tokenDaysLeft < 0 },
    },
    totals: {
      app: totals
        ? {
            as_of: totals.asOfDate,
            day_basis: LAUNCH_DAY_BASIS.app_db,
            real_users: totals.realUsers,
            real_apple: totals.realApple,
            real_email: totals.realEmail,
            unconfirmed: totals.unconfirmed,
            family_accounts_not_counted: totals.familyAccounts,
            deleted_accounts: totals.deletedAccounts,
            households: totals.realHouseholds,
            multi_member_households: totals.activity.multiMemberHouseholds,
          }
        : null,
      plus: totals
        ? { as_of: totals.plusAsOfDate, counted_by: 'household', trial: totals.plusTrial, paying: totals.plusPaid, comp: totals.plusComp }
        : null,
      activity: totals
        ? {
            as_of: totals.asOfDate,
            still_using_a_week_later: share(totals.activity.stillUsing, totals.activity.stillUsingEligible),
            came_back_on_a_second_day: share(totals.reminders.secondDay, totals.reminders.secondDayEligible),
            active_households_7d: share(totals.activity.activeHouseholds, totals.activity.realHouseholds),
            shopping_households_7d: share(totals.activity.shoppingHouseholds, totals.activity.realHouseholds),
            shared_households_30d: share(totals.activity.sharedHouseholds, totals.activity.multiMemberHouseholds),
          }
        : null,
      app_store: {
        has_data: appStore.hasData,
        day_basis: LAUNCH_DAY_BASIS.apple,
        engagement_window: windowOut(appStore.engagementWindow),
        impressions: appStore.impressions,
        impressions_unique: engagementUniqueImpressions(input.daily, appStore.engagementWindow),
        product_page_views: appStore.pageViews,
        product_page_views_unique: appStore.pageViewsUnique,
        downloads_window: windowOut(appStore.downloadsWindow),
        first_downloads: appStore.firstDownloads,
        redownloads: appStore.redownloads,
        conversion: { rate: appStore.conversion, window: windowOut(appStore.conversionWindow) },
        first_downloads_since_launch: {
          since: LAUNCH_RELEASE_DATE,
          until: appStore.dataThrough,
          count: appStore.days.reduce((sum, day) => sum + (day.firstDownloads ?? 0), 0),
        },
      },
      search_console: {
        has_data: view.search.hasData,
        day_basis: LAUNCH_DAY_BASIS.search_console,
        since: LAUNCH_RELEASE_DATE,
        until: view.search.dataThrough,
        clicks: view.search.clicks,
        impressions: view.search.impressions,
        ctr: view.search.ctr,
        position: view.search.position,
      },
      website: {
        has_data: view.website.hasData,
        day_basis: LAUNCH_DAY_BASIS.web,
        since: view.website.trackingSince,
        until: view.website.days.length ? view.website.days[view.website.days.length - 1].date : null,
        visitors: view.website.visitorsSum,
        pageviews: view.website.pageviewsSum,
        app_store_taps: view.website.tapsSum,
      },
    },
    weekly: weeklyRows(input.daily, now, weeks),
  };
}

export type LaunchMetricsSummary = ReturnType<typeof buildLaunchMetricsSummary> & { ratings?: LaunchRatings };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const APP_ID = /^[0-9]{1,20}$/;

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The public App Store rating (US storefront). Never throws; on any failure
 * `{ available: false, reason }` with a short code. Sends no credentials.
 */
export async function fetchAppStoreRating(appId: string | undefined, fetchImpl: FetchLike, timeoutMs = RATINGS_TIMEOUT_MS): Promise<LaunchRatings> {
  const id = appId?.trim() ?? '';
  if (!APP_ID.test(id)) {
    return { available: false, reason: 'not_configured' };
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    const url = `${ITUNES_LOOKUP_URL}?id=${encodeURIComponent(id)}&country=us&entity=software`;
    const request = (async () => {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) {
        return { available: false, reason: `http_${response.status}` } as const;
      }
      let body: unknown;
      try {
        const text = await response.text();
        if (text.length > RATINGS_MAX_CHARS) {
          return { available: false, reason: 'too_large' } as const;
        }
        body = JSON.parse(text);
      } catch {
        return { available: false, reason: 'bad_json' } as const;
      }
      const results = (body as { results?: unknown })?.results;
      if (!Array.isArray(results)) {
        return { available: false, reason: 'bad_json' } as const;
      }
      const app = results.find((entry) => typeof entry === 'object' && entry !== null) as Record<string, unknown> | undefined;
      if (!app) {
        return { available: false, reason: 'not_found' } as const;
      }
      const count = finiteNumber(app.userRatingCount);
      const average = finiteNumber(app.averageUserRating);
      if (count === null) {
        return { available: false, reason: 'no_ratings_yet' } as const;
      }
      return {
        available: true,
        storefront: 'us',
        average_rating: count > 0 && average !== null ? Math.round(average * 100) / 100 : 0,
        rating_count: Math.trunc(count),
        source: 'App Store public lookup (US storefront)',
      } as const;
    })();
    const result = await Promise.race([request, timeout]);
    if (result === 'timeout') {
      request.catch(() => undefined);
      return { available: false, reason: 'timeout' };
    }
    return result as LaunchRatings;
  } catch {
    return { available: false, reason: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export interface LaunchMetricsDeps {
  supabase: SupabaseClient<Database>;
  /** The launch owner's id; every read is scoped to it by the page's loader. */
  userId: string;
  /** Only its days-left warning is returned (the page's rule). */
  tokenExpires: string | null;
  appId: string | undefined;
  fetchImpl: FetchLike;
  now: Date;
}

export async function getLaunchMetrics(
  deps: LaunchMetricsDeps,
  options: { weeks?: number; includeRatings?: boolean }
): Promise<LaunchMetricsSummary> {
  const includeRatings = options.includeRatings ?? true;
  const [input, ratings] = await Promise.all([
    loadLaunchPageInput(deps.supabase, deps.userId, deps.tokenExpires),
    includeRatings ? fetchAppStoreRating(deps.appId, deps.fetchImpl) : Promise.resolve(undefined),
  ]);
  const view = buildLaunchView(input, deps.now);
  const summary = buildLaunchMetricsSummary(input, view, deps.now, clampWeeks(options.weeks ?? LAUNCH_MCP_WEEKS_DEFAULT));
  return ratings ? { ...summary, ratings } : summary;
}
