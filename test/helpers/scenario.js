'use strict';

/**
 * Two accounts, one Developer Organization both belong to, and five apps:
 * - app.one    account A, live and test build, crashes, suggestions
 * - app.two    account A, only a test build
 * - app.three  account A, deleted later
 * - org.app    organization org1, listed by id only
 * - app.five   account B (its device starts on account A's token)
 */

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-11-01T10:00:00.000Z');

const iso = (ms) => new Date(ms).toISOString();

function build(id, version, extra = {}) {
  return {
    _id: `b${id}`,
    id,
    version,
    state: 'live',
    crashes: 0,
    installs: 0,
    installsLocal: 0,
    installsCloud: 0,
    stateChangedAt: iso(T0 - 20 * DAY),
    brandColor: '#123456',
    imageLarge: `/images/${id}-large.png`,
    imageSmall: `/images/${id}-small.png`,
    name: {en: 'Unnamed', nl: 'Naamloos'},
    icon: `/icons/${id}.svg`,
    ...extra,
  };
}

function series(days, start, step) {
  return Array.from({length: days}, (_, index) => ({
    date: iso(T0 - (days - 1 - index) * DAY - 10 * 60 * 60 * 1000),
    value: start + index * step,
  }));
}

function buildSummary(id, version, state, crashes, createdAt) {
  return {
    id, version, state, crashes, installs: 1, createdAt, stateChangedAt: createdAt, platforms: ['local'],
    // Fields the app does not use, as the real API returns them.
    sdk: 3, compatibility: '>=12.0.0', size: 123456, extraneous: 'x'.repeat(200),
  };
}

function buildDetail(id, version, state, changelog) {
  return {
    id, version, state,
    changelog: {en: changelog, nl: `NL ${changelog}`},
    readme: {en: 'Readme '.repeat(500), nl: 'Leesmij '.repeat(500)},
    permissions: ['homey:manager:api'],
  };
}

function crash(createdAt, message, count = 1) {
  return {count, homeyVersion: '12.4.0', stack: `Error: ${message}\n    at x (/app.js:1:1)\n${'    at y\n'.repeat(50)}`, createdAt, updatedAt: createdAt};
}

function createScenario() {
  const apps = {
    'app.one': {
      id: 'app.one',
      installs: 100, installsLocal: 70, installsCloud: 30, rating: 4.5, deleted: false,
      liveVersion: '1.2.0', testVersion: '1.3.0',
      liveBuildUpdatedAt: iso(T0 - 10 * DAY), testBuildUpdatedAt: iso(T0 - 2 * DAY),
      liveBuild: build(10, '1.2.0', {crashes: 3, installs: 90, name: {en: 'App One', nl: 'App Een'}}),
      testBuild: build(11, '1.3.0', {state: 'test', crashes: 1, installs: 10, name: {en: 'App One', nl: 'App Een'}}),
    },
    'app.two': {
      id: 'app.two',
      installs: 5, installsLocal: 5, installsCloud: 0, rating: null, deleted: false,
      liveVersion: null, testVersion: '0.1.0',
      liveBuild: null,
      testBuild: build(3, '0.1.0', {state: 'test', crashes: 0, installs: 5, name: {en: 'App Two'}}),
    },
    'app.three': {
      id: 'app.three',
      installs: 50, installsLocal: 50, installsCloud: 0, rating: 3, deleted: false,
      liveVersion: '2.0.0', testVersion: null,
      liveBuildUpdatedAt: iso(T0 - 100 * DAY),
      liveBuild: build(7, '2.0.0', {installs: 50, name: {en: 'App Three'}}),
      testBuild: null,
    },
    'org.app': {
      id: 'org.app',
      installs: 1000, installsLocal: 400, installsCloud: 600, rating: 4.8, deleted: false,
      liveVersion: '3.1.0', testVersion: '3.1.0',
      liveBuildUpdatedAt: iso(T0 - 30 * DAY),
      liveBuild: build(2, '3.1.0', {crashes: 7, installs: 1000, name: {en: 'Org App'}}),
      testBuild: build(2, '3.1.0', {crashes: 7, installs: 1000, name: {en: 'Org App'}}),
    },
    'app.five': {
      id: 'app.five',
      installs: 20, installsLocal: 20, installsCloud: 0, rating: 5, deleted: false,
      liveVersion: '1.0.0', testVersion: '1.0.0',
      liveBuildUpdatedAt: iso(T0 - 5 * DAY),
      liveBuild: build(1, '1.0.0', {installs: 20, name: {en: 'App Five'}}),
      testBuild: build(1, '1.0.0', {installs: 20, name: {en: 'App Five'}}),
    },
  };

  const details = {
    'app.one': {
      suggestions: [
        {id: 's1', suggestionText: 'Add dark mode', createdAt: iso(T0 - 3 * DAY)},
        {id: 's2', suggestionText: 'Support Zigbee', createdAt: iso(T0 - 1 * DAY)},
      ],
      builds: [
        buildSummary(9, '1.1.0', 'archived', 2, iso(T0 - 40 * DAY)),
        buildSummary(10, '1.2.0', 'live', 3, iso(T0 - 12 * DAY)),
        buildSummary(11, '1.3.0', 'test', 1, iso(T0 - 2 * DAY)),
      ],
      installStats: series(60, 40, 1),
      driverStats: {receiver: series(60, 10, 1), speaker: series(60, 1, 0)},
      buildDetails: {
        10: buildDetail(10, '1.2.0', 'live', 'Fixed things'),
        12: buildDetail(12, '1.3.0', 'live', 'New things'),
      },
      crashes: {
        10: [crash(iso(T0 - 5 * DAY), 'Old crash', 3)],
        11: [crash(iso(T0 - 1 * DAY), 'Test crash')],
        12: [],
      },
    },
    'app.two': {
      suggestions: [],
      builds: [buildSummary(3, '0.1.0', 'test', 0, iso(T0 - 4 * DAY))],
      installStats: [],
      driverStats: {},
      buildDetails: {},
      crashes: {3: []},
    },
    'app.three': {
      suggestions: [],
      builds: [buildSummary(7, '2.0.0', 'live', 0, iso(T0 - 100 * DAY))],
      installStats: series(5, 48, 0.5),
      driverStats: {sensor: series(5, 3, 0)},
      buildDetails: {7: buildDetail(7, '2.0.0', 'live', 'Initial')},
      crashes: {7: []},
    },
    'org.app': {
      suggestions: [{id: 'o1', suggestionText: 'Org idea', createdAt: iso(T0 - 9 * DAY)}],
      builds: [buildSummary(2, '3.1.0', 'live', 7, iso(T0 - 30 * DAY))],
      installStats: series(60, 900, 2),
      driverStats: {thing: series(60, 100, 1)},
      buildDetails: {2: buildDetail(2, '3.1.0', 'live', 'Org release')},
      crashes: {2: [crash(iso(T0 - 2 * DAY), 'Org crash', 7)]},
    },
    'app.five': {
      suggestions: [],
      builds: [buildSummary(1, '1.0.0', 'live', 0, iso(T0 - 5 * DAY))],
      installStats: series(10, 10, 1),
      driverStats: {},
      buildDetails: {1: buildDetail(1, '1.0.0', 'live', 'First')},
      crashes: {1: []},
    },
  };

  return {
    tokens: {
      tokA: {user: {_id: 'userA', fullname: 'Alice A', email: 'a@example.com'}, apps: ['app.one', 'app.two', 'app.three'], organizations: ['org1']},
      tokB: {user: {_id: 'userB', fullname: 'Bob B', email: 'b@example.com', avatar: {small: 'https://x/b.png'}}, apps: ['app.five'], organizations: ['org1']},
    },
    organizations: {org1: {id: 'org1', name: 'Org One', apps: ['org.app']}},
    apps,
    details,
    failures: [],
  };
}

/** The changes between the first and second poll: almost every trigger fires. */
function applyChanges(scenario, now) {
  const one = scenario.apps['app.one'];
  Object.assign(one, {installs: 110, installsCloud: 35, installsLocal: 75, rating: 4.0, liveVersion: '1.3.0', testVersion: '1.4.0', liveBuildUpdatedAt: iso(now - DAY)});
  one.liveBuild = build(12, '1.3.0', {crashes: 1, installs: 5, name: {en: 'App One', nl: 'App Een'}});
  one.testBuild = build(13, '1.4.0', {state: 'in_review', crashes: 0, installs: 0, name: {en: 'App One', nl: 'App Een'}});
  const d1 = scenario.details['app.one'];
  d1.builds.push(buildSummary(12, '1.3.0', 'live', 1, iso(now - 60 * 60 * 1000)), buildSummary(13, '1.4.0', 'in_review', 0, iso(now - 30 * 60 * 1000)));
  d1.builds.find((item) => item.id === 11).state = 'archived';
  d1.suggestions.push({id: 's3', suggestionText: 'More widgets', createdAt: iso(now - 5 * 60 * 1000)});
  d1.crashes[12] = [crash(iso(now - 10 * 60 * 1000), 'New crash')];
  d1.installStats.push({date: iso(now), value: 30});
  d1.driverStats.receiver.push({date: iso(now), value: 99});

  const two = scenario.apps['app.two'];
  two.testBuild = {...two.testBuild, state: 'reviewed_rejected'};

  scenario.apps['app.three'].deleted = true;

  const org = scenario.apps['org.app'];
  Object.assign(org, {installs: 990, installsCloud: 595, installsLocal: 395});
  org.liveBuild = {...org.liveBuild, crashes: 8};
  scenario.details['org.app'].crashes[2][0].count = 8;
}

module.exports = {createScenario, applyChanges, T0, DAY};
