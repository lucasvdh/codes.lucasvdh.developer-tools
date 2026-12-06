'use strict';

/**
 * A fake of the Athom APIs the app calls, driven by a scenario object the
 * tests change between polls. It replaces AthomApi#send, the one place
 * where the app does HTTP, and hands over bodies in small pieces the way
 * a network does.
 */

const crypto = require('crypto');

const DAY = 24 * 60 * 60 * 1000;

/** A JWT whose signature part names the token it was made for. */
function fakeJwt(expiresAtMs, token) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({alg: 'none'})}.${encode({exp: Math.floor(expiresAtMs / 1000)})}.${token}`;
}

class FakeAthom {
  constructor(scenario) {
    this.scenario = scenario;
    this.inflight = 0;
    this.requests = [];
  }

  install(AthomApi) {
    const fake = this;
    this.original = AthomApi.prototype.send;
    this.AthomApi = AthomApi;
    AthomApi.prototype.send = function send(options, onText) {
      return fake.handle(this, options, onText);
    };
  }

  uninstall() {
    if (this.AthomApi) this.AthomApi.prototype.send = this.original;
  }

  /** Requests made since the last call, as "METHOD host path", plus " 304" when not modified. */
  takeRequests() {
    const requests = this.requests;
    this.requests = [];
    return requests;
  }

  handle(client, options, onText) {
    this.inflight++;
    const auth = String(options.headers?.authorization || '').replace(/^Bearer /, '');
    const request = `${options.method} ${options.hostname} ${options.path}`;
    return new Promise((resolve, reject) => {
      setImmediate(() => {
        this.inflight--;
        try {
          const body = this.respond(options, auth);
          if (!body) throw new Error('Empty response body');
          const etag = `W/"${crypto.createHash('sha1').update(body).digest('hex')}"`;
          if (options.headers?.['if-none-match'] === etag) {
            this.requests.push(`${request} 304`);
            resolve({status: 304, etag});
            return;
          }
          this.requests.push(request);
          for (let i = 0; i < body.length; i += FakeAthom.CHUNK) onText(body.slice(i, i + FakeAthom.CHUNK));
          resolve({status: 200, etag});
        } catch (error) {
          this.requests.push(request);
          reject(error);
        }
      });
    });
  }

  tokenFor(auth) {
    const token = auth.includes('.') ? auth.split('.').pop() : auth;
    const account = this.scenario.tokens[token];
    if (!account) throw new Error('Request failed with status 401: unauthorized');
    return {token, account};
  }

  respond(options, auth) {
    const {scenario} = this;
    const path = options.path;
    const fail = scenario.failures?.find((pattern) => path.includes(pattern));
    if (fail) throw new Error(`Request failed with status 500: ${fail}`);

    if (options.hostname === 'api.athom.com') {
      const {token, account} = this.tokenFor(auth);
      if (path === '/delegation/token?audience=apps') {
        return JSON.stringify(fakeJwt(Date.now() + DAY, token));
      }
      if (path === '/user/me') return JSON.stringify(account.user);
      throw new Error(`Request failed with status 404: ${path}`);
    }

    const {account} = this.tokenFor(auth);
    const json = (value) => JSON.stringify(value);
    let match;

    if (path === '/api/v1/app/me') return json(account.apps.map((id) => scenario.apps[id]));
    if (path === '/api/v1/org') return json(account.organizations.map((id) => ({id, name: scenario.organizations[id].name})));
    if ((match = path.match(/^\/api\/v1\/org\/([^/]+)$/))) {
      const organization = scenario.organizations[decodeURIComponent(match[1])];
      if (!organization) throw new Error('Request failed with status 404: org');
      return json({id: organization.id, name: organization.name, apps: organization.apps});
    }
    if ((match = path.match(/^\/api\/v1\/app\/([^/]+)(\/.*)?$/))) {
      const appId = decodeURIComponent(match[1]);
      const rest = match[2] || '';
      const app = scenario.apps[appId];
      const details = scenario.details[appId];
      if (!app) throw new Error('Request failed with status 404: app');
      if (rest === '') return json(app);
      if (rest === '/suggestion') return json(details.suggestions);
      if (rest === '/build') return json(details.builds);
      if (rest === '/install/stats') return json(details.installStats);
      if (rest === '/drivers/stats') return json(details.driverStats);
      if ((match = rest.match(/^\/build\/(\d+)\/crash$/))) return json(details.crashes[match[1]] || []);
      if ((match = rest.match(/^\/build\/(\d+)$/))) {
        const build = details.buildDetails[match[1]];
        if (!build) throw new Error('Request failed with status 404: build');
        return json(build);
      }
    }
    throw new Error(`Request failed with status 404: ${path}`);
  }
}

// Odd, so pieces end inside strings, escapes and numbers.
FakeAthom.CHUNK = 37;

module.exports = {FakeAthom, fakeJwt};
