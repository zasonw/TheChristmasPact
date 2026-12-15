create table pact_admin.worker_credentials (
  token_hash bytea primary key check (octet_length(token_hash) = 32)
);

create table pact_admin.access_links (
  id uuid primary key default gen_random_uuid(),
  role text not null check (role in ('admin', 'station')),
  session_id uuid references pact_admin.sessions(id),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  issued_by uuid references pact_admin.access_links(id),
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check ((role = 'station') = (session_id is not null))
);

create unique index access_active_station on pact_admin.access_links(session_id)
  where role = 'station' and revoked_at is null;

create table pact_admin.access_devices (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references pact_admin.access_links(id),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  expires_at timestamptz not null,
  last_seen timestamptz not null
);
create index access_devices_link on pact_admin.access_devices(link_id);

create table pact_admin.access_audit (
  operation text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  session_id uuid,
  credential_id uuid,
  result text not null
);
create table pact_admin.access_limits (
  scope text not null,
  subject_hash bytea not null,
  bucket bigint not null,
  attempts integer not null,
  primary key (scope, subject_hash)
);

alter table pact_admin.worker_credentials enable row level security;
alter table pact_admin.access_links enable row level security;
alter table pact_admin.access_devices enable row level security;
alter table pact_admin.access_audit enable row level security;
alter table pact_admin.access_limits enable row level security;

create function pact_admin.consume_access_limit(limit_scope text, subject text, allowed integer)
returns boolean language sql set search_path = '' as $$
  insert into pact_admin.access_limits as current_limit
    values (limit_scope, sha256(convert_to(subject, 'UTF8')),
      floor(extract(epoch from clock_timestamp()) / 60)::bigint, 1)
  on conflict (scope, subject_hash) do update set
    attempts = case when current_limit.bucket = excluded.bucket
      then least(current_limit.attempts + 1, 1000000) else 1 end,
    bucket = excluded.bucket
  returning attempts <= allowed;
$$;

create function pact_admin.access_error(code text, status integer default 409)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('error', code, 'status', status);
$$;

alter table pact_admin.stations add column closed_at timestamptz;

create function pact_admin.moderator_authorized()
returns boolean language sql set search_path = '' as $$
  select exists (select 1 from pact_admin.moderators where user_id = auth.uid())
    or exists (
      select 1 from pact_admin.access_devices d join pact_admin.access_links l on l.id = d.link_id
      where d.id::text = current_setting('pact.verified_device', true)
        and l.role = 'admin' and l.revoked_at is null
        and least(l.expires_at, d.expires_at) > clock_timestamp()
    );
$$;

-- Reuse the deployed moderator transactions, preserving their parameters and grants.
-- During cutover, existing signed-in hosts can still complete the current workflow.
do $$
declare
  rpc regprocedure;
  original text;
  revised text;
begin
  foreach rpc in array array[
    'public.pact_moderator_session(text,text,uuid)'::regprocedure,
    'public.pact_moderator_roster(uuid,text,integer,integer,numeric,numeric)'::regprocedure,
    'public.pact_trial_admin(uuid,text,integer,jsonb)'::regprocedure,
    'public.pact_directory(uuid,text,integer,uuid,text,text,text)'::regprocedure,
    'public.pact_start_station(uuid)'::regprocedure
  ] loop
    original := pg_get_functiondef(rpc);
    revised := regexp_replace(original,
      'not exists\s*\(\s*select\s+(1\s+)?from\s+(pact_admin\.)?moderators\s+where\s+user_id\s*=\s*auth\.uid\(\)\s*\)',
      'not pact_admin.moderator_authorized()', 'i');
    if original = revised then raise exception 'Unexpected moderator guard in %', rpc; end if;
    execute revised;
  end loop;
end;
$$;

-- Keep existing phone entry and scoring. Closed stations stop issuing new
-- pairing codes, and current rounds keep their original attempt and deadlines.
do $$
declare
  original text := pg_get_functiondef('public.pact_play(uuid,text,jsonb)'::regprocedure);
  revised text;
begin
  revised := replace(original, 'if op=''pair'' then', $patch$if op='pair' then
    if station.closed_at is not null then return '{"error":"验证台已关闭，请联系主持人"}'; end if;
    if not pact_admin.consume_access_limit('player-code', key_id::text, 6) then
      return '{"error":"请求过多，请稍后再试"}';
    end if;$patch$);
  if original = revised then raise exception 'Existing pairing handler is missing'; end if;
  execute revised;
end;
$$;

create function pact_admin.admin_worker_action(operation text, payload jsonb, issuer uuid, issued_key text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  game pact_admin.sessions%rowtype;
  link pact_admin.access_links%rowtype;
  sid uuid := (payload->>'sessionId')::uuid;
  last_online timestamptz;
  now_at timestamptz := clock_timestamp();
begin
  case operation
  when 'session' then return public.pact_moderator_session(coalesce(payload->>'action', 'status'),
    payload->>'session_title', (payload->>'session_id')::uuid);
  when 'roster' then return public.pact_moderator_roster((payload->>'target_session')::uuid,
    coalesce(payload->>'operation', 'status'), (payload->>'new_count')::integer,
    (payload->>'target_player')::integer, (payload->>'new_points')::numeric, (payload->>'expected_points')::numeric);
  when 'trial' then return public.pact_trial_admin((payload->>'game')::uuid,
    coalesce(payload->>'op','status'), (payload->>'slot')::integer, nullif(payload->'settings','null'));
  when 'directory' then return public.pact_directory((payload->>'game')::uuid,
    coalesce(payload->>'action','list'), (payload->>'slot')::integer, (payload->>'person')::uuid,
    payload->>'nickname', coalesce(payload->>'role_label','玩家'), payload->>'chosen_resource');
  else null;
  end case;

  select * into game from pact_admin.sessions order by created_at desc, id desc limit 1 for update;
  now_at := clock_timestamp();
  if game.id is null or game.id is distinct from sid then
    return pact_admin.access_error('SESSION_CHANGED');
  end if;
  if game.started_at + interval '28 minutes' <= now_at then
    if operation = 'station-status' then return jsonb_build_object('state','CLOSED'); end if;
    return pact_admin.access_error('SESSION_LOCKED');
  end if;

  if operation = 'station-status' then
    select * into link from pact_admin.access_links where session_id = sid and role = 'station'
      and revoked_at is null and expires_at > now_at;
    if not found then return jsonb_build_object('state','CLOSED'); end if;
    select max(last_seen) into last_online from pact_admin.access_devices where link_id = link.id;
    return jsonb_build_object('state', case when last_online >= now_at - interval '15 seconds' then 'CONNECTED'
      when last_online is not null then 'OFFLINE' else 'WAITING' end, 'lastOnline', last_online);
  end if;
  if operation = 'station-issue' then
    if coalesce(issued_key,'') !~ '^[a-f0-9]{64}$' then return pact_admin.access_error('INVALID_REQUEST',400); end if;
    perform public.pact_start_station(sid);
    update pact_admin.stations set closed_at = null where stations.sid = game.id;
  elsif operation = 'station-close' then
    update pact_admin.stations set closed_at = now_at, token = gen_random_uuid() where stations.sid = game.id;
  else return pact_admin.access_error('INVALID_REQUEST',400);
  end if;

  update pact_admin.access_links set revoked_at = now_at where session_id = sid and role = 'station' and revoked_at is null;
  if operation = 'station-close' then return jsonb_build_object('state','CLOSED'); end if;
  insert into pact_admin.access_links(role, session_id, token_hash, issued_by, expires_at)
    values ('station', sid, sha256(convert_to(issued_key, 'UTF8')), issuer, now_at + interval '24 hours');
  return jsonb_build_object('state','WAITING');
end;
$$;

create function pact_admin.station_worker_action(operation text, payload jsonb, game pact_admin.sessions)
returns jsonb language plpgsql set search_path = '' as $$
declare
  desk pact_admin.stations%rowtype;
  moment timestamptz := clock_timestamp();
  response jsonb;
begin
  if game.started_at is null or moment < game.started_at + interval '5 minutes' then
    if operation = 'status' then return '{"idle":true,"waiting":true}'; end if;
    return pact_admin.access_error('NOT_ACTIVE');
  end if;
  select * into desk from pact_admin.stations where sid = game.id and closed_at is null;
  if not found then return pact_admin.access_error('INVALID_LINK',403); end if;
  if operation = 'pair' then
    if not pact_admin.consume_access_limit('station-pair', game.id::text, 12) then
      return pact_admin.access_error('RATE_LIMIT',429);
    end if;
    if coalesce(payload->>'code','') !~ '^[a-fA-F0-9]{8}$' then
      return '{"error":"请检查 8 位配对码"}';
    end if;
    if desk.valid_until > moment and exists (select 1 from pact_admin.identities where credential = desk.player_key) then
      return '{"error":"已有玩家配对，请先清场"}';
    end if;
  end if;
  response := public.pact_station(desk.token, operation, payload);
  if response ? 'round' and jsonb_typeof(response->'round') = 'object' then
    response := jsonb_set(response, '{round}', (response->'round') - 'truth' - 'solution' - 'answers');
  end if;
  return response;
end;
$$;

-- The Edge gateway has one project-local bridge secret, with no unrestricted
-- database credentials. The bridge grants no access without a role capability.
create function public.pact_worker(bridge_key text, caller_role text, operation text, device_key text,
  payload jsonb, issued_key text, request_address text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  link pact_admin.access_links%rowtype;
  device pact_admin.access_devices%rowtype;
  game pact_admin.sessions%rowtype;
  result jsonb;
  now_at timestamptz;
begin
  if coalesce(bridge_key,'') !~ '^[a-f0-9]{64}$' or not exists (
    select 1 from pact_admin.worker_credentials where token_hash = sha256(convert_to(bridge_key,'UTF8'))
  ) then return pact_admin.access_error('UNAVAILABLE',403); end if;
  if coalesce(caller_role,'') not in ('admin','station') or operation is null then
    return pact_admin.access_error('INVALID_REQUEST',400);
  end if;
  perform pg_advisory_xact_lock(72766372180);
  now_at := clock_timestamp();

  if operation = 'exchange' then
    if not pact_admin.consume_access_limit('exchange-' || caller_role, coalesce(request_address,'none'), 20) then
      return pact_admin.access_error('RATE_LIMIT',429);
    end if;
    if coalesce(payload->>'key','') !~ '^[a-f0-9]{64}$' or coalesce(issued_key,'') !~ '^[a-f0-9]{64}$' then
      return pact_admin.access_error('INVALID_LINK',403);
    end if;
    select * into link from pact_admin.access_links where role = caller_role
      and token_hash = sha256(convert_to(payload->>'key','UTF8'));
  elsif coalesce(device_key,'') ~ '^[a-f0-9]{64}$' then
    select * into device from pact_admin.access_devices
      where token_hash = sha256(convert_to(device_key,'UTF8')) and expires_at > now_at;
    if found then select * into link from pact_admin.access_links where id = device.link_id and role = caller_role; end if;
  end if;

  if link.id is null or link.revoked_at is not null or link.expires_at <= now_at then
    if operation = 'exchange' then
      insert into pact_admin.access_audit(operation, session_id, credential_id, result)
        values (operation, link.session_id, link.id, 'INVALID_LINK');
    end if;
    return pact_admin.access_error('INVALID_LINK',403);
  end if;
  if caller_role = 'station' then
    select * into game from pact_admin.sessions order by created_at desc, id desc limit 1 for update;
    now_at := clock_timestamp();
    if game.id is distinct from link.session_id or game.started_at + interval '28 minutes' <= now_at then
      return pact_admin.access_error('INVALID_LINK',403);
    end if;
  end if;

  if operation = 'exchange' then
    if caller_role = 'station' then
      select * into device from pact_admin.access_devices where link_id = link.id;
      if found then
        if device.token_hash = sha256(convert_to(device_key,'UTF8')) and device.expires_at > now_at then
          update pact_admin.access_devices set last_seen = now_at where id = device.id;
          return '{"reuse":true}';
        end if;
        insert into pact_admin.access_audit(operation, session_id, credential_id, result)
          values (operation, link.session_id, link.id, 'ALREADY_BOUND');
        return pact_admin.access_error('ALREADY_BOUND');
      end if;
    end if;
    insert into pact_admin.access_devices(link_id, token_hash, expires_at, last_seen)
      values (link.id, sha256(convert_to(issued_key,'UTF8')), least(link.expires_at,
        now_at + case when caller_role = 'admin' then interval '12 hours' else interval '24 hours' end), now_at);
    result := '{"reuse":false}';
  elsif caller_role = 'admin' then
    if operation = 'logout' then
      delete from pact_admin.access_devices where id = device.id;
      result := '{}'::jsonb;
    elsif operation in ('session','roster','trial','directory','station-status','station-issue','station-close') then
      perform set_config('pact.verified_device', device.id::text, true);
      begin
        result := pact_admin.admin_worker_action(operation, payload, link.id, issued_key);
      exception when sqlstate 'PT409' then result := pact_admin.access_error('SCORE_CHANGED');
        when raise_exception or data_exception or integrity_constraint_violation then
          result := pact_admin.access_error('INVALID_REQUEST',400);
      end;
      perform set_config('pact.verified_device', '', true);
    else return pact_admin.access_error('INVALID_REQUEST',400);
    end if;
  elsif operation in ('status','pair','start','answer','clear') then
    update pact_admin.access_devices set last_seen = now_at
      where id = device.id and last_seen < now_at - interval '4 seconds';
    result := pact_admin.station_worker_action(operation, payload, game);
  else return pact_admin.access_error('INVALID_REQUEST',400);
  end if;

  if operation not in ('status','station-status')
    and not (operation = 'session' and coalesce(payload->>'action','status') = 'status'
      or operation = 'roster' and coalesce(payload->>'operation','status') = 'status'
      or operation = 'trial' and coalesce(payload->>'op','status') in ('status','audit','monitor')
      or operation = 'directory' and coalesce(payload->>'action','list') in ('list','details')) then
    insert into pact_admin.access_audit(operation, session_id, credential_id, result)
      values (operation, coalesce(link.session_id,
        (select id from pact_admin.sessions order by created_at desc,id desc limit 1)),
        link.id, case when result ? 'error' then 'REJECTED' else 'OK' end);
  end if;
  return result;
end;
$$;

revoke all on function public.pact_worker(text,text,text,text,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.pact_worker(text,text,text,text,jsonb,text,text) to anon;
revoke all on function pact_admin.moderator_authorized(), pact_admin.consume_access_limit(text,text,integer),
  pact_admin.access_error(text,integer), pact_admin.admin_worker_action(text,jsonb,uuid,text),
  pact_admin.station_worker_action(text,jsonb,pact_admin.sessions) from public, anon, authenticated;


