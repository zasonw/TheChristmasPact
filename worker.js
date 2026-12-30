import { sandboxAction } from './sandbox.js';
import { practiceAction } from './practice.js';
import { generateV3Attempt } from './v3/engine.js';
import { DurableObject } from 'cloudflare:workers';

// Only this service binding can retrieve the key. Operators register its digest.
export class PactBridge extends DurableObject {
  async practice(body, role) {
    try {
      return await this.ctx.storage.transaction(async (tx) => {
        const previous = await tx.get('practice');
        const { record, data } = practiceAction(previous, body, Date.now(), role);
        if (body.op === 'clear') await tx.delete('practice');
        else if (record && !['status'].includes(body.op)) await tx.put('practice', record);
        return data;
      });
    } catch (error) {
      if (error instanceof Error && /[\u3400-\u9fff]/.test(error.message)) return { error: error.message };
      return { error: '测试暂不可用，请重试' };
    }
  }
  async sandbox(body, host = null, inventory = null) {
    try {
      return await this.ctx.storage.transaction(async tx => {
        const previous = await tx.get('sandbox');
        const { room, data } = sandboxAction(previous, body, Date.now(), host, inventory);
        if (!room) {
          await tx.delete('sandbox');
          await tx.deleteAlarm();
        }
        else {
          await tx.put('sandbox', room);
          if (!previous) await tx.setAlarm(room.expires);
        }
        return data;
      });
    } catch (error) {
      return { error: error instanceof Error && /[\u3400-\u9fff]/.test(error.message)
        ? error.message : '沙盒暂不可用，请重试' };
    }
  }
  async alarm() {
    // Only sandbox objects schedule alarms.
    await this.ctx.storage.deleteAll();
  }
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
  player: ['redeem', 'play', 'leave'],
  sandbox: ['room'],
  admin: [
    'control',
    'practice',
    'exchange',
    'session',
    'roster',
    'trial',
    'directory',
    'station-status',
    'station-issue',
    'station-close',
    'v3-generate',
    'logout',
  ],
  station: ['practice', 'exchange', 'status', 'pair', 'start', 'answer', 'clear', 'pick'],
};
function randomKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/') {
      url.pathname = '/index.html';
      return env.ASSETS.fetch(new Request(url, req));
    }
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
    if (role === 'sandbox') {
      try {
        const body = await req.json();
        if (!/^[a-f0-9]{64}$/.test(body?.room) || !/^[a-f0-9-]{36}$/.test(body?.key)
          || !['join', 'status', 'verify', 'try', 'submit'].includes(body?.op)) return reply({}, 400);
        return reply(await env.PACT_BRIDGE.getByName('sandbox:' + body.room).sandbox(body));
      } catch {
        return reply({}, 502);
      }
    }
    if (!['exchange', 'redeem'].includes(op) && !get(role))
      return reply({}, 403);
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
      if (role === 'player') {
        const marker = async (token) =>
          'card-' +
          Array.from(
            new Uint8Array(
              await crypto.subtle.digest(
                'SHA-256',
                new TextEncoder().encode(token),
              ),
            ),
            (x) => x.toString(16).padStart(2, '0'),
          ).join('');
        if (op === 'redeem') {
          const result = await call(role, op, body);
          if (!result.token) return reply(result);
          set(role, result.token);
          return reply({ marker: await marker(result.token) });
        }
        const key = get(role);
        if (body.marker !== (await marker(key)))
          return reply({ error: '设备已更换，请重新扫码' });
        if (op === 'leave') {
          set(role, '');
          return reply({ ok: true });
        }
        const response = await fetch(supabaseUrl + '/rest/v1/rpc/pact_play', {
          method: 'POST',
          headers: {
            apikey: publishableKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            key_id: key,
            op: body.op,
            data: body.data || {},
          }),
        });
        if (!response.ok) return reply({}, 502);
        return reply(await response.json());
      }
      if (op === 'practice') {
        const status = await call(role, role === 'admin' ? 'control' : 'status', { op: 'status' });
        if (status?.error) return reply({}, status.status || 403);
        if (role === 'station' && (status.paused || status.idle !== true || status.n || status.round) && body.op !== 'clear')
          return reply({ error: '此验证台暂不可测试，请返回正式画面' });
        if (role === 'admin' && ['room-create', 'room-status', 'room-start', 'room-reset-stars', 'room-delete'].includes(body.op)) {
          const create = body.op === 'room-create';
          const room = create ? randomKey() : body.room;
          if (!/^[a-f0-9]{64}$/.test(room)) return reply({}, 400);
          const inventory = create ? status.intel?.filter(c =>
            /^I-[0-9]{3}$/.test(c.id) && typeof c.text === 'string' && typeof c.truth === 'boolean') : null;
          const data = await env.PACT_BRIDGE.getByName('sandbox:' + room).sandbox(
            { ...body, op: body.op.slice(5) }, get(role), inventory);
          return reply({ ...data, ...(create && !data.error ? { room } : {}) });
        }
        if (!['status', 'start', 'flip', 'submit', 'clear'].includes(body.op)) return reply({}, 400);
        if (body.op === 'start' && (typeof body.request !== 'string' || !/^[a-f0-9-]{36}$/.test(body.request))) return reply({}, 400);
        return reply(await env.PACT_BRIDGE.getByName('practice:' + role + ':' + get(role)).practice(body, role));
      }
      if (role === 'admin' && op === 'v3-generate') {
        const ctx = await call('admin', 'control', { op: 'v3RosterContext' });
        if (ctx?.error) return reply(ctx, ctx.status || 403);
        if (ctx.started) {
          return reply({ ok: false, passed: false, retryable: false, error: '本场已开始，无法重新生成世界与情报' }, 409);
        }
        if (body.sessionId && body.sessionId !== ctx.sid) {
          return reply({ ok: false, passed: false, retryable: false, error: '场次已变更，请刷新页面' }, 409);
        }
        if (!Array.isArray(ctx.roster) || ctx.roster.length < 10 || ctx.roster.length > 40) {
          return reply({ ok: false, passed: false, retryable: false, error: '当前入场人数需在 10–40 人之间方可生成' }, 409);
        }
        const seed = body.seed != null && String(body.seed).trim() !== '' ? String(body.seed) : randomKey();
        const variant = body.variant === 'A' ? 'A' : body.variant === 'C15' ? 'C15' : (ctx.variant || 'C15');
        const checks = body.checks ?? ctx.checks ?? 5;
        const attempt = generateV3Attempt({ roster: ctx.roster, seed, variant, checks });
        if (attempt.passed && ctx.previousPools?.length &&
            attempt.snapshot.pools.every(p => ctx.previousPools.some(
              q => p.key === q.key && p.points === q.points && p.alive === q.alive))) {
          return reply({ok:true, passed:false, retryable:true, audit:{reasons:['与上次分配相同，重新抽取']}});
        }
        if (!attempt.passed) {
          return reply({
            ok: true,
            passed: false,
            retryable: attempt.retryable,
            seed: attempt.seed,
            audit: attempt.audit,
          });
        }
        const saved = await call('admin', 'control', {
          op: 'saveV3Draft',
          sessionId: ctx.sid,
          snapshot: attempt.snapshot,
        });
        if (saved?.error) {
          return reply({ ok: false, passed: false, retryable: false, error: saved.error }, saved.status || 409);
        }
        const snap = attempt.snapshot;
        return reply({
          ok: true,
          passed: true,
          retryable: false,
          seed: attempt.seed,
          roster_hash: snap.roster_hash,
          audit: attempt.audit,
          preview: {
            roster_n: snap.roster_n,
            roster_hash: snap.roster_hash,
            variant: snap.config_params.variant,
            consolation_rate: snap.config_params.consolation_rate,
            consolation_pair: snap.config_params.consolation_pair,
            consolation_triple: snap.config_params.consolation_triple,
            active_combos: snap.active_combos,
            pools: snap.pools,
            t1_pool_count: attempt.audit.t1_pool_count,
            t1_table_count: attempt.audit.t1_table_count,
            t2_total: attempt.audit.t2_total,
            t2_true: attempt.audit.t2_true,
            t2_false: attempt.audit.t2_false,
            decoy_arch: attempt.audit.decoy_arch,
            decoy_count: attempt.audit.decoy_count,
          },
        });
      }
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
