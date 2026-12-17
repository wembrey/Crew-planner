// Cloudflare Access JWT verification.
// Access sits in front of the whole site, but we still verify the signed
// assertion here so the API can't be reached by bypassing Access (e.g. the
// *.pages.dev hostname) with a forged email header.

let jwksCache = { keys: null, fetchedAt: 0 };

export function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function getKeys(teamDomain, force = false) {
  const fresh = Date.now() - jwksCache.fetchedAt < 60 * 60 * 1000;
  if (jwksCache.keys && fresh && !force) return jwksCache.keys;
  const res = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('Could not fetch Access certs');
  const { keys } = await res.json();
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

export async function verifyAccessJwt(token, env, { checkAudience = true } = {}) {
  const [h, p, s] = String(token || '').split('.');
  if (!h || !p || !s) throw new Error('Malformed token');
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(p)));
  if (header.alg !== 'RS256') throw new Error('Unexpected alg');

  let keys = await getKeys(env.ACCESS_TEAM_DOMAIN);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await getKeys(env.ACCESS_TEAM_DOMAIN, true); // key rotation
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('Unknown signing key');

  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('Bad signature');

  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < now - 30) throw new Error('Token expired');
  if (!checkAudience) return payload; // External Evaluation requests: signature + expiry only
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) throw new Error('Wrong audience');
  if (payload.iss !== env.ACCESS_TEAM_DOMAIN) throw new Error('Wrong issuer');
  if (!payload.email) throw new Error('No email in token');
  return payload.email.toLowerCase();
}

// Returns the signed-in email, or throws.
export async function authenticatedEmail(request, env) {
  if (env.ACCESS_AUD && env.ACCESS_TEAM_DOMAIN) {
    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!token) throw new Error('Not signed in');
    return verifyAccessJwt(token, env);
  }
  // Local development only: never set DEV_USER_EMAIL in production.
  if (env.DEV_USER_EMAIL) {
    return (request.headers.get('X-Dev-User') || env.DEV_USER_EMAIL).toLowerCase();
  }
  throw new Error('Access is not configured');
}
