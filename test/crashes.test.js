'use strict';

/**
 * Crash lists can be megabytes. Every poll asks for the list with the etag
 * of the last answer, so it is only sent again when it changed; a new crash
 * or a log submitted by hand still fires on the next poll.
 */

const {test, mock} = require('node:test');
const assert = require('assert');
const {boot, takeState} = require('./helpers/harness');
const {createScenario, T0} = require('./helpers/scenario');

const MINUTE = 60 * 1000;

/** The crash list requests since the last call: "path" when sent, "path 304" when not modified. */
const crashRequests = (env) => env.fake.takeRequests()
    .filter((request) => /\/crash( 304)?$/.test(request))
    .map((request) => request.split(' ').slice(2).join(' '));
const crashTriggers = (state) => state.fired.filter((item) => item.card === 'app_crash_report_received');

async function start(t, store = {}) {
  mock.timers.enable({apis: ['Date'], now: T0});
  t.after(() => mock.timers.reset());
  const scenario = createScenario();
  scenario.tokens.tokA.organizations = [];
  const env = await boot({
    scenario,
    settings: {personal_access_tokens: [{id: 'pA', token: 'tokA', userId: 'userA', username: 'Alice A'}]},
    devices: [{driver: 'app', name: 'App One', data: {id: 'app.one'}, store: {id: 'app.one', pat_id: 'pA', ...store}}],
  });
  t.after(() => env.close());
  return env;
}

const LIST = '/api/v1/app/app.one/build/10/crash';

test('the crash list is only sent again when it changed', async (t) => {
  const env = await start(t);
  const {scenario} = env;
  const one = scenario.apps['app.one'];
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  takeState(env);

  mock.timers.setTime(T0 + 15 * MINUTE);
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [`${LIST} 304`]);
  assert.deepStrictEqual(crashTriggers(takeState(env)), []);

  // A new crash: sent, and the trigger fires.
  mock.timers.setTime(T0 + 30 * MINUTE);
  one.liveBuild = {...one.liveBuild, crashes: 4};
  scenario.details['app.one'].crashes[10].push({count: 1, homeyVersion: '12.4.0', stack: 'Error: fresh\n at a', createdAt: new Date(Date.now() - MINUTE).toISOString()});
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  assert.deepStrictEqual(crashTriggers(takeState(env)).map((item) => item.tokens.error_message), ['Error: fresh']);

  // A log submitted by hand doesn't raise the crash count, but changes the list.
  mock.timers.setTime(T0 + 45 * MINUTE);
  scenario.details['app.one'].crashes[10].push({count: 1, homeyVersion: '12.4.0', stack: 'Manual log', createdAt: new Date(Date.now() - MINUTE).toISOString()});
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  assert.deepStrictEqual(crashTriggers(takeState(env)).map((item) => item.tokens.error_message), ['Manual log']);

  // A crash that happens again only raises its count: sent, no new report.
  mock.timers.setTime(T0 + 60 * MINUTE);
  scenario.details['app.one'].crashes[10][0].count++;
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  assert.deepStrictEqual(crashTriggers(takeState(env)), []);

  // A new live build: fetched without the etag of the old one.
  mock.timers.setTime(T0 + 75 * MINUTE);
  one.liveBuild = {...one.liveBuild, id: 12};
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), ['/api/v1/app/app.one/build/12/crash']);
});

test('the etag survives a restart, so starting does not download every crash list', async (t) => {
  const first = await start(t);
  const store = first.drivers.app.getDevices()[0].getStore();
  first.close();
  mock.timers.reset();

  const env = await start(t, store);
  assert.deepStrictEqual(crashRequests(env), [`${LIST} 304`]);
});

test('a crash check stored by an earlier version leads to one download', async (t) => {
  const env = await start(t, {crash_check: {buildId: 10, crashes: 3, checkedAt: T0}});
  assert.deepStrictEqual(crashRequests(env), [LIST]);
});

test('a failed crash fetch is retried on the next poll', async (t) => {
  const env = await start(t);
  const {scenario} = env;
  crashRequests(env);

  mock.timers.setTime(T0 + 15 * MINUTE);
  scenario.details['app.one'].crashes[10].push({count: 1, homeyVersion: '12.4.0', stack: 'Error: later', createdAt: new Date(Date.now() - MINUTE).toISOString()});
  scenario.failures = ['/crash'];
  takeState(env);
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  assert.deepStrictEqual(crashTriggers(takeState(env)), []);

  mock.timers.setTime(T0 + 30 * MINUTE);
  scenario.failures = [];
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [LIST]);
  assert.deepStrictEqual(crashTriggers(takeState(env)).map((item) => item.tokens.error_message), ['Error: later']);
});

test('polls asked for while one runs wait for it instead of running alongside', async (t) => {
  const env = await start(t);
  env.fake.takeRequests();
  let running = 0;
  let most = 0;
  const original = env.drivers.app.poll.bind(env.drivers.app);
  env.drivers.app.poll = async (...args) => {
    running++;
    most = Math.max(most, running);
    try {
      return await original(...args);
    } finally {
      running--;
    }
  };
  await Promise.all([env.drivers.app.updateDevices(), env.drivers.app.updateDevices(), env.drivers.app.updateDevices()]);
  assert.strictEqual(most, 1);
  // The first poll plus one for the requests made while it ran.
  const appLists = env.fake.takeRequests().filter((request) => request.endsWith('/api/v1/app/me'));
  assert.strictEqual(appLists.length, 2);
});
