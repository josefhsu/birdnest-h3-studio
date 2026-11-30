import {githubClockFailure, GithubKeyError} from '../../../../lib/github-schedule-clock';
import {recordClockHeartbeat} from '../../../../lib/gpu-clock-setup';
import {tickGpuSchedule} from '../../../../lib/gpu-schedule';

const reply = (status: number, reason?: string) => new Response(null, {
  status, headers: {'cache-control':'no-store', 'x-h3-clock':'worker', ...(reason ? {'x-h3-clock-reason':reason} : {})},
});

export async function POST(request: Request) {
  let stage = 'key';
  try {
    const reason = await githubClockFailure(request);
    if (reason) return reply(403, reason);
    stage = 'heartbeat';
    await recordClockHeartbeat('github');
    stage = 'schedule';
    const result = await tickGpuSchedule();
    return reply(result.status === 'checked' ? 202 : 204);
  } catch (error) {
    const reason = error instanceof GithubKeyError ? error.code : stage;
    console.warn('GPU clock unavailable', {reason, name: error instanceof Error ? error.name : 'unknown'});
    return reply(503, reason);
  }
}
