import https from "https";
import {IncomingMessage} from "http";

interface RequestOptions {
  method: string;
  hostname: string;
  path: string;
  headers: { [key: string]: string };
}

const MAX_REDIRECTS = 5;

/**
 * One connection pool for every client. Few sockets, kept open between the
 * calls of one poll: every TLS connection costs memory outside the JS heap,
 * and Homey counts the highest point.
 */
const agent = new https.Agent({keepAlive: true, maxSockets: 2, maxFreeSockets: 2, timeout: 30 * 1000});

export interface AppData {
  liveBuild: BuildData | null;
  liveVersion: string | null;
  testBuild: BuildData | null;
  testVersion: string | null;
  installs: number;
  installsLocal: number;
  installsCloud: number;
  rating: number | null;
  deleted: boolean;
  id: string;
  testBuildUpdatedAt?: string;
  liveBuildUpdatedAt?: string;
  // Set by getApps for apps that belong to a Developer Organization.
  organization?: OrganizationRef;
}

export interface OrganizationRef {
  id: string;
  name: string;
}

export interface OrganizationData {
  id: string;
  name?: string;
  apps?: Array<string | Partial<AppData>>;
}

export interface AppsResult {
  apps: AppData[];
  /** Organizations or organization apps that could not be loaded. */
  failures: string[];
}

interface BuildData {
  crashes: number;
  installs: number;
  installsLocal: number;
  installsCloud: number;
  state: string;
  version?: string;
  _id: string;
  id: number;
  stateChangedAt: string;
  brandColor: string;
  imageLarge: string;
  imageSmall: string;
  name: LocalizedData;
  icon: string;
  runtime?: string;
}

export interface LocalizedData {
  en?: string;
  nl?: string;
  de?: string;
  fr?: string;
  it?: string;
  sv?: string;
  no?: string;
  es?: string;
  da?: string;
  pl?: string;
}

export interface Suggestion {
  id: string;
  suggestionText: string;
  createdAt: string;
}

export interface BuildSummary {
  id: number;
  crashes: number;
  installs: number;
  version: string;
  state: string;
  createdAt: string;
  stateChangedAt: string;
  platforms: string[];
}

export interface BuildDetail {
  id: number;
  version: string;
  state: string;
  changelog?: LocalizedData;
  readme?: LocalizedData;
  permissions?: string[];
}

export interface CrashReport {
  count: number;
  homeyVersion?: string;
  /** Only the first line of the stack: the full stacks of a build can be megabytes. */
  stack: string;
  createdAt: string;
  updatedAt: string;
}

/** The crash reports of a build, or that they did not change since `etag`. */
export type CrashList =
    | { notModified: true, etag: string }
    | { notModified: false, etag?: string, crashes: CrashReport[] };

/** What a request answered besides its body. */
interface SendResult {
  status: number;
  etag?: string;
}

export interface StatPoint {
  date: string;
  value: number | null;
}

export interface UserInfo {
  id: string;
  fullname?: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  avatarUrl?: string;
}

interface RawUserResponse {
  _id?: string;
  id?: string;
  email?: string;
  firstname?: string;
  lastname?: string;
  fullname?: string;
  avatar?: { small?: string; medium?: string; large?: string };
}

export class AthomApi {
  private personalAccessToken: string;
  private delegatedJWT?: string;
  private delegatedJWTExpiresAt?: Date;

  constructor(personalAccessToken: string) {
    this.personalAccessToken = personalAccessToken;
  }

  public setPersonalAccessToken(personalAccessToken: string): void {
    this.personalAccessToken = personalAccessToken;
    this.delegatedJWT = undefined;
    this.delegatedJWTExpiresAt = undefined;
  }

  /**
   * The apps of the account itself plus the apps of every Developer
   * Organization the account belongs to. An organization that can't be
   * loaded is skipped, so it never hides the account's own apps.
   */
  public async getApps(): Promise<AppData[]> {
    return (await this.getAppsWithFailures()).apps;
  }

  /**
   * Like getApps, but also reports what could not be loaded, so callers can
   * tell a complete list from a partial one.
   */
  public async getAppsWithFailures(): Promise<AppsResult> {
    const ownApps = JSON.parse(await this.authedGet('/api/v1/app/me')) as AppData[];
    const apps = new Map<string, AppData>(ownApps.map((app) => [app.id, app]));
    const failures: string[] = [];

    let organizations: OrganizationData[] = [];
    try {
      organizations = await this.getOrganizations();
    } catch (error) {
      return {apps: ownApps, failures: [`organizations: ${(error as Error).message}`]};
    }

    for (const organization of organizations) {
      try {
        for (const app of await this.getOrganizationApps(organization.id, new Set(apps.keys()), failures)) {
          apps.set(app.id, app);
        }
      } catch (error) {
        // Skip this organization; the others and the account's own apps still load.
        failures.push(`organization ${organization.id}: ${(error as Error).message}`);
      }
    }

    return {apps: Array.from(apps.values()), failures};
  }

  public async getOrganizations(): Promise<OrganizationData[]> {
    const organizations = JSON.parse(await this.authedGet('/api/v1/org')) as OrganizationData[];
    return Array.isArray(organizations) ? organizations : [];
  }

  private async getOrganizationApps(
      organizationId: string,
      knownAppIds: Set<string>,
      failures: string[],
  ): Promise<AppData[]> {
    const organization = JSON.parse(
        await this.authedGet(`/api/v1/org/${encodeURIComponent(organizationId)}`),
    ) as OrganizationData;
    const ref: OrganizationRef = {id: organization.id ?? organizationId, name: organization.name ?? organizationId};

    const apps: AppData[] = [];
    for (const entry of Array.isArray(organization.apps) ? organization.apps : []) {
      const appId = typeof entry === 'string' ? entry : entry?.id;
      if (!appId || knownAppIds.has(appId)) continue;

      // The organization lists either full app objects or only their ids.
      try {
        const app = typeof entry === 'object' && typeof entry.installs === 'number'
            ? entry as AppData
            : JSON.parse(await this.authedGet(`/api/v1/app/${encodeURIComponent(appId)}`)) as AppData;
        apps.push({...app, organization: ref});
      } catch (error) {
        // Skip this app; the other apps of the organization still load.
        failures.push(`app ${appId}: ${(error as Error).message}`);
      }
    }
    return apps;
  }

  public async getUserInfo(): Promise<UserInfo> {
    const body = await this.request({
      method: 'GET',
      hostname: 'api.athom.com',
      path: '/user/me',
      headers: {
        'authorization': `Bearer ${this.personalAccessToken}`,
      },
    });
    const raw = JSON.parse(body) as RawUserResponse;
    return {
      id: raw._id ?? raw.id ?? '',
      fullname: raw.fullname,
      firstname: raw.firstname,
      lastname: raw.lastname,
      email: raw.email,
      avatarUrl: raw.avatar?.small ?? raw.avatar?.medium ?? raw.avatar?.large,
    };
  }

  public async getSuggestions(appId: string): Promise<Suggestion[]> {
    return JSON.parse(await this.authedGet(`/api/v1/app/${appId}/suggestion`)) as Suggestion[];
  }

  public async getBuilds(appId: string): Promise<BuildSummary[]> {
    return JSON.parse(await this.authedGet(`/api/v1/app/${appId}/build`)) as BuildSummary[];
  }

  public async getBuild(appId: string, buildId: number): Promise<BuildDetail> {
    return JSON.parse(await this.authedGet(`/api/v1/app/${appId}/build/${buildId}`)) as BuildDetail;
  }

  /**
   * The crash reports of a build, read one at a time as they arrive: the
   * list has no paging and can be megabytes, and only the first line of
   * every stack is kept. With the etag of an earlier answer, the API sends
   * nothing when the list did not change.
   */
  public async getBuildCrashes(appId: string, buildId: number, etag?: string): Promise<CrashList> {
    const crashes: CrashReport[] = [];
    const reader = new JsonArrayReader((item) => {
      const crash = item as Partial<CrashReport>;
      crashes.push({
        count: crash.count as number,
        homeyVersion: crash.homeyVersion,
        stack: firstLine(crash.stack),
        createdAt: crash.createdAt as string,
        updatedAt: crash.updatedAt as string,
      });
    });
    const result = await this.authedSend(
        `/api/v1/app/${appId}/build/${buildId}/crash`,
        (text) => reader.write(text),
        etag ? {'if-none-match': etag} : {},
    );
    if (result.status === 304) return {notModified: true, etag: result.etag ?? etag as string};
    reader.end();
    return {notModified: false, etag: result.etag, crashes};
  }

  public async getDriverStats(appId: string): Promise<Record<string, StatPoint[]>> {
    return JSON.parse(await this.authedGet(`/api/v1/app/${appId}/drivers/stats`)) as Record<string, StatPoint[]>;
  }

  public async getInstallStats(appId: string): Promise<StatPoint[]> {
    return JSON.parse(await this.authedGet(`/api/v1/app/${appId}/install/stats`)) as StatPoint[];
  }

  private async authedGet(path: string): Promise<string> {
    let body = '';
    await this.authedSend(path, (text) => {
      body += text;
    });
    return body;
  }

  private async authedSend(
      path: string,
      onText: (text: string) => void,
      headers: { [key: string]: string } = {},
  ): Promise<SendResult> {
    const jwt = await this.getDelegatedJWT();
    return this.send({
      method: 'GET',
      hostname: 'apps-api.athom.com',
      path,
      headers: {
        ...headers,
        'authorization': `Bearer ${jwt}`,
      },
    }, onText);
  }

  private async getDelegatedJWT(): Promise<string> {
    if (this.hasCachedDelegatedJWT()) {
      return this.delegatedJWT as string;
    }

    const body = await this.request({
      method: 'POST',
      hostname: 'api.athom.com',
      path: '/delegation/token?audience=apps',
      headers: {
        'authorization': `Bearer ${this.personalAccessToken}`,
      },
    });

    const jwt = JSON.parse(body) as string;
    this.delegatedJWT = jwt;
    this.delegatedJWTExpiresAt = AthomApi.parseJwtExpiry(jwt);

    return jwt;
  }

  private hasCachedDelegatedJWT(): boolean {
    if (this.delegatedJWT === undefined) return false;
    if (this.delegatedJWTExpiresAt === undefined) return true;
    return this.delegatedJWTExpiresAt > new Date();
  }

  private static parseJwtExpiry(jwt: string): Date | undefined {
    try {
      const payload = jwt.split('.')[1];
      if (!payload) return undefined;
      const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
      const parsed = JSON.parse(json) as { exp?: number };
      if (typeof parsed.exp === 'number') {
        return new Date((parsed.exp - 60) * 1000);
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  private async request(options: RequestOptions): Promise<string> {
    let body = '';
    await this.send(options, (text) => {
      body += text;
    });
    return body;
  }

  /**
   * Sends a request and hands the body to onText as it arrives, so a large
   * response never has to be in memory at once. Rejects on an error status
   * or an empty body; 304 Not Modified resolves without a body.
   */
  private send(options: RequestOptions, onText: (text: string) => void, redirects: number = 0): Promise<SendResult> {
    return new Promise((resolve, reject) => {
      const req = https.request({...options, agent}, (res: IncomingMessage) => {
        const status = res.statusCode;
        const location = res.headers.location;

        const etag = typeof res.headers.etag === 'string' ? res.headers.etag : undefined;
        if (status === 304) {
          res.resume();
          resolve({status, etag});
          return;
        }

        if (status !== undefined && status >= 300 && status < 400 && location && redirects < MAX_REDIRECTS) {
          res.resume();
          const url = new URL(location, `https://${options.hostname}${options.path}`);
          this.send({...options, hostname: url.hostname, path: `${url.pathname}${url.search}`}, onText, redirects + 1)
              .then(resolve, reject);
          return;
        }

        const ok = status !== undefined && status >= 200 && status < 300;
        let empty = true;
        let errorBody = '';
        let failed = false;
        res.setEncoding('utf8');

        res.on('data', (text: string) => {
          if (failed) return;
          if (text.length > 0) empty = false;
          if (!ok) {
            if (errorBody.length < 2000) errorBody += text;
            return;
          }
          try {
            onText(text);
          } catch (error) {
            failed = true;
            res.destroy();
            reject(error);
          }
        });

        res.on('end', () => {
          if (failed) return;
          if (!ok) {
            if (status === 401 || status === 403) {
              this.delegatedJWT = undefined;
              this.delegatedJWTExpiresAt = undefined;
            }
            return reject(new Error(`Request failed with status ${status}: ${errorBody || '<empty body>'}`));
          }

          if (empty) {
            return reject(new Error('Empty response body'));
          }

          resolve({status: status as number, etag});
        });

        res.on('error', reject);
      });

      req.on('error', reject);
      req.end();
    });
  }
}

/** The first non-empty line of a stack. */
export function firstLine(stack: string | undefined): string {
  if (!stack) return 'Unknown error';
  const line = stack.split('\n').map((l) => l.trim()).find((l) => l.length > 0);
  return line ?? 'Unknown error';
}

/**
 * Reads a JSON array of objects or arrays from text that arrives in pieces,
 * and hands over every element as soon as it is complete.
 */
export class JsonArrayReader {
  private started = false;
  private finished = false;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private pending = '';

  constructor(private onItem: (item: unknown) => void) {}

  write(text: string): void {
    let itemStart = this.depth > 0 ? 0 : -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === '\\') this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (this.depth === 0) {
        if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t') continue;
        if (this.finished) throw new Error('Unexpected data after the JSON array');
        if (!this.started) {
          if (ch !== '[') throw new Error('Expected a JSON array');
          this.started = true;
          continue;
        }
        if (ch === ',') continue;
        if (ch === ']') {
          this.finished = true;
          continue;
        }
        if (ch !== '{' && ch !== '[') throw new Error('Expected objects in the JSON array');
        itemStart = i;
        this.depth = 1;
        continue;
      }
      if (ch === '"') this.inString = true;
      else if (ch === '{' || ch === '[') this.depth++;
      else if (ch === '}' || ch === ']') {
        this.depth--;
        if (this.depth === 0) {
          const item = this.pending + text.slice(itemStart, i + 1);
          this.pending = '';
          itemStart = -1;
          this.onItem(JSON.parse(item));
        }
      }
    }
    if (this.depth > 0 && itemStart >= 0) this.pending += text.slice(itemStart);
  }

  end(): void {
    if (!this.finished) throw new Error('Incomplete JSON array');
  }
}

export default AthomApi;
