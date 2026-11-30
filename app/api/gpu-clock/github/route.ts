import {verifyGithubClock} from '../../../../lib/github-schedule-clock';
import {recordClockHeartbeat} from '../../../../lib/gpu-clock-setup';
import {tickGpuSchedule} from '../../../../lib/gpu-schedule';

const reply = (status: number) => new Response(null, {status, headers: {'cache-control': 'no-store'}});

export async function POST(request: Request) {
  try {
    if (!await verifyGithubClock(request)) return reply(403);
    await recordClockHeartbeat('github');
    const result = await tickGpuSchedule();
    return reply(result.status === 'checked' ? 202 : 204);
  } catch {
    return reply(503);
  }
}
