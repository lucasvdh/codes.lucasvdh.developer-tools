'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const {createHomey, installHomeyModule, clone} = require('./fake-homey');
const {FakeAthom} = require('./fake-athom');

const ROOT = path.resolve(__dirname, '..', '..');
const BUILD = path.join(ROOT, '.homeybuild');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));

installHomeyModule();

const load = (file) => require(path.join(BUILD, file));

function driverCapabilities(id) {
  return manifest.drivers.find((driver) => driver.id === id).capabilities;
}

async function idle(fake, ticks = 25) {
  let quiet = 0;
  while (quiet < ticks) {
    await new Promise((resolve) => setImmediate(resolve));
    quiet = fake.inflight === 0 ? quiet + 1 : 0;
  }
}

/**
 * Starts the app the way Homey does: the App, then each driver, then its
 * devices. Returns everything a test needs to drive and inspect it.
 */
async function boot({scenario, settings, devices, language}) {
  const {AthomApi} = load('lib/AthomApi.js');
  const fake = new FakeAthom(scenario);
  fake.install(AthomApi);

  const homey = createHomey({manifest, settings, language});
  const AppClass = load('app.js');
  const app = new AppClass({homey});
  homey.app = app;

  const drivers = {};
  for (const id of ['app', 'overview']) {
    const DriverClass = load(`drivers/${id}/driver.js`);
    drivers[id] = new DriverClass({homey, id});
    homey.drivers.byId[id] = drivers[id];
  }

  await app.onInit();
  for (const id of ['app', 'overview']) {
    await drivers[id].onInit();
    const DeviceClass = load(`drivers/${id}/device.js`);
    for (const spec of devices.filter((item) => item.driver === id)) {
      const device = new DeviceClass({
        homey,
        driver: drivers[id],
        name: spec.name,
        data: spec.data,
        store: spec.store,
        capabilities: spec.capabilities ?? driverCapabilities(id),
      });
      drivers[id].devices.push(device);
      await device.onInit();
    }
  }
  await idle(fake);

  const env = {homey, app, drivers, fake, scenario, AthomApi};
  env.poll = async () => {
    await drivers.app.updateDevices();
    await idle(fake);
  };
  env.close = () => fake.uninstall();
  return env;
}

function deviceState(device) {
  const capabilities = {};
  for (const id of [...device.getCapabilities()].sort()) capabilities[id] = device.values[id] ?? null;
  const options = {};
  for (const id of Object.keys(device.options).sort()) options[id] = device.options[id];
  return {
    id: device.getData().id,
    name: device.getName(),
    available: device.available,
    unavailableMessage: device.unavailableMessage,
    capabilities,
    options,
    store: sortKeys(device.store),
  };
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  }
  return value;
}

/**
 * Everything the app made visible since the last call: Flow triggers (in a
 * stable order), Flow tokens, settings and devices.
 */
function takeState(env, {omitSettings = []} = {}) {
  const {homey, drivers} = env;
  const fired = homey.flow.fired
      .map((item) => JSON.stringify(sortKeys(item)))
      .sort()
      .map((item) => JSON.parse(item));
  homey.flow.fired = [];
  const errors = homey.errors.length;
  homey.errors = [];

  const settings = {};
  for (const key of homey.settings.getKeys().sort()) {
    if (!omitSettings.includes(key)) settings[key] = sortKeys(homey.settings.get(key));
  }
  const tokens = {};
  for (const id of Object.keys(homey.flow.tokens).sort()) tokens[id] = homey.flow.tokens[id].value;

  return clone({
    fired,
    errors,
    tokens,
    settings,
    devices: Object.fromEntries(Object.entries(drivers).map(([id, driver]) => [id, driver.getDevices().map(deviceState)])),
  });
}

const SNAPSHOT_DIR = path.join(__dirname, '..', '__snapshots__');

/** Compares with test/__snapshots__/<name>.json; UPDATE_SNAPSHOTS=1 writes it. */
function matchSnapshot(name, value) {
  const file = path.join(SNAPSHOT_DIR, `${name}.json`);
  const actual = JSON.parse(JSON.stringify(value));
  if (process.env.UPDATE_SNAPSHOTS === '1' || !fs.existsSync(file)) {
    fs.mkdirSync(SNAPSHOT_DIR, {recursive: true});
    fs.writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(actual, expected, `Snapshot ${name} differs`);
}

module.exports = {boot, idle, takeState, matchSnapshot, load, manifest, ROOT};
