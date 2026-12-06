'use strict';

/**
 * End-to-end behaviour of the app over a series of polls: what the devices
 * show, which Flow cards fire, the Flow tokens, the settings and what the
 * dashboard widgets return. Compared against snapshots in test/__snapshots__.
 */

const {test, mock} = require('node:test');
const path = require('path');
const {boot, takeState, matchSnapshot, ROOT} = require('./helpers/harness');
const {createScenario, applyChanges, T0} = require('./helpers/scenario');

const MINUTE = 60 * 1000;

function initialSettings() {
  return {
    personal_access_tokens: [
      {id: 'pA', token: 'tokA', userId: 'userA', username: 'Alice A', email: 'a@example.com'},
      // Without account info, so the driver fetches /user/me for it.
      {id: 'pB', token: 'tokB'},
    ],
  };
}

function initialDevices() {
  const appDevice = (id, patId, name) => ({driver: 'app', name, data: {id}, store: {id, pat_id: patId}});
  return [
    appDevice('app.one', 'pA', 'App One'),
    appDevice('app.two', 'pA', 'App Two'),
    appDevice('app.three', 'pA', 'App Three'),
    appDevice('org.app', 'pB', 'Org App'),
    // On the wrong token: the driver moves it to the token that can see it.
    appDevice('app.five', 'pA', 'App Five'),
    {
      driver: 'overview', name: 'Overview A',
      data: {id: 'overview-userA'},
      store: {id: 'userA', pat_id: 'pA', organization_ids: []},
      capabilities: ['installs', 'installs_cloud', 'installs_local', 'app_count'],
    },
    {
      // Paired before organizations could be chosen: counts every app.
      driver: 'overview', name: 'Overview B',
      data: {id: 'overview-userB'},
      store: {id: 'userB', pat_id: 'pB'},
      capabilities: ['installs', 'installs_cloud', 'installs_local'],
    },
  ];
}

const WIDGETS = {
  'install-overview': [{}, {sort: 'growth', limit: 4}, {sort: 'name', limit: 20}],
  'install-trend': [{range: '24h'}, {range: '7d'}, {range: '30d'}],
  milestones: [{count: 8}],
  'app-spotlight': [{appId: 'app.one'}, {appId: 'org.app'}],
  'organization-overview': [{range: '7d'}, {range: '30d', sort: 'growth'}],
  'recent-changes': [{range: '24h'}, {range: '7d', filter: 'releases'}, {range: '30d', filter: 'activity'}],
};

async function widgetOutputs(env) {
  const out = {};
  for (const device of env.drivers.overview.getDevices()) {
    for (const [widget, queries] of Object.entries(WIDGETS)) {
      const api = require(path.join(ROOT, 'widgets', widget, 'api.js'));
      for (const query of queries) {
        const key = `${device.getName()} ${widget} ${JSON.stringify(query)}`;
        try {
          out[key] = await api.getData({homey: env.homey, query: {deviceId: device.getId(), ...query}});
        } catch (error) {
          out[key] = {error: error.message};
        }
      }
    }
  }
  const listeners = env.homey.dashboards.listeners;
  out.autocompleteDevice = await listeners['app-spotlight.device']('');
  out.autocompleteApp = await listeners['app-spotlight.app']('app', {device: {id: 'device:overview-userB'}});
  return out;
}

async function conditions(env) {
  const out = {};
  const args = {crashes: 0, installs: 50, rating: 4.2, days: 7, devices: 5};
  for (const device of env.drivers.app.getDevices()) {
    for (const [id, listener] of Object.entries(env.homey.flow.conditions)) {
      out[`${device.getData().id} ${id}`] = await listener({device, ...args});
    }
  }
  return out;
}

test('polls, triggers, devices and widgets', async (t) => {
  mock.timers.enable({apis: ['Date'], now: T0});
  t.after(() => mock.timers.reset());

  const scenario = createScenario();
  const env = await boot({scenario, settings: initialSettings(), devices: initialDevices()});
  t.after(() => env.close());

  matchSnapshot('1-startup', takeState(env));

  mock.timers.setTime(T0 + 15 * MINUTE);
  applyChanges(scenario, Date.now());
  await env.poll();
  matchSnapshot('2-changes', takeState(env));

  mock.timers.setTime(T0 + 30 * MINUTE);
  await env.poll();
  matchSnapshot('3-quiet', takeState(env));

  // An organization that can't be loaded: devices still update, the totals don't.
  mock.timers.setTime(T0 + 45 * MINUTE);
  scenario.failures = ['/api/v1/org/org1'];
  Object.assign(scenario.apps['app.one'], {installs: 120, installsLocal: 85});
  await env.poll();
  matchSnapshot('4-incomplete', takeState(env));

  // Leaving organization apps out of the totals moves them without triggers.
  mock.timers.setTime(T0 + 60 * MINUTE);
  scenario.failures = [];
  env.homey.settings.set('include_organization_apps', false);
  await env.poll();
  matchSnapshot('5-without-organizations', takeState(env));

  // Next day: a new crash on app one and the developer data refreshes.
  mock.timers.setTime(T0 + 24 * 60 * MINUTE);
  const one = scenario.apps['app.one'];
  one.liveBuild = {...one.liveBuild, crashes: 2};
  scenario.details['app.one'].crashes[12].push({
    count: 1, homeyVersion: '12.5.0', stack: 'TypeError: boom\n    at z', createdAt: new Date(Date.now() - MINUTE).toISOString(),
  });
  await env.poll();
  matchSnapshot('6-next-day', takeState(env));

  matchSnapshot('widgets', await widgetOutputs(env));
  matchSnapshot('conditions', await conditions(env));
});
