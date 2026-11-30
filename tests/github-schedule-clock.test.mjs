import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = ts.transpile(readFileSync('lib/github-schedule-clock.ts', 'utf8'), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
});
const {githubClockFailure, githubClockUrl} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const verifyGithubClock = async request => (await githubClockFailure(request)) === null;
const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');

test('only a signed token for the official clock on main may tick this deployment', async t => {
  const algorithm = {name:'RSASSA-PKCS1-v1_5', hash:'SHA-256'};
  const keys = await crypto.subtle.generateKey({...algorithm, modulusLength:2048, publicExponent:new Uint8Array([1,0,1])}, true, ['sign','verify']);
  const jwk = {...await crypto.subtle.exportKey('jwk', keys.publicKey), kid:'test-rotation', alg:'RS256'};
  const issuer = 'https://token.actions.githubusercontent.com';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(url, issuer + '/.well-known/jwks');
    return Response.json({keys:[jwk]});
  });

  const now = Math.floor(Date.now()/1000);
  const repo = 'josefhsu/birdnest-h3-studio';
  const branch = 'refs/heads/main';
  const sub = 'repo:josefhsu@152763536/birdnest-h3-studio@1467646954:ref:' + branch;
  async function request(changes = {}, url = githubClockUrl, alg = 'RS256') {
    const claims = {iss:issuer, aud:githubClockUrl, exp:now+300, nbf:now-5, iat:now, repository:repo, repository_id:'1467646954',
      repository_owner_id:'152763536', ref:branch, sub, workflow_ref:repo+'/.github/workflows/gpu-schedule.yml@'+branch,
      event_name:'schedule', ...changes};
    const data = encode({alg,kid:'test-rotation'}) + '.' + encode(claims);
    const signature = await crypto.subtle.sign(algorithm,keys.privateKey,new TextEncoder().encode(data));
    return new Request(url,{method:'POST',headers:{Authorization:'Bearer '+data+'.'+Buffer.from(signature).toString('base64url')}});
  }
  assert.equal(await verifyGithubClock(await request()), true);
  assert.equal(await verifyGithubClock(await request({sub:'repo:'+repo+':ref:'+branch, event_name:'workflow_dispatch'})), true);
  for (const values of [{repository_id:'other'}, {repository_owner_id:'other'}, {sub:'other'}, {aud:'other'},
    {iss:'other'}, {exp:now-1}, {nbf:now+600}, {iat:now+600}, {ref:'refs/heads/fork'}, {workflow_ref:'other'},
    {event_name:'pull_request'}]) {
    assert.equal(await verifyGithubClock(await request(values)), false, JSON.stringify(values));
  }
  assert.equal(await verifyGithubClock(await request({}, 'https://fork.example/api/gpu-clock/github')), false);
  assert.equal(await verifyGithubClock(await request({}, githubClockUrl, 'none')), false);
  const canonical = await request({}, 'https://colab-h3-songyin-studio.jojohsu.chatgpt.site/api/gpu-clock/github');
  canonical.headers.set('x-h3-github-oidc', canonical.headers.get('authorization'));
  canonical.headers.delete('authorization');
  assert.equal(await githubClockFailure(canonical), null);
  assert.equal(await githubClockFailure(await request({aud:'other'})), 'audience');
  const changed = await request();
  const pieces = changed.headers.get('Authorization').split('.');
  const signature = Buffer.from(pieces[2], 'base64url');
  signature[0] ^= 1;
  changed.headers.set('Authorization', pieces.slice(0,2).join('.')+'.'+signature.toString('base64url'));
  assert.equal(await verifyGithubClock(changed), false);
  assert.equal(await verifyGithubClock(new Request(githubClockUrl,{method:'POST'})), false);
});
