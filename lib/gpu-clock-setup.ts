import {ControlError, db, isAdministrator, now, seal, unseal} from './colab-auth';
import scriptTemplate from './gpu-clock-apps-script.gs?raw';

const setupPurpose = 'birdnest/google-gpu-clock/setup/v1';
const keyPattern = /^h3c1\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const denied = () => new ControlError('排程時鐘驗證失敗。', 401);

export async function getScheduleClock() {
  const row = await db().prepare(
    'SELECT google_last_seen_at, github_last_seen_at FROM songyin_gpu_clock WHERE id=1'
  ).first<{google_last_seen_at: number | null, github_last_seen_at: number | null}>();
  return {googleLastSeenAt: row?.google_last_seen_at ?? null, githubLastSeenAt: row?.github_last_seen_at ?? null};
}

export async function recordClockHeartbeat(provider: 'google' | 'github') {
  const column = provider === 'google' ? 'google_last_seen_at' : 'github_last_seen_at';
  await db().prepare(
    `INSERT INTO songyin_gpu_clock (id, ${column}) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET ${column}=MAX(COALESCE(${column}, 0), excluded.${column})`
  ).bind(now()).run();
}

export async function createScheduleClockSetup(owner: string, request: Request) {
  if (!await isAdministrator(owner)) throw denied();
  const site = new URL(request.url);
  if (site.protocol !== 'https:' || site.username || site.password) throw new ControlError('請從工作室 HTTPS 網址安裝排程時鐘。');
  const nonce = crypto.randomUUID();
  const expiresAt = now() + 15 * 60000;
  const setup = await seal(setupPurpose, {owner, nonce, expiresAt});
  // Issuing an installer invalidates older unused installers, without changing the live clock.
  await db().prepare(
    'INSERT INTO songyin_gpu_clock (id, pending_nonce) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET pending_nonce=excluded.pending_nonce'
  ).bind(nonce).run();
  const script = scriptTemplate
    .replace('__H3_CLOCK_URL__', JSON.stringify(site.origin + '/api/gpu-clock/tick'))
    .replace('__H3_INSTALL_ID__', JSON.stringify(nonce))
    .replace('__H3_SETUP__', JSON.stringify(setup));
  return {script, expiresAt};
}

async function keyHash(key: unknown) {
  if (typeof key !== 'string' || !keyPattern.test(key)) throw denied();
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function installGoogleClock(setup: string, key: unknown) {
  const hash = await keyHash(key);
  let claims;
  try { claims = await unseal(setupPurpose, setup); } catch { throw denied(); }
  if (typeof claims?.owner !== 'string' || typeof claims.nonce !== 'string' ||
      !Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= now() ||
      !await isAdministrator(claims.owner)) throw denied();
  const claim = await db().prepare(
    'UPDATE songyin_gpu_clock SET owner=?, active_hash=?, pending_nonce=NULL, google_last_seen_at=NULL WHERE id=1 AND pending_nonce=?'
  ).bind(claims.owner, hash, claims.nonce).run();
  if (!claim.meta.changes) throw denied();
}

export async function authenticateGoogleClock(key: string) {
  const hash = await keyHash(key);
  const row = await db().prepare(
    'SELECT owner FROM songyin_gpu_clock WHERE id=1 AND active_hash=?'
  ).bind(hash).first<{owner: string}>();
  if (!row?.owner || !await isAdministrator(row.owner)) throw denied();
}
