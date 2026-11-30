import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const compiled = ts.transpileModule(fs.readFileSync('app/api/colab/[action]/route.ts', 'utf8'), {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
}).outputText;

function fixture() {
  const state = {enabled: false, saves: 0, installers: 0, googleLastSeenAt: null, githubLastSeenAt: null};
  class ControlError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  const modules = {
    'studio-validation': {
      owner(req) {
        const id = req.headers.get('user');
        if (!id) throw Error('missing');
        return id;
      },
      sameOrigin(req) {
        if (req.headers.get('origin') !== new URL(req.url).origin) throw Error('origin');
      },
    },
    'studio-access': {creatorIdentity: async req => req.headers.get('creator')},
    'colab-auth': {ControlError, isAdministrator: async id => id === 'admin'},
    'colab-controller': {},
    'gpu-schedule': {
      getGpuSchedule: async () => ({enabled: state.enabled}),
      saveGpuSchedule: async (_, body) => { state.saves++; state.enabled = body.enabled; return {enabled: state.enabled}; },
    },
    'gpu-clock-setup': {
      getScheduleClock: async () => ({googleLastSeenAt: state.googleLastSeenAt, githubLastSeenAt: state.githubLastSeenAt}),
      createScheduleClockSetup: async () => { state.installers++; return {script: 'example'}; },
    },
  };
  const mod = {exports: {}};
  vm.runInNewContext(compiled, {module: mod, exports: mod.exports, Response, URL, Date,
    require: spec => modules[spec.split('/').pop()]}, {filename: 'schedule-admin-route'});
  const request = (method, path, body, headers = {}) => mod.exports[method](new Request('https://studio.example/api/colab/' + path, {
    method, headers: {user: 'admin', origin: 'https://studio.example', ...headers}, body: body && JSON.stringify(body),
  }));
  return {state, request};
}

test('admin read, write and installer reject anonymous, creator and cross-origin requests', async () => {
  const {request, state} = fixture();
  assert.equal((await request('GET','schedule',null,{user:''})).status, 401);
  assert.equal((await request('GET','schedule',null,{user:'viewer'})).status, 403);
  assert.equal((await request('POST','schedule',{enabled:true},{creator:'1'})).status, 403);
  assert.equal((await request('POST','schedule-clock',{}, {origin:'https://different.example'})).status, 403);
  assert.equal((await request('POST','schedule-clock',{}, {user:'viewer'})).status, 403);
  assert.equal(state.saves + state.installers, 0);
  const setup = await request('POST','schedule-clock',{});
  assert.equal(setup.status, 200);
  assert.equal(setup.headers.get('cache-control'), 'no-store');
});

test('stale clocks block new activation but allow saving times, editing or disabling', async () => {
  const {request, state} = fixture();
  const post = enabled => request('POST','schedule',{enabled});
  assert.equal((await post(true)).status, 409);
  assert.equal((await post(false)).status, 200);
  state.githubLastSeenAt = Date.now() - 21 * 60_000;
  assert.equal((await post(true)).status, 409);
  state.googleLastSeenAt = Date.now() - 60_000;
  assert.equal((await post(true)).status, 200);
  state.googleLastSeenAt = null;
  assert.equal((await post(true)).status, 200);
  assert.equal((await post(false)).status, 200);
  state.githubLastSeenAt = Date.now();
  assert.equal((await post(true)).status, 200);
  const snapshot = await (await request('GET','schedule')).json();
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.clock.githubLastSeenAt, state.githubLastSeenAt);
});
