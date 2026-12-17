import { handleApi } from './api.js';
import { handleExt } from './ext.js';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
};

function withHeaders(res) {
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  return r;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    env = { ...env, ctx };
    if (p.startsWith('/api/')) return withHeaders(await handleApi(request, env, p.slice(4)));
    if (p.startsWith('/ext/')) return withHeaders(await handleExt(request, env, p.slice(4)));
    return withHeaders(await env.ASSETS.fetch(request));
  },
};
