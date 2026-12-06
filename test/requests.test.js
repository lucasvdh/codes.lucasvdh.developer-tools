'use strict';

/** What the app fetches per poll, beyond what the snapshots show. */

const {test, mock} = require('node:test');
const assert = require('assert');
const {boot, takeState, load} = require('./helpers/harness');
const {createScenario, T0} = require('./helpers/scenario');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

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
  env.fake.takeRequests();
  return env;
}

const buildDetailRequests = (env) => env.fake.takeRequests()
    .filter((request) => /\/build\/\d+$/.test(request))
    .map((request) => request.split(' ').pop());

test('the live build detail is fetched once per build, and again after six hours', async (t) => {
  const env = await start(t);
  const one = env.scenario.apps['app.one'];

  mock.timers.setTime(T0 + 15 * MINUTE);
  await env.poll();
  assert.deepStrictEqual(buildDetailRequests(env), []);

  // A new live build: its changelog is fetched right away and fires with the trigger.
  mock.timers.setTime(T0 + 30 * MINUTE);
  one.liveBuild = {...one.liveBuild, id: 12};
  one.liveVersion = '1.3.0';
  await env.poll();
  assert.deepStrictEqual(buildDetailRequests(env), ['/api/v1/app/app.one/build/12']);
  const fired = takeState(env).fired.find((item) => item.card === 'app_live_version_changed');
  assert.deepStrictEqual(fired.tokens, {changelog: 'New things', version: '1.3.0'});

  mock.timers.setTime(T0 + 30 * MINUTE + 6 * HOUR);
  await env.poll();
  assert.deepStrictEqual(buildDetailRequests(env), ['/api/v1/app/app.one/build/12']);
});

test('a failed build detail is fetched again on the next poll', async (t) => {
  const env = await start(t);
  const one = env.scenario.apps['app.one'];

  mock.timers.setTime(T0 + 15 * MINUTE);
  one.liveBuild = {...one.liveBuild, id: 12};
  env.scenario.failures = ['/build/12'];
  await env.poll();
  assert.deepStrictEqual(buildDetailRequests(env).filter((path) => path.endsWith('/12')), ['/api/v1/app/app.one/build/12']);

  mock.timers.setTime(T0 + 30 * MINUTE);
  env.scenario.failures = [];
  await env.poll();
  assert.deepStrictEqual(buildDetailRequests(env), ['/api/v1/app/app.one/build/12']);
});

test('garbage collection can be forced', () => {
  const {collectGarbage} = load('lib/memory.js');
  assert.strictEqual(collectGarbage(), true);
  assert.strictEqual(collectGarbage(), true);
});
