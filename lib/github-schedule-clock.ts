const issuer = 'https://token.actions.githubusercontent.com';
const repository = 'josefhsu/birdnest-h3-studio';
const branch = 'refs/heads/main';
const repositoryId = '1467646954';
const ownerId = '152763536';
const workflow = repository + '/.github/workflows/gpu-schedule.yml@' + branch;
const allowedEvents = new Set(['schedule', 'workflow_dispatch', 'push']);
const allowedSubjects = new Set([
  'repo:' + repository + ':ref:' + branch,
  'repo:josefhsu@' + ownerId + '/birdnest-h3-studio@' + repositoryId + ':ref:' + branch,
]);
export const githubClockUrl = 'https://colab.aiarttw.com/api/gpu-clock/github';

// Sites can dispatch a request from its custom domain using the canonical Site URL.
const platformClockUrl = 'https://colab-h3-songyin-studio.jojohsu.chatgpt.site/api/gpu-clock/github';
const trustedUrls = new Set([githubClockUrl, platformClockUrl]);

export class GithubKeyError extends Error {
  constructor(readonly code: string) { super(code); }
}

type SigningKey = JsonWebKey & {kid: string};
let cached: {fetched: number; keys: SigningKey[]} | undefined;
let refresh: Promise<SigningKey[]> | undefined;

async function signingKey(kid: string) {
  const elapsed = cached ? Date.now() - cached.fetched : Infinity;
  const existing = cached?.keys.find(key => key.kid === kid);
  // A short cooldown limits unknown-key requests while allowing GitHub to rotate its keys.
  if ((existing && elapsed < 3_600_000) || elapsed < 60_000) return existing;
  if (!refresh) {
    refresh = (async () => {
      const response = await fetch(issuer + '/.well-known/jwks', {
        headers: {Accept:'application/json', 'User-Agent':'BirdnestH3Studio-GPUClock/1.0'},
        // Older workerd rejects redirect:'error' before making the request.
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      }).catch(() => { throw new GithubKeyError('key-fetch'); });
      if (!response.ok) throw new GithubKeyError('key-http-' + response.status);
      const document = await response.json().catch(() => { throw new GithubKeyError('key-json'); }) as {keys: SigningKey[]};
      if (!Array.isArray(document?.keys)) throw new GithubKeyError('key-format');
      const keys = document.keys.filter(key => key.kty === 'RSA' && (!key.use || key.use === 'sig') &&
        (!key.alg || key.alg === 'RS256') && typeof key.kid === 'string');
      if (!keys.length) throw new GithubKeyError('key-empty');
      cached = {fetched: Date.now(), keys};
      return keys;
    })().finally(() => { refresh = undefined; });
  }
  return (await refresh).find(key => key.kid === kid);
}

function decode(segment: string) {
  return Uint8Array.from(atob(segment.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

export async function githubClockFailure(request: Request): Promise<string | null> {
  if (!trustedUrls.has(request.url) || request.method !== 'POST') return 'endpoint';
  const bearer = request.headers.get('x-h3-github-oidc') || request.headers.get('authorization');
  if (!bearer || bearer.length > 16_384) return 'credential';
  const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/i.exec(bearer);
  if (!match) return 'format';
  let header, claims, signature;
  try {
    const decoder = new TextDecoder();
    header = JSON.parse(decoder.decode(decode(match[1])));
    claims = JSON.parse(decoder.decode(decode(match[2])));
    signature = decode(match[3]);
  } catch { return 'format'; }
  const seconds = Date.now() / 1000;
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 200) return 'algorithm';
  if (!claims || claims.iss !== issuer) return 'issuer';
  if (claims.aud !== githubClockUrl) return 'audience';
  if (claims.repository !== repository || claims.repository_id !== repositoryId || claims.repository_owner_id !== ownerId) return 'repository';
  if (claims.workflow_ref !== workflow || claims.ref !== branch) return 'workflow';
  if (!allowedEvents.has(claims.event_name) || !allowedSubjects.has(claims.sub)) return 'subject';
  if (!Number.isFinite(claims.exp) || claims.exp <= seconds || !Number.isFinite(claims.nbf) ||
      claims.nbf > seconds + 30 || !Number.isFinite(claims.iat) || claims.iat > seconds + 30) return 'expiry';

  const key = await signingKey(header.kid);
  if (!key) return 'key';
  const algorithm = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};
  // Only public RSA parameters are needed. Optional certificate fields differ between providers.
  const publicKey = await crypto.subtle.importKey('jwk', {kty:'RSA', e:key.e, n:key.n}, algorithm, false, ['verify'])
    .catch(() => { throw new GithubKeyError('key-import'); });
  const valid = await crypto.subtle.verify(algorithm, publicKey, signature, new TextEncoder().encode(match[1] + '.' + match[2]))
    .catch(() => { throw new GithubKeyError('key-verify'); });
  return valid ? null : 'signature';
}
