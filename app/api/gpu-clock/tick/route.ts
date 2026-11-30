import {ControlError} from '../../../../lib/colab-auth';
import {authenticateGoogleClock, installGoogleClock, recordClockHeartbeat} from '../../../../lib/gpu-clock-setup';
import {tickGpuSchedule} from '../../../../lib/gpu-schedule';

const maxBody = 512;
const reply = (ok: boolean, status: number) => Response.json({ok}, {status, headers: {'Cache-Control': 'no-store'}});

async function readMessage(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new ControlError('Missing request', 400);
  const buffer = new Uint8Array(maxBody);
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > maxBody) {
        await reader.cancel();
        throw new ControlError('Request too large', 413);
      }
      buffer.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(new TextDecoder().decode(buffer.subarray(0, length))); }
  catch { throw new ControlError('Invalid request', 400); }
}

export async function POST(request: Request) {
  const credential = request.headers.get('X-H3-Clock');
  if (!credential || credential.length > 4096) return reply(false, 401);
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) return reply(false, 415);
  if (Number(request.headers.get('Content-Length')) > maxBody) return reply(false, 413);

  try {
    const body = await readMessage(request);
    if (body?.action === 'install') {
      await installGoogleClock(credential, body.key);
    } else if (body?.action === 'probe' || body?.action === 'tick') {
      await authenticateGoogleClock(credential);
      if (body.action === 'tick') {
        await recordClockHeartbeat('google');
        await tickGpuSchedule();
      }
    } else {
      return reply(false, 400);
    }
    return reply(true, 200);
  } catch (error) {
    return reply(false, error instanceof ControlError ? error.status : 503);
  }
}
