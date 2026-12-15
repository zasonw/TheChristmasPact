import { DurableObject } from 'cloudflare:workers';

// Only this service binding can retrieve the key. Operators register its digest.
export class PactBridge extends DurableObject {
  async credential() {
    let key = await this.ctx.storage.get('bridge');
    if (!key) {
      key = randomKey();
      await this.ctx.storage.put('bridge', key);
    }
    return key;
  }
}
function bridgeKey(env) {
  return env.PACT_BRIDGE.getByName('production').credential();
}
import { supabaseUrl, publishableKey } from './public/supabase.js';

const paths = {
  admin: [
    'exchange',
    'session',
    'roster',
    'trial',
    'directory',
    'station-status',
    'station-issue',
    'station-close',
    'logout',
  ],
  station: ['exchange', 'status', 'pair', 'start', 'answer', 'clear', 'pick'],
};
function randomKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    const reply = (data, status = 200) =>
      Response.json(data, { status, headers });
    if (
      url.hostname !== 'thechristmaspact.christmaspact.workers.dev' &&
      url.hostname !== 'localhost'
    )
      return reply({}, 403);
    if (url.pathname === '/api/bridge-digest' && req.method === 'GET') {
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(await bridgeKey(env)),
      );
      return reply({
        digest: Array.from(new Uint8Array(hash), (x) =>
          x.toString(16).padStart(2, '0'),
        ).join(''),
      });
    }
    const [, , role, op, ...extra] = url.pathname.split('/');
    if (
      extra.length ||
      !Object.hasOwn(paths, role) ||
      !paths[role].includes(op)
    )
      return reply({}, 404);
    if (
      req.method !== 'POST' ||
      req.headers.get('Origin') !== url.origin ||
      req.headers.get('Content-Type') !== 'application/json'
    )
      return reply({}, 403);
    const cookieName = (r) => '__Host-pact-' + r;
    const get = (r) =>
      req.headers
        .get('Cookie')
        ?.split(/; */)
        .find((x) => x.startsWith(cookieName(r) + '='))
        ?.split('=')[1] || null;
    const set = (r, v) =>
      headers.append(
        'Set-Cookie',
        cookieName(r) +
          '=' +
          v +
          '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' +
          (v ? (r === 'admin' ? 43200 : 86400) : 0),
      );
    if (op !== 'exchange' && !get(role)) return reply({}, 403);
    const bridge = await bridgeKey(env);
    const issued = randomKey();
    async function call(r, operation, payload) {
      const response = await fetch(supabaseUrl + '/rest/v1/rpc/pact_worker', {
        method: 'POST',
        headers: { apikey: publishableKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bridge_key: bridge,
          caller_role: r,
          operation,
          device_key: get(r),
          payload,
          issued_key: issued,
          request_address: req.headers.get('CF-Connecting-IP'),
        }),
      });
      if (!response.ok) throw Error();
      return response.json();
    }
    try {
      const body = await req.json();
      if (!body || Array.isArray(body) || typeof body !== 'object')
        return reply({}, 400);
      const result = await call(role, op, body);
      if (result?.error && result.status) return reply(result, result.status);
      if (op === 'exchange') {
        if (role === 'station' && get('admin')) {
          await call('admin', 'logout', {});
          set('admin', '');
        }
        if (!result.reuse) set(role, issued);
      }
      if (op === 'logout') set(role, '');
      if (op === 'station-issue' && !result.error) result.key = issued;
      return reply(result);
    } catch {
      return reply({}, 502);
    }
  },
};
