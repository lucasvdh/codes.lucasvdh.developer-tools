'use strict';

/**
 * A small stand-in for the Homey Apps SDK v3, enough to run the app, its
 * drivers and devices in Node. It records what the app does (capability
 * values, store, settings, Flow triggers and tokens) so tests can compare it.
 */

const Module = require('module');
const {EventEmitter} = require('events');

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

class SimpleClass extends EventEmitter {
  log() {}
  error(...args) {
    if (this.homey) this.homey.errors.push(args.map((arg) => (arg instanceof Error ? arg.message : arg)));
  }
}

class App extends SimpleClass {
  constructor({homey}) {
    super();
    this.homey = homey;
  }
}

class Driver extends SimpleClass {
  constructor({homey, id}) {
    super();
    this.homey = homey;
    this.id = id;
    this.devices = [];
  }

  getDevices() {
    return this.devices.filter((device) => !device.deleted);
  }
}

class Device extends SimpleClass {
  constructor({homey, driver, name, data, store, capabilities}) {
    super();
    this.homey = homey;
    this.driver = driver;
    this.name = name;
    this.data = clone(data);
    this.store = clone(store || {});
    this.capabilities = [...(capabilities || [])];
    this.values = {};
    this.options = {};
    this.available = true;
    this.unavailableMessage = null;
  }

  getId() { return `device:${this.data.id}`; }
  getName() { return this.name; }
  getData() { return this.data; }
  getStore() { return clone(this.store); }
  getStoreKeys() { return Object.keys(this.store); }
  getStoreValue(key) { return clone(this.store[key]); }

  async setStoreValue(key, value) {
    this.homey.counters.storeWrites++;
    this.store[key] = clone(value);
  }

  getCapabilities() { return [...this.capabilities]; }
  hasCapability(id) { return this.capabilities.includes(id); }

  async addCapability(id) {
    if (!this.capabilities.includes(id)) this.capabilities.push(id);
  }

  async removeCapability(id) {
    this.capabilities = this.capabilities.filter((item) => item !== id);
    delete this.values[id];
    delete this.options[id];
  }

  getCapabilityValue(id) {
    if (!this.hasCapability(id)) throw new Error(`Invalid capability: ${id}`);
    return this.values[id] === undefined ? null : this.values[id];
  }

  async setCapabilityValue(id, value) {
    if (!this.hasCapability(id)) throw new Error(`Invalid capability: ${id}`);
    this.values[id] = value;
  }

  getCapabilityOptions(id) {
    if (!this.hasCapability(id)) throw new Error(`Invalid capability: ${id}`);
    return clone(this.options[id] || {});
  }

  async setCapabilityOptions(id, options) {
    if (!this.hasCapability(id)) throw new Error(`Invalid capability: ${id}`);
    this.homey.counters.capabilityOptionWrites++;
    this.options[id] = {...(this.options[id] || {}), ...clone(options)};
  }

  getAvailable() { return this.available; }

  async setAvailable() {
    this.available = true;
    this.unavailableMessage = null;
  }

  async setUnavailable(message) {
    this.available = false;
    this.unavailableMessage = message || null;
  }

  async onInit() {}
}

class Settings extends EventEmitter {
  constructor(values) {
    super();
    this.values = clone(values || {});
  }

  get(key) { return clone(this.values[key]) ?? null; }

  set(key, value) {
    this.values[key] = clone(value);
    this.emit('set', key);
  }

  getKeys() { return Object.keys(this.values); }
}

class Flow {
  constructor(homey, manifest) {
    this.homey = homey;
    const flow = manifest.flow || {};
    this.triggerIds = new Set((flow.triggers || []).map((card) => card.id));
    this.conditionIds = new Set((flow.conditions || []).map((card) => card.id));
    this.deviceTriggerIds = new Set((flow.triggers || [])
        .filter((card) => (card.args || []).some((arg) => arg.type === 'device'))
        .map((card) => card.id));
    this.fired = [];
    this.tokens = {};
    this.conditions = {};
  }

  getDeviceTriggerCard(id) {
    if (!this.deviceTriggerIds.has(id)) throw new Error(`Invalid device trigger card: ${id}`);
    return {
      trigger: async (device, tokens, state) => {
        this.fired.push({card: id, device: device.getData().id, tokens: clone(tokens || {}), state: clone(state)});
      },
    };
  }

  getTriggerCard(id) {
    if (!this.triggerIds.has(id) || this.deviceTriggerIds.has(id)) throw new Error(`Invalid trigger card: ${id}`);
    return {
      trigger: async (tokens, state) => {
        this.fired.push({card: id, tokens: clone(tokens || {}), state: clone(state)});
      },
    };
  }

  getConditionCard(id) {
    if (!this.conditionIds.has(id)) throw new Error(`Invalid condition card: ${id}`);
    const card = {registerRunListener: (listener) => { this.conditions[id] = listener; return card; }};
    return card;
  }

  async createToken(id, options) {
    const token = {
      id,
      value: options.value,
      setValue: async (value) => { token.value = value; },
    };
    this.tokens[id] = token;
    return token;
  }
}

class Dashboards {
  constructor() {
    this.listeners = {};
  }

  getWidget(id) {
    return {
      registerSettingAutocompleteListener: (setting, listener) => {
        this.listeners[`${id}.${setting}`] = listener;
      },
    };
  }
}

function createHomey({manifest, settings, language = 'en'}) {
  const homey = {
    manifest,
    errors: [],
    intervals: [],
    counters: {storeWrites: 0, capabilityOptionWrites: 0},
    settings: new Settings(settings),
    i18n: {getLanguage: () => language},
    clock: {getTimezone: () => 'Europe/Amsterdam'},
    dashboards: new Dashboards(),
    drivers: {
      byId: {},
      getDriver(id) {
        const driver = this.byId[id];
        if (!driver) throw new Error(`Invalid driver: ${id}`);
        return driver;
      },
    },
    __: (key, tokens) => (tokens ? `${key} ${JSON.stringify(tokens)}` : key),
    log() {},
    error(...args) { homey.errors.push(args); },
    // Timeouts run on the next turn, so retries and delayed work don't slow the tests.
    setTimeout: (callback) => setImmediate(callback),
    clearTimeout: (handle) => clearImmediate(handle),
    setInterval: (callback, ms) => {
      const handle = {callback, ms};
      homey.intervals.push(handle);
      return handle;
    },
    clearInterval: (handle) => {
      homey.intervals = homey.intervals.filter((item) => item !== handle);
    },
  };
  homey.flow = new Flow(homey, manifest);
  return homey;
}

let installed = false;

/** Makes require('homey') return this fake SDK. */
function installHomeyModule() {
  if (installed) return;
  installed = true;
  const fake = {App, Driver, Device, SimpleClass};
  const originalLoad = Module._load;
  Module._load = function load(request, parent, isMain) {
    if (request === 'homey') return fake;
    return originalLoad.call(this, request, parent, isMain);
  };
}

module.exports = {App, Driver, Device, createHomey, installHomeyModule, clone};
