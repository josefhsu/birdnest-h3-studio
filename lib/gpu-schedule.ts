import {ControlError, db, isAdministrator, now} from './colab-auth';
import {advanceRuntime, controllerStatus, getRuntime, startRuntime, stopRuntime, validateSettings} from './colab-controller';

const minute = 60_000;
const day = 24 * 60 * minute;
const taipeiOffset = 8 * 60 * minute;
const startGrace = 10 * minute;
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
type Action = 'start' | 'stop';
type Operation = 'start' | 'advance' | 'stop';
type Row = {
  owner: string; enabled: number; start_time: string; stop_time: string; settings: string;
  next_start: number; next_stop: number; operation: Operation | null; occurrence: number | null;
  target: string | null; lease_until: number; retry_at: number; failures: number;
  last_action: Action | null; last_run_at: number | null; last_message: string;
};
const defaultSettings = {gpu:'L4', idle:15, cache:'drive-first', pictures:false, runtimeMinutes:0};

function nextAt(time: string, after: number) {
  const [hours, minutes] = time.split(':').map(Number);
  const midnight = Math.floor((after + taipeiOffset) / day) * day - taipeiOffset;
  const today = midnight + (hours * 60 + minutes) * minute;
  return today > after ? today : today + day;
}

const row = () => db().prepare('SELECT * FROM songyin_gpu_schedule WHERE id=?').bind(1).first<Row>();

export async function getGpuSchedule() {
  const s = await row();
  return {
    enabled: !!s?.enabled, startTime: s?.start_time ?? '09:00', stopTime: s?.stop_time ?? '18:00',
    timezone: 'Asia/Taipei', settings: s ? JSON.parse(s.settings) : null,
    nextStartAt: s?.enabled ? s.next_start : null, nextStopAt: s?.enabled ? s.next_stop : null,
    lastAction: s?.last_action ?? null, lastRunAt: s?.last_run_at ?? null, lastMessage: s?.last_message ?? '',
  };
}

type ScheduleInput = {enabled: boolean; startTime: string; stopTime: string; settings?: unknown};

export async function saveGpuSchedule(owner: string, input: ScheduleInput) {
  if (!await isAdministrator(owner)) throw new ControlError('此操作限 Google 驗證的管理員。', 403);
  if (typeof input?.enabled !== 'boolean' || typeof input.startTime !== 'string' ||
      typeof input.stopTime !== 'string' || !timePattern.test(input.startTime) ||
      !timePattern.test(input.stopTime) || input.startTime === input.stopTime) {
    throw new ControlError('請設定兩個不同的有效時間（24 小時制，HH:mm）。');
  }
  const current = await row();
  const settings = JSON.stringify(validateSettings(input.settings ?? (current ? JSON.parse(current.settings) : defaultSettings)));
  if (current && current.owner === owner && !!current.enabled === input.enabled && current.start_time === input.startTime &&
      current.stop_time === input.stopTime && current.settings === settings) return getGpuSchedule();
  const time = now();
  // Updating the two future boundaries together prevents an edit from replaying an earlier start.
  const result = await db().prepare(`
    INSERT INTO songyin_gpu_schedule(id, owner, enabled, start_time, stop_time, settings, next_start, next_stop)
    VALUES(1,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET owner=excluded.owner, enabled=excluded.enabled, start_time=excluded.start_time,
      stop_time=excluded.stop_time, settings=excluded.settings, next_start=excluded.next_start, next_stop=excluded.next_stop,
      operation=NULL, target=NULL, occurrence=NULL, retry_at=0, failures=0, lease_until=0
    WHERE songyin_gpu_schedule.lease_until<=?
  `).bind(owner, Number(input.enabled), input.startTime, input.stopTime, settings,
    nextAt(input.startTime, time), nextAt(input.stopTime, time), time).run();
  if (!result.meta.changes) throw new ControlError('排程正在執行，請稍後再儲存。', 409);
  return getGpuSchedule();
}

// All progress is persisted before releasing a tick's lease. A reclaimed tick continues the same occurrence.
async function persist(s: Row) {
  const result = await db().prepare(`UPDATE songyin_gpu_schedule SET
    next_start=?, next_stop=?, operation=?, occurrence=?, target=?, retry_at=?, failures=?,
    last_action=?, last_run_at=?, last_message=? WHERE id=1 AND lease_until=?`).bind(
    s.next_start, s.next_stop, s.operation, s.occurrence, s.target, s.retry_at, s.failures,
    s.last_action, s.last_run_at, s.last_message, s.lease_until
  ).run();
  if (!result.meta.changes) throw new ControlError('排程已由另一個背景程序接手。', 409);
}

function record(s: Row, action: Action, message: string) {
  s.last_action = action;
  s.last_run_at = now();
  s.last_message = message;
}

function finish(s: Row, message: string) {
  record(s, s.operation === 'stop' ? 'stop' : 'start', message);
  s.operation = null;
  s.occurrence = null;
  s.target = null;
  s.retry_at = s.failures = 0;
}

async function takeBoundary(s: Row, time: number) {
  // Release first, including after an outage. Older missed starts must never resurrect that session.
  if (s.next_stop <= time) {
    s.operation = 'stop';
    s.occurrence = nextAt(s.stop_time, time) - day;
    s.next_stop = s.occurrence + day;
    if (s.next_start <= s.occurrence) s.next_start = nextAt(s.start_time, s.occurrence);
    s.target = null;
  } else if (s.next_start <= time && s.operation !== 'stop') {
    s.operation = 'start';
    s.occurrence = nextAt(s.start_time, time) - day;
    s.next_start = s.occurrence + day;
    // Colab's notebook key is stable even when a tick dies between allocating and recording the response.
    s.target = crypto.randomUUID().replace(/-/g, '_').padEnd(44, '.');
  } else return;
  s.retry_at = s.failures = 0;
  record(s, s.operation, s.operation === 'stop' ? '已到關機時間，正在檢查 GPU。' : '已到開機時間，正在檢查 GPU。');
  await persist(s);
}

async function runStart(s: Row) {
  let existing = await getRuntime(s.owner);
  if (now() - s.occurrence! > startGrace) {
    if (existing && existing.nbh === s.target && existing.data.scheduledFor === s.occurrence) {
      // The previous request may have committed the runtime and crashed before recording its progress.
      s.operation = 'advance';
    } else {
      finish(s, '已錯過開機時間逾 10 分鐘，本次略過。');
    }
    return;
  }
  if (existing?.data.endpoint && !['error','stopped'].includes(existing.phase)) {
    // Reconcile a session the Colab-side watchdog may have released since the last browser visit.
    await controllerStatus(s.owner);
    existing = await getRuntime(s.owner);
  }
  if (existing?.nbh !== s.target && existing && !['error','stopped'].includes(existing.phase)) {
    s.target = existing.nbh;
  } else {
    await startRuntime(s.owner, JSON.parse(s.settings), s.target!, s.occurrence!);
  }
  s.operation = 'advance';
  await persist(s);
}

async function runAdvance(s: Row) {
  const current = await getRuntime(s.owner);
  if (!current || current.nbh !== s.target || ['stopped','error'].includes(current.phase)) {
    finish(s, current?.nbh === s.target && current.data.message || '本次 GPU 已停止或已被替換。');
    return;
  }
  if (now() >= s.next_stop) return; // The next tick handles the cutoff before making another allocation request.
  const age = now() - s.occurrence!;
  if ((current.phase === 'assigning' && age > startGrace) ||
      (['booting','mounting'].includes(current.phase) && age > 20 * minute)) {
    if (current.data.scheduledFor === s.occurrence) {
      // Clear even an unconfirmed assignment so the browser cannot revive an expired automatic request.
      const {runtime} = await stopRuntime(s.owner, {target:s.target!, cutoff:now()});
      if (runtime?.phase === 'stop_failed') throw new ControlError(runtime.message, 502);
    }
    finish(s, '本次排程已超過啟動等候時間，已結束自動啟動。');
    return;
  }
  const {runtime} = await advanceRuntime(s.owner, false, false, s.target!);
  if (!runtime) { finish(s, '找不到本次排程的 GPU。'); return; }
  const message = runtime.message || 'Colab 正在準備 GPU。';
  if (runtime.assignmentPaused || !['assigning','booting','mounting'].includes(runtime.phase)) {
    finish(s, message);
  } else {
    record(s, 'start', message);
    s.failures = 0;
    s.retry_at = runtime.retryAt || 0;
  }
}

async function runStop(s: Row) {
  const current = await getRuntime(s.owner);
  if (!current || (s.target && s.target !== current.nbh) || (current.data.scheduledFor ?? current.data.createdAt) > s.occurrence! ||
      ['stopped','error'].includes(current.phase)) {
    finish(s, '本次關機時段的 GPU 已釋放或已停止。');
    return;
  }
  if (!s.target) {
    s.target = current.nbh;
    await persist(s);
  }
  if (current.phase === 'running') {
    // Capture newly finished jobs before cutoff, even when no browser was polling the gallery.
    try { await controllerStatus(s.owner, {beforeScheduledStop:true}); } catch { /* release must still be attempted */ }
  }
  const {runtime} = await stopRuntime(s.owner, {target: s.target, cutoff: s.occurrence!});
  if (runtime?.phase === 'stop_failed') throw new ControlError(runtime.message, 502);
  finish(s, '已完成每日關機，GPU 已釋放。');
}

export async function tickGpuSchedule() {
  const time = now();
  const lease = time + 5 * minute;
  // In a quiet minute avoid taking a lease. Multiple simultaneous triggers may claim at most one action.
  const claim = await db().prepare(`UPDATE songyin_gpu_schedule SET lease_until=?
    WHERE id=1 AND enabled=1 AND lease_until<=? AND (next_stop<=? OR
    (retry_at<=? AND (operation IS NOT NULL OR next_start<=?)))`).bind(lease, time, time, time, time).run();
  if (!claim.meta.changes) return {status:'idle'};
  try {
    const s = await row();
    if (!s || s.lease_until !== lease) return {status:'idle'};
    await takeBoundary(s, time);
    try {
      if (!await isAdministrator(s.owner)) throw new ControlError('管理員 Google 授權已失效，請重新連接。', 401);
      if (s.operation === 'stop') await runStop(s);
      else {
        if (s.operation === 'start') await runStart(s);
        if (s.operation === 'advance') await runAdvance(s);
      }
    } catch (error) {
      s.failures++;
      const busy = error instanceof ControlError && error.status === 409;
      const delay = busy ? minute : Math.min(15, 2 ** Math.min(s.failures - 1, 4)) * minute;
      const message = error instanceof ControlError ? error.message : '暫時無法完成 Colab 操作。';
      record(s, s.operation === 'stop' ? 'stop' : 'start', message + ' 背景排程將重試。');
      s.retry_at = now() + delay;
    }
    await persist(s);
    return {status:'checked', action:s.last_action, message:s.last_message};
  } finally {
    await db().prepare('UPDATE songyin_gpu_schedule SET lease_until=0 WHERE id=1 AND lease_until=?').bind(lease).run();
  }
}
