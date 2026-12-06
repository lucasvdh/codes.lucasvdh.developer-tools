import AthomApi, {AppData, BuildDetail, BuildSummary, StatPoint, Suggestion} from "./AthomApi";

const DAY = 24 * 60 * 60 * 1000;
/** How far back install stats are kept; the widgets show at most 30 days. */
export const STATS_RETENTION_MS = 35 * DAY;
/**
 * The detail of a build (for its changelog) is fetched again after this
 * long; a new live build is fetched right away.
 */
export const BUILD_DETAIL_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export type AppDetailKey = 'suggestions' | 'builds' | 'installStats' | 'driverStats' | 'liveBuild';

/** The per-app developer data; a field is undefined when its call failed. */
export interface AppDetails {
  fetchedAt: number;
  suggestions?: Suggestion[];
  builds?: BuildSummary[];
  installStats?: StatPoint[];
  driverStats?: Record<string, StatPoint[]>;
  liveBuild?: BuildDetail | null;
  errors: Partial<Record<AppDetailKey, unknown>>;
}

/**
 * Builds, suggestions, install and driver stats and the live build of each
 * app, fetched once and shared by the app driver and the dashboard widgets.
 *
 * Only what those readers use is kept: the API returns the whole history of
 * every driver, the readme of the live build in every language, and more.
 */
export class AppDetailsCache {
  private cache: Map<string, AppDetails> = new Map();
  private buildDetails: Map<string, { buildId: number, build: BuildDetail | null, fetchedAt: number }> = new Map();

  /** Always fetches, and keeps the result for other readers. */
  async fetch(api: AthomApi, appData: AppData): Promise<AppDetails> {
    const appId = appData.id;
    const liveBuildId = appData.liveBuild?.id;

    const [suggestions, builds, installStats, driverStats, liveBuild] = await Promise.allSettled([
      api.getSuggestions(appId),
      api.getBuilds(appId),
      api.getInstallStats(appId),
      api.getDriverStats(appId),
      liveBuildId !== undefined && liveBuildId !== null ? this.getBuildDetail(api, appId, liveBuildId) : Promise.resolve(null),
    ]);

    const details: AppDetails = {fetchedAt: Date.now(), errors: {}};
    if (suggestions.status === 'fulfilled') details.suggestions = compactSuggestions(suggestions.value);
    else details.errors.suggestions = suggestions.reason;
    if (builds.status === 'fulfilled') details.builds = compactBuilds(builds.value);
    else details.errors.builds = builds.reason;
    if (installStats.status === 'fulfilled') details.installStats = compactInstallStats(installStats.value);
    else details.errors.installStats = installStats.reason;
    if (driverStats.status === 'fulfilled') details.driverStats = compactDriverStats(driverStats.value);
    else details.errors.driverStats = driverStats.reason;
    if (liveBuild.status === 'fulfilled') details.liveBuild = liveBuild.value;
    else details.errors.liveBuild = liveBuild.reason;

    this.cache.set(appId, details);
    return details;
  }

  /** The live build of an app, from the last fetch while it is recent enough. */
  private async getBuildDetail(api: AthomApi, appId: string, buildId: number): Promise<BuildDetail | null> {
    const cached = this.buildDetails.get(appId);
    if (cached && cached.buildId === buildId && Date.now() - cached.fetchedAt < BUILD_DETAIL_MAX_AGE_MS) {
      return cached.build;
    }
    const build = compactBuildDetail(await api.getBuild(appId, buildId));
    this.buildDetails.set(appId, {buildId, build, fetchedAt: Date.now()});
    return build;
  }

  /** The cached details when they are younger than maxAgeMs, else fetches them. */
  async get(api: AthomApi, appData: AppData, maxAgeMs: number): Promise<AppDetails> {
    const cached = this.cache.get(appData.id);
    if (cached && Date.now() - cached.fetchedAt < maxAgeMs) return cached;
    return this.fetch(api, appData);
  }
}

function compactSuggestions(suggestions: Suggestion[]): Suggestion[] {
  if (!Array.isArray(suggestions)) return suggestions;
  return suggestions.map((suggestion) => ({
    id: suggestion?.id,
    suggestionText: suggestion?.suggestionText,
    createdAt: suggestion?.createdAt,
  }));
}

function compactBuilds(builds: BuildSummary[]): BuildSummary[] {
  if (!Array.isArray(builds)) return builds;
  return builds.map((build) => ({
    id: build?.id,
    crashes: build?.crashes,
    installs: build?.installs,
    version: build?.version,
    state: build?.state,
    createdAt: build?.createdAt,
    stateChangedAt: build?.stateChangedAt,
    platforms: build?.platforms,
  }));
}

function compactBuildDetail(build: BuildDetail | null): BuildDetail | null {
  if (!build || typeof build !== 'object') return build;
  return {id: build.id, version: build.version, state: build.state, changelog: build.changelog};
}

/** The points in original order whose index is in keep. */
function pick(points: StatPoint[], keep: Set<number>): StatPoint[] {
  return points.filter((_, index) => keep.has(index));
}

/** The indexes of the last two points with a number value: the 7 day trend. */
function lastNumbers(points: StatPoint[], count: number): number[] {
  const indexes: number[] = [];
  for (let i = points.length - 1; i >= 0 && indexes.length < count; i--) {
    if (typeof points[i]?.value === 'number') indexes.push(i);
  }
  return indexes;
}

/** The retention window for the widgets, plus the two points of the trend. */
function compactInstallStats(points: StatPoint[]): StatPoint[] {
  if (!Array.isArray(points)) return points;
  const cutoff = Date.now() - STATS_RETENTION_MS;
  const keep = new Set<number>(lastNumbers(points, 2));
  points.forEach((point, index) => {
    if (Date.parse(point?.date || '') >= cutoff) keep.add(index);
  });
  return pick(points, keep);
}

/**
 * Per driver only the latest count: the last point with a number value
 * (device count) and the newest dated point (widgets).
 */
function compactDriverStats(stats: Record<string, StatPoint[]>): Record<string, StatPoint[]> {
  if (!stats || typeof stats !== 'object') return stats;
  const compact: Record<string, StatPoint[]> = {};
  for (const [driverId, series] of Object.entries(stats)) {
    if (!Array.isArray(series)) {
      compact[driverId] = series;
      continue;
    }
    const keep = new Set<number>(lastNumbers(series, 1));
    let newest = -1;
    let newestTime = -Infinity;
    series.forEach((point, index) => {
      const time = Date.parse(point?.date || '');
      if (Number.isFinite(time) && Number.isFinite(Number(point?.value)) && time >= newestTime) {
        newest = index;
        newestTime = time;
      }
    });
    if (newest >= 0) keep.add(newest);
    compact[driverId] = pick(series, keep);
  }
  return compact;
}

export default AppDetailsCache;
