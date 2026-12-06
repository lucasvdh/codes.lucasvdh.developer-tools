'use strict';

/**
 * Crash lists can be megabytes, so they are only fetched when needed: the
 * build or its crash count changed, or the last check is an hour old (logs
 * users submit by hand don't raise the crash count).
 */

const {test, mock} = require('node:test');
const assert = require('assert');
const {boot, takeState} = require('./helpers/harness');
const {createScenario, T0} = require('./helpers/scenario');

const MINUTE = 60 * 1000;

const crashRequests = (env) => env.fake.takeRequests().filter((request) => request.endsWith('/crash'));
const crashTriggers = (state) => state.fired.filter((item) => item.card === 'app_crash_report_received');

async function start(t) {
  mock.timers.enable({apis: ['Date'], now: T0});
  t.after(() => mock.timers.reset());
  const scenario = createScenario();
  scenario.tokens.tokA.organizations = [];
  const env = await boot({
    scenario,
    settings: {personal_access_tokens: [{id: 'pA', token: 'tokA', userId: 'userA', username: 'Alice A'}]},
    devices: [{driver: 'app', name: 'App One', data: {id: 'app.one'}, store: {id: 'app.one', pat_id: 'pA'}}],
  });
  t.after(() => env.close());
  takeState(env);
  return env;
}

test('fetches the crash list once at start, then only when it can have changed', async (t) => {
  const env = await start(t);
  const {scenario} = env;
  const one = scenario.apps['app.one'];
  // Started without a check: fetched (once per startup poll).
  env.fake.takeRequests();

  mock.timers.setTime(T0 + 15 * MINUTE);
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), [], 'nothing changed: not fetched');

  // A new crash raises the count: fetched, and the trigger fires.
  mock.timers.setTime(T0 + 30 * MINUTE);
  one.liveBuild = {...one.liveBuild, crashes: 4};
  scenario.details['app.one'].crashes[10].push({count: 1, homeyVersion: '12.4.0', stack: 'Error: fresh\n at a', createdAt: new Date(Date.now() - MINUTE).toISOString()});
  await env.poll();
  assert.strictEqual(crashRequests(env).length, 1);
  assert.deepStrictEqual(crashTriggers(takeState(env)).map((item) => item.tokens.error_message), ['Error: fresh']);

  // A log submitted by hand doesn't raise the count: picked up by the hourly check.
  mock.timers.setTime(T0 + 45 * MINUTE);
  scenario.details['app.one'].crashes[10].push({count: 1, homeyVersion: '12.4.0', stack: 'Manual log', createdAt: new Date(Date.now() - MINUTE).toISOString()});
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), []);
  assert.deepStrictEqual(crashTriggers(takeState(env)), []);

  mock.timers.setTime(T0 + 91 * MINUTE);
  await env.poll();
  assert.strictEqual(crashRequests(env).length, 1);
  assert.deepStrictEqual(crashTriggers(takeState(env)).map((item) => item.tokens.error_message), ['Manual log']);

  // A new live build: fetched right away.
  mock.timers.setTime(T0 + 106 * MINUTE);
  one.liveBuild = {...one.liveBuild, id: 12};
  await env.poll();
  assert.deepStrictEqual(crashRequests(env).map((request) => request.split(' ').pop()), ['/api/v1/app/app.one/build/12/crash']);
});

test('a failed crash fetch is retried on the next poll', async (t) => {
  const env = await start(t);
  const {scenario} = env;
  env.fake.takeRequests();

  mock.timers.setTime(T0 + 15 * MINUTE);
  scenario.apps['app.one'].liveBuild = {...scenario.apps['app.one'].liveBuild, crashes: 5};
  scenario.failures = ['/crash'];
  await env.poll();
  assert.strictEqual(crashRequests(env).length, 1);

  mock.timers.setTime(T0 + 30 * MINUTE);
  scenario.failures = [];
  await env.poll();
  assert.strictEqual(crashRequests(env).length, 1);

  mock.timers.setTime(T0 + 45 * MINUTE);
  await env.poll();
  assert.deepStrictEqual(crashRequests(env), []);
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
