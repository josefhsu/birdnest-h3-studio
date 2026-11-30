import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync as read} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const sql = new DatabaseSync(':memory:');
for (const file of ['0001_colab_controller', '0005_gpu_clock']) {
  if (file.startsWith('0001')) sql.exec('CREATE TABLE songyin_jobs (id TEXT PRIMARY KEY)');
  sql.exec(read('drizzle/' + file + '.sql', 'utf8'));
}
const DB = {
  prepare(query) {
    const statement = sql.prepare(query);
    const bound = (...args) => ({
      first: async () => statement.get(...args),
      run: async () => ({meta: statement.run(...args)})
    });
    return {bind: bound, ...bound()};
  }
};
function moduleFrom(file, dependencies) {
  const source = read(file, 'utf8');
  const {outputText} = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}});
  const exports = {};
  new Function('exports', 'require', outputText)(exports, name => dependencies[name]);
  return exports;
}
const testEmail = 'admin@example.test';
const auth = moduleFrom('lib/colab-auth.ts', {'cloudflare:workers': {env: {
  COLAB_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), ADMIN_GOOGLE_EMAIL: testEmail, DB
}}});
const clock = moduleFrom('lib/gpu-clock-setup.ts', {
  './colab-auth': auth,
  './gpu-clock-apps-script.gs?raw': {default: read('lib/gpu-clock-apps-script.gs', 'utf8')}
});
let ticks = 0;
const route = moduleFrom('app/api/gpu-clock/tick/route.ts', {
  '../../../../lib/colab-auth': auth,
  '../../../../lib/gpu-clock-setup': clock,
  '../../../../lib/gpu-schedule': {tickGpuSchedule: async () => { ticks++; }}
});
const site = 'https://studio.example';
const request = new Request(site);
const post = (credential, action, key) => route.POST(new Request(site + '/api/gpu-clock/tick', {
  method: 'POST',
  headers: {'Content-Type': 'application/json', 'X-H3-Clock': credential},
  body: JSON.stringify({action, key})
}));
function scriptSetup(script) {
  return vm.runInNewContext(script + '\nH3_SETUP;');
}
const token = () => 'h3c1.' + randomUUID() + '.' + randomUUID();

test('admin installer, one-time exchange, rotation, independent clocks and revocation', async () => {
  await assert.rejects(clock.createScheduleClockSetup('anonymous', request));
  sql.prepare('INSERT INTO songyin_colab_auth (owner,email,credentials,updated_at) VALUES (?,?,?,?)')
    .run('owner', auth.administratorEmail ?? testEmail, 'verified-test-row', Date.now());
  const make = async () => scriptSetup((await clock.createScheduleClockSetup('owner', request)).script);
  const superseded = await make(), first = await make(), key = token();
  await assert.rejects(clock.createScheduleClockSetup('owner', new Request('http://insecure.example')));
  assert.deepEqual(await clock.getScheduleClock(), {googleLastSeenAt: null, githubLastSeenAt: null});
  assert.equal((await post(superseded, 'install', key)).status, 401);
  assert.equal((await post(first, 'install', key)).status, 200);
  assert.equal((await post(first, 'install', token())).status, 401);
  assert.equal((await post(key, 'probe')).status, 200);
  assert.equal(ticks, 0);
  assert.equal((await post(key, 'tick')).status, 200);
  assert.equal(ticks, 1);
  await clock.recordClockHeartbeat('github');
  const before = await clock.getScheduleClock();
  assert(before.googleLastSeenAt && before.githubLastSeenAt);
  const next = await make(), nextKey = token();
  assert.equal((await post(key, 'probe')).status, 200);
  assert.equal((await post(next, 'install', nextKey)).status, 200);
  assert.equal((await post(key, 'tick')).status, 401);
  assert.equal((await clock.getScheduleClock()).githubLastSeenAt, before.githubLastSeenAt);
  assert.equal((await clock.getScheduleClock()).googleLastSeenAt, null);
  sql.prepare('UPDATE songyin_colab_auth SET credentials = NULL').run();
  assert.equal((await post(nextKey, 'tick')).status, 401);
  assert.equal(ticks, 1);
});

test('Apps Script probes the callback, creates a single trigger, and stores its active key in script properties', async () => {
  sql.prepare('UPDATE songyin_colab_auth SET credentials=? WHERE owner=?').run('verified-test-row', 'owner');
  const {script} = await clock.createScheduleClockSetup('owner', request);
  const properties = new Map(), triggers = [], calls = [];
  let activeKey;
  const lock = {waitLock() {}, tryLock() { return true; }, releaseLock() {}};
  const globals = {
    LockService: {getScriptLock: () => lock},
    PropertiesService: {getScriptProperties: () => ({
      getProperty: k => properties.get(k) || null,
      setProperty: (k, v) => properties.set(k, v),
      setProperties: object => Object.entries(object).forEach(([k, v]) => properties.set(k, v)),
      deleteProperty: k => properties.delete(k)
    })},
    Utilities: {getUuid: randomUUID},
    UrlFetchApp: {fetch(url, options) {
      assert.equal(url, site + '/api/gpu-clock/tick');
      assert.equal(options.followRedirects, false);
      const {action, key} = JSON.parse(options.payload);
      const credential = options.headers['X-H3-Clock'];
      calls.push(action);
      if (action === 'install') activeKey = key;
      const ok = action === 'install' || (activeKey && credential === activeKey);
      return {getResponseCode: () => ok ? 200 : 401, getContentText: () => JSON.stringify({ok})};
    }},
    ScriptApp: {
      EventType: {CLOCK: 'CLOCK'},
      getProjectTriggers: () => triggers.slice(),
      newTrigger: handler => ({timeBased: () => ({everyMinutes: interval => ({create() {
        assert.deepEqual(calls.slice(-2), ['install', 'probe']);
        assert.equal(interval, 1);
        triggers.push({getHandlerFunction: () => handler, getEventType: () => 'CLOCK'});
      }})})}),
      deleteTrigger(trigger) { triggers.splice(triggers.indexOf(trigger), 1); }
    }
  };
  vm.runInNewContext(script + '\ninstallGpuClock(); installGpuClock(); tickGpuClock();', globals);
  assert.deepEqual(calls, ['probe', 'install', 'probe', 'probe', 'tick']);
  assert.equal(triggers.length, 1);
  assert.equal(properties.get('H3_CLOCK_KEY'), activeKey);
  assert(!script.includes(activeKey));
});
