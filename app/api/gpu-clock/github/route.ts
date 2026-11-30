import {githubClockFailure} from '../../../../lib/github-schedule-clock';
import {recordClockHeartbeat} from '../../../../lib/gpu-clock-setup';
import {tickGpuSchedule} from '../../../../lib/gpu-schedule';

const reply = (status: number, reason?: string) => new Response(null, {
  status, headers: {'cache-control':'no-store', 'x-h3-clock':'worker', ...(reason ? {'x-h3-clock-reason':reason} : {})},
});

export async function POST(request: Request) {
  try {
    const reason = await githubClockFailure(request);
    if (reason) return reply(403, reason);
    await recordClockHeartbeat('github');
    const result = await tickGpuSchedule();
    return reply(result.status === 'checked' ? 202 : 204);
  } catch {
    return reply(503);
  }
}
