import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const owner = 'schedule-admin';
const settings = {gpu: 'L4', idle: 15, runtimeMinutes: 60, pictures: false, cache: 'drive-first'};
const migrations = fs.readdirSync('drizzle').filter(name => name.endsWith('.sql')).sort();
const epoch = local => Date.parse(local + ':00+08:00');

function testStudio(initialTime = '2026-12-01T08:00') {
  const sql = new DatabaseSync(':memory:');
  for (const file of migrations) sql.exec(fs.readFileSync(path.join('drizzle', file), 'utf8'));
  const state = {clock: epoch(initialTime), verified: true, runtime: null, starts: 0, advances: 0, stops: 0};
  function prepare(query, values = []) {
    const stmt = sql.prepare(query);
    return {
      bind: (...args) => prepare(query, args),
      first: async () => stmt.get(...values) ?? null,
      all: async () => ({results: stmt.all(...values)}),
      run: async () => ({meta: {changes: Number(stmt.run(...values).changes)}}),
    };
  }
  const db = {prepare, batch: async stmts => Promise.all(stmts.map(s => s.run()))};
  class ControlError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
  }
  function runtime(phase = 'ready') {
    return {owner, nbh: randomUUID(), phase, gpu: settings.gpu, settings, updated_at: state.clock,
      data: {createdAt: state.clock, message: phase}};
  }
  const runtimeResult = () => ({runtime: state.runtime && {
    phase: state.runtime.phase, message: state.runtime.data.message, startedAt: state.runtime.data.createdAt,
    assignmentPaused: state.runtime.data.assignmentPaused === true,
  }});
  const control = {
    validateSettings(value) {
      if (value?.gpu !== 'L4') throw new ControlError('Invalid test GPU');
      return {...value};
    },
    getRuntime: async () => state.runtime,
    controllerStatus: async () => runtimeResult(),
    async startRuntime(user, input, scheduledNbh, scheduledFor) {
      assert.equal(user, owner);
      assert.equal(input.gpu, settings.gpu);
      if (!state.runtime || ['stopped', 'error'].includes(state.runtime.phase)) {
        state.starts++;
        state.runtime = runtime('assigning');
        if (scheduledNbh) state.runtime.nbh = scheduledNbh;
        if (scheduledFor) state.runtime.data.scheduledFor = scheduledFor;
      }
      return runtimeResult();
    },
    async advanceRuntime(user, resume, recheck, expectedNbh) {
      assert.equal(user, owner);
      if (expectedNbh && expectedNbh !== state.runtime.nbh) return runtimeResult();
      state.advances++;
      const progression = {assigning: 'booting', booting: 'mounting', mounting: 'ready'};
      if (state.runtime.phase !== state.holdPhase) state.runtime.phase = progression[state.runtime.phase] ?? state.runtime.phase;
      state.runtime.data.message = state.runtime.phase;
      return runtimeResult();
    },
    async stopRuntime(user, scheduled) {
      assert.equal(user, owner);
      if (scheduled && (scheduled.target !== state.runtime.nbh || (state.runtime.data.scheduledFor ?? state.runtime.data.createdAt) > scheduled.cutoff)) return runtimeResult();
      state.stops++;
      if (state.stopFailures > 0) {
        state.stopFailures--;
        throw new ControlError('Colab 尚未確認釋放', 502);
      }
      state.runtime.phase = 'stopped';
      state.runtime.data.message = '已釋放 GPU';
      return runtimeResult();
    },
  };
  const auth = {
    db: () => db, now: () => state.clock, ControlError,
    isAdministrator: async user => user === owner && state.verified,
  };
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [state.clock])); }
    static now() { return state.clock; }
  }
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const contents = fs.readFileSync(file, 'utf8');
    const js = ts.transpileModule(contents, {compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    }}).outputText;
    const mod = {exports: {}};
    modules.set(file, mod.exports);
    function localRequire(spec) {
      if (spec === './colab-controller') return control;
      if (spec === './colab-auth') return auth;
      if (spec.startsWith('./gpu-schedule')) {
        return load(path.resolve(path.dirname(file), spec.endsWith('.ts') ? spec : spec + '.ts'));
      }
      throw Error('Unexpected schedule dependency ' + spec);
    }
    vm.runInNewContext(js, {exports: mod.exports, module: mod, require: localRequire,
      Date: ClockDate, console, crypto, Intl}, {filename: file});
    return mod.exports;
  }
  const api = load(path.resolve('lib/gpu-schedule.ts'));
  return {
    ...api, state, runtime,
    moveTo: local => {state.clock = epoch(local);},
    save: (overrides = {}) => api.saveGpuSchedule(owner, {enabled: true, startTime: '09:00', stopTime: '18:00', settings, ...overrides}),
    close: () => sql.close(),
  };
}

test('disabled schedules do not allocate or release Colab resources', async t => {
  const studio = testStudio();
  t.after(studio.close);
  const initial = await studio.getGpuSchedule();
  assert.equal(initial.enabled, false);
  assert.equal(initial.nextStartAt, null);
  assert.equal(initial.nextStopAt, null);
  await studio.save();
  await studio.save({enabled: false});
  studio.moveTo('2026-12-02T09:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 0);
  assert.equal(studio.state.stops, 0);
});

test('schedule requires verified admin, valid unequal times, and valid GPU settings', async t => {
  const studio = testStudio();
  t.after(studio.close);
  for (const value of ['24:00', '12:60', '9:00', '23:00:00']) {
    await assert.rejects(studio.save({startTime: value}));
  }
  await assert.rejects(studio.save({startTime: '18:00'}));
  await assert.rejects(studio.save({settings: {gpu: 'invalid'}}));
  studio.state.verified = false;
  await assert.rejects(studio.save());
  assert.equal((await studio.getGpuSchedule()).enabled, false);
});

test('saving mid-window schedules only upcoming Taipei boundaries', async t => {
  const studio = testStudio('2026-12-01T23:00');
  t.after(studio.close);
  const saved = await studio.save({startTime: '22:00', stopTime: '02:00'});
  assert.equal(saved.timezone, 'Asia/Taipei');
  assert.equal(saved.nextStartAt, epoch('2026-12-02T22:00'));
  assert.equal(saved.nextStopAt, epoch('2026-12-02T02:00'));
  assert.equal(saved.settings.gpu, 'L4');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 0);
});

test('overnight boundaries run without browser input and concurrent ticks do not duplicate starts or stops', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save({startTime: '23:00', stopTime: '02:00'});
  studio.moveTo('2026-12-01T23:00');
  await Promise.all([studio.tickGpuSchedule(), studio.tickGpuSchedule()]);
  for (const minute of ['01', '02', '03', '04']) {
    studio.moveTo('2026-12-01T23:' + minute);
    await studio.tickGpuSchedule();
  }
  assert.equal(studio.state.starts, 1);
  assert.equal(studio.state.runtime.phase, 'ready');
  assert.ok(studio.state.advances > 0);
  assert.equal((await studio.getGpuSchedule()).lastAction, 'start');

  studio.moveTo('2026-12-02T02:01');
  await Promise.all([studio.tickGpuSchedule(), studio.tickGpuSchedule()]);
  assert.equal(studio.state.stops, 1);
  assert.equal(studio.state.runtime.phase, 'stopped');
  const saved = await studio.getGpuSchedule();
  assert.equal(saved.lastAction, 'stop');
  assert.ok(saved.lastRunAt && saved.lastMessage);
});

test('manual or idle release within a scheduled window does not restart the GPU', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.moveTo('2026-12-01T09:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 1);
  studio.state.runtime.phase = 'stopped';
  studio.moveTo('2026-12-01T09:01');
  await studio.tickGpuSchedule();
  studio.moveTo('2026-12-01T18:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 1);
  assert.equal(studio.state.stops, 0);
});

test('revoked admin access prevents unattended GPU operations', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.state.verified = false;
  studio.moveTo('2026-12-01T09:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 0);
  assert.equal(studio.state.advances, 0);
  assert.equal(studio.state.stops, 0);
});

test('a missed start never allocates after the scheduled cutoff; a missed cutoff still releases', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.state.runtime = studio.runtime('running');
  studio.moveTo('2026-12-01T18:25');
  await studio.tickGpuSchedule();
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 0);
  assert.equal(studio.state.stops, 1);
});

test('a significantly delayed trigger skips a stale start during its window', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.moveTo('2026-12-01T16:59');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 0);
  assert.equal((await studio.getGpuSchedule()).nextStartAt, epoch('2026-12-02T09:00'));
});

test('a delayed stop preserves a newer runtime started manually after cutoff', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.moveTo('2026-12-01T18:10');
  studio.state.runtime = studio.runtime('running');
  studio.moveTo('2026-12-01T18:11');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.runtime.phase, 'running');
  assert.equal(studio.state.stops, 0);
});

test('an unconfirmed release is recorded and retried, even with no browser', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.state.runtime = studio.runtime('ready');
  studio.state.stopFailures = 1;
  studio.moveTo('2026-12-01T18:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.stops, 1);
  assert.equal(studio.state.runtime.phase, 'ready');
  assert.match((await studio.getGpuSchedule()).lastMessage, /重試/);
  await studio.tickGpuSchedule();
  assert.equal(studio.state.stops, 1, 'a duplicate trigger respects the retry delay');
  studio.moveTo('2026-12-01T18:02');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.runtime.phase, 'stopped');
  assert.equal(studio.state.stops, 2);
});

test('a pending scheduled allocation expires ten minutes after the planned start and never allocates late', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.state.holdPhase = 'assigning';
  studio.moveTo('2026-12-01T09:05');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.runtime.phase, 'assigning');
  assert.equal(studio.state.runtime.data.scheduledFor, epoch('2026-12-01T09:00'));
  const advances = studio.state.advances;
  studio.moveTo('2026-12-01T09:11');
  await studio.tickGpuSchedule();
  await studio.tickGpuSchedule();
  assert.equal(studio.state.starts, 1);
  assert.equal(studio.state.stops, 1);
  assert.equal(studio.state.advances, advances, 'the expired occurrence made no further allocation attempt');
  assert.equal(studio.state.runtime.phase, 'stopped');
});

test('a booting scheduled GPU is released after the twenty-minute startup timeout', async t => {
  const studio = testStudio();
  t.after(studio.close);
  await studio.save();
  studio.moveTo('2026-12-01T09:00');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.runtime.phase, 'booting');
  studio.moveTo('2026-12-01T09:21');
  await studio.tickGpuSchedule();
  assert.equal(studio.state.stops, 1);
  assert.equal(studio.state.runtime.phase, 'stopped');
});
