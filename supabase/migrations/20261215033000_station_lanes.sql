-- The actual event content is supplied privately, never bundled with assets.
create table pact_admin.event_content(version text primary key, data jsonb not null);
alter table pact_admin.event_content enable row level security;
revoke all on pact_admin.event_content from public,anon,authenticated;
alter table pact_admin.sessions add column content_version text references pact_admin.event_content;
alter table pact_admin.identities add column wish_target text;

create function pact_admin.deal(g uuid, player_no integer) returns void
language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
 c jsonb; card jsonb; res text; target text; clue_code text; old_num integer;
begin
 select data into c from sessions s join event_content e on e.version=s.content_version where s.id=g;
 if c is null then return; end if;
 card:=c->'players'->(((player_no-1)%20+1)::text);
 select case when profile is null then card->>0 else resource end, first_clue into res,old_num from identities where sid=g and n=player_no;
 select key into clue_code from jsonb_each(c->'initial') where value->>0=res order by (key=card->>1) desc,key limit 1;
 if clue_code is null then raise exception 'Resource not in this edition'; end if;
 target:=card->>2;
 if target=res then target:=card->>0; end if;
 insert into intel(sid,num,owners,truth,clue) values(g,100+player_no,array[player_no],true,clue_code||' · '||(c->'initial'->clue_code->>1))
 on conflict(sid,num) do update set clue=excluded.clue,truth=true,owners=excluded.owners;
 update identities set first_clue=100+player_no,resource=res,wish_target=target,wish='最终有效联盟中有持有「'||target||'」的队友' where sid=g and n=player_no;
 if old_num is not null and old_num<>100+player_no then raise exception 'Unexpected clue number'; end if;
end $$;

create function pact_admin.activate_event(g uuid) returns void language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare c jsonb; i integer;
begin
 select data into c from event_content where version='2.3';
 if c is null then return; end if;
 update sessions set content_version='2.3' where id=g and started_at is null;
 if not found then raise exception 'Already started'; end if;
 delete from intel where sid=g;
 insert into intel(sid,num,clue,truth) select g,key::integer,value->>0,(value->>1)::boolean from jsonb_each(c->'clues');
 for i in select n from identities where sid=g loop perform deal(g,i); end loop;
end $$;

-- Derive verification credit from the unique attempt ledger. Re-reading never posts points.
create function pact_admin.final_scores(g uuid)
returns table(player integer, combination text, alliance numeric, wish_points integer, verification integer, total numeric, rank_no bigint)
language sql stable set search_path=pg_catalog,pact_admin,pg_temp as $$
 with pools as (
   select p->>'id' as label, (p->>'points')::numeric as points, p->'resources' as resources
   from sessions s join event_content e on s.content_version=e.version
   cross join lateral jsonb_array_elements(e.data->'pools') p where s.id=g
 ), teams as (
   select team,jsonb_agg(distinct resource) resources from identities where sid=g group by team
 ), parts as (
   select i.n,p.label,coalesce(p.points/count(*) over(partition by p.label),0) a,
     case when p.label is not null and t.resources ? i.wish_target then 2 else 0 end w,
     (select coalesce(sum(case when h.state='won' then 1 else -1 end),0)::integer
        from debits d join rounds h on h.id=d.attempt where d.sid=g and d.n=i.n) v
   from identities i join teams t using(team)
   left join pools p on t.resources @> p.resources and t.resources <@ p.resources
   where i.sid=g and exists(select from sessions where id=g and content_version is not null and started_at+interval '28 minutes'<=statement_timestamp())
 )
 select n,label,round(a,2),w,v,round(a+w+v,2),rank() over(order by a+w+v desc) from parts
$$;
revoke all on function pact_admin.final_scores(uuid),pact_admin.activate_event(uuid),pact_admin.deal(uuid,integer) from public,anon,authenticated;
create or replace function public.pact_directory(game uuid, action text default 'list',
  slot int default null, person uuid default null, nickname text default null, role_label text default '玩家', chosen_resource text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
  s sessions; new_n int; first_num int; who uuid:=person; assigned text;
begin
  if not pact_admin.moderator_authorized() then raise insufficient_privilege; end if;
  if action in ('assign','append') then
    perform pg_advisory_xact_lock(72766372180);
    select * into strict s from sessions where id=game for update;
    if clock_timestamp()>=s.started_at+interval '28 minutes'
       or not exists(select from identities where sid=game)
    then raise exception 'Need an open trial'; end if;
    if who is null then
      if s.content_version is not null then
        assigned:=coalesce(chosen_resource,case when action='assign' then (select resource from identities where sid=game and n=slot) end,
          (select data->'players'->((s.player_count%20+1)::text)->>0 from event_content where version=s.content_version));
      else
      if chosen_resource is not null and chosen_resource not in ('铃铛','松枝','蜡烛') then raise exception 'Invalid resource'; end if;
      assigned:=coalesce(chosen_resource,
        case when action='assign' then (select resource from identities where sid=game and n=slot) end,
        (array['铃铛','松枝','蜡烛'])[1+(s.player_count+1)%3]);
      end if;
      insert into profiles(nickname,role_name,resource) values(btrim(nickname),btrim(role_label),assigned) returning id into who;
    else
      select resource into strict assigned from profiles where id=who;
    end if;
    if action='assign' then
      update identities set profile=who,resource=assigned where sid=game and n=slot and profile is null
        and (resource=assigned or (credential is null and seen is null and s.started_at is null));
      if not found then raise exception 'Identity unavailable'; end if;
    else
      new_n:=s.player_count+1;
      if new_n>200 then raise exception 'Full roster'; end if;
      -- A previously reduced score roster may have a dormant slot. Don't
      -- reactivate somebody else's score link.
      insert into players(session_id,player_number) values(game,new_n)
        on conflict(session_id,player_number) do update set score_token=gen_random_uuid(),points=0;
      if s.content_version is null then
      select max(i.num)+1 into first_num from intel i where sid=game;
      insert into intel(sid,num,clue,truth,owners)
        select game,j,format('测试档案 %s 号的封蜡是红色。',j),random()<0.5,
          case when j=first_num then array[new_n] else '{}'::int[] end
        from generate_series(first_num,first_num+2) j;
      end if;
      insert into identities(sid,n,profile,first_clue,resource,wish)
        values(game,new_n,who,first_num,assigned,
          (array['收集两种资源','与持有松枝的玩家结盟','找到一条错误情报'])[1+new_n%3]);
      update sessions set player_count=new_n where id=game;
    end if;
    if s.content_version is not null then perform deal(game,coalesce(new_n,slot)); end if;
  elsif action='details' then
    return (select jsonb_build_object('wish',wish,'clues',
      (select jsonb_agg(jsonb_build_array(i.num,i.clue) order by i.num)
       from intel i where i.sid=game and slot=any(i.owners)))
      from identities where sid=game and n=slot);
  elsif action is distinct from 'list' then raise exception 'Unknown operation';
  end if;
  return jsonb_build_object(
    'people',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',p.nickname,'role',p.role_name,'resource',p.resource) order by p.nickname) from profiles p),'[]'),
    'slots',coalesce((select jsonb_agg(jsonb_build_object('n',n,'profile',profile,'resource',resource,
      'entered',credential is not null) order by n) from identities where sid=game),'[]'));
end $$;
alter table pact_admin.stations add column lane text not null default 'A' check(lane in ('A','B')), add column managed boolean default false not null,
 drop constraint stations_sid_key, add unique(sid,lane);
alter table pact_admin.access_links add column lane text not null default 'A' check(lane in ('A','B'));
drop index pact_admin.access_active_station;
create unique index access_active_station on pact_admin.access_links(session_id,lane) where role='station' and revoked_at is null;
alter table pact_admin.identities add column host_note text default '' check(length(host_note)<=120);
create table pact_admin.gifts(sid uuid,n integer,item integer,kind text not null, primary key(sid,n,item),foreign key(sid,n) references pact_admin.identities on delete cascade);
alter table pact_admin.gifts enable row level security;
revoke all on pact_admin.gifts from public, anon, authenticated;
CREATE OR REPLACE FUNCTION public.pact_start_station(game uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare station_token uuid;
begin
  if not pact_admin.moderator_authorized() then
    raise exception 'Moderator access required';
  end if;
  perform from sessions where id=game and
    (started_at is null or clock_timestamp()<started_at+interval '28 minutes') for update;
  if not found then raise exception 'Session closed'; end if;
  if not exists(select from stations where sid=game) and exists(
    select from rounds where sid=game and team is null and state='playing' and deadline>clock_timestamp()
  ) then raise exception 'Wait for active phone challenges'; end if;
  if exists(select from stations where sid=game and managed) then raise exception 'Use private station links'; end if;
  insert into stations(sid) values(game)
    on conflict(sid,lane) do update set token=gen_random_uuid()
    returning token into station_token;
  return station_token;
end $function$
;
CREATE OR REPLACE FUNCTION public.pact_worker(bridge_key text, caller_role text, operation text, device_key text, payload jsonb, issued_key text, request_address text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  elsif operation in ('status','pair','pick','start','answer','clear') then
    update pact_admin.access_devices set last_seen = now_at
      where id = device.id and last_seen < now_at - interval '4 seconds';
    result := pact_admin.station_worker_action(operation, payload || jsonb_build_object('lane',link.lane), game);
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
$function$

;
CREATE OR REPLACE FUNCTION pact_admin.admin_worker_action(operation text, payload jsonb, issuer uuid, issued_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  game pact_admin.sessions%rowtype;
  link pact_admin.access_links%rowtype;
  sid uuid := (payload->>'sessionId')::uuid;
  lane_id text := coalesce(payload->>'lane','A');
  rows_out jsonb;
  last_online timestamptz;
  now_at timestamptz := clock_timestamp();
begin
  if lane_id not in ('A','B') then return pact_admin.access_error('INVALID_REQUEST',400); end if;
  if operation='trial' and payload->>'op'='results' then
    return coalesce((select jsonb_agg(to_jsonb(scores) order by rank_no,player) from pact_admin.final_scores((payload->>'game')::uuid) scores),'[]');
  end if;
  if operation='trial' and payload->>'op'='note' then
    update pact_admin.identities set host_note=coalesce(payload->>'note','') where identities.sid=(payload->>'game')::uuid and n=(payload->>'slot')::int;
    if not found then return pact_admin.access_error('INVALID_REQUEST',400); end if;
    return '{"ok":true}';
  end if;
  case operation
  when 'session' then return public.pact_moderator_session(coalesce(payload->>'action', 'status'),
    payload->>'session_title', (payload->>'session_id')::uuid);
  when 'roster' then return public.pact_moderator_roster((payload->>'target_session')::uuid,
    coalesce(payload->>'operation', 'status'), (payload->>'new_count')::integer,
    (payload->>'target_player')::integer, (payload->>'new_points')::numeric, (payload->>'expected_points')::numeric);
  when 'trial' then rows_out:=public.pact_trial_admin((payload->>'game')::uuid,
    coalesce(payload->>'op','status'), (payload->>'slot')::integer, nullif(payload->'settings','null'));
    if payload->>'op'='setup' then
      perform pact_admin.activate_event((payload->>'game')::uuid);
      insert into pact_admin.stations(sid,managed,closed_at) values((payload->>'game')::uuid,true,clock_timestamp()) on conflict do nothing;
    end if;
    if payload->>'op'='monitor' then
      rows_out:=rows_out||jsonb_build_object('edition',(select content_version from pact_admin.sessions where id=(payload->>'game')::uuid));
    end if;
    if jsonb_typeof(rows_out)='array' then
      select jsonb_agg(r||jsonb_build_object('note',i.host_note,'net',
        (select coalesce(sum(case when h.state='won' then 1 else -1 end),0) from pact_admin.debits d join pact_admin.rounds h on d.attempt=h.id where d.sid=i.sid and d.n=i.n)) order by i.n)
      into rows_out from jsonb_array_elements(rows_out) r join pact_admin.identities i on i.sid=(payload->>'game')::uuid and i.n=(r->>'n')::int;
    end if;
    return rows_out;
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
    select * into link from pact_admin.access_links where session_id = sid and lane=lane_id and role = 'station'
      and revoked_at is null and expires_at > now_at;
    if not found then return jsonb_build_object('state','CLOSED'); end if;
    select max(last_seen) into last_online from pact_admin.access_devices where link_id = link.id;
    return jsonb_build_object('state', case when last_online >= now_at - interval '15 seconds' then 'CONNECTED'
      when last_online is not null then 'OFFLINE' else 'WAITING' end, 'lastOnline', last_online);
  end if;
  if operation = 'station-issue' then
    if coalesce(issued_key,'') !~ '^[a-f0-9]{64}$' then return pact_admin.access_error('INVALID_REQUEST',400); end if;
    if not exists(select from pact_admin.identities where identities.sid=game.id) then raise exception 'No players'; end if;
    insert into pact_admin.stations(sid,lane,managed) values(game.id,lane_id,true)
    on conflict on constraint stations_sid_lane_key do update set closed_at=null,token=gen_random_uuid(),managed=true;
  elsif operation = 'station-close' then
    update pact_admin.stations set closed_at = now_at, token = gen_random_uuid() where stations.sid = game.id and lane=lane_id;
  else return pact_admin.access_error('INVALID_REQUEST',400);
  end if;

  update pact_admin.access_links set revoked_at = now_at where session_id = sid and lane=lane_id and role = 'station' and revoked_at is null;
  if operation = 'station-close' then return jsonb_build_object('state','CLOSED'); end if;
  insert into pact_admin.access_links(lane, role, session_id, token_hash, issued_by, expires_at)
    values (lane_id,'station', sid, sha256(convert_to(issued_key, 'UTF8')), issuer, now_at + interval '24 hours');
  return jsonb_build_object('state','WAITING');
end;
$function$
;
CREATE OR REPLACE FUNCTION public.pact_play(key_id uuid, op text DEFAULT 'status'::text, data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
  game sessions;
  player identities;
  result jsonb;
  target int;
  station stations;
begin
  select * into game from sessions where id=(select sid from identities where credential=key_id) for update;
  select * into player from identities where sid=game.id and credential=key_id;
  if player.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
  select * into station from stations where sid=game.id order by (player_key is not distinct from key_id and valid_until>clock_timestamp()) desc nulls last,closed_at nulls first limit 1;
  if station.sid is null then return pact_admin.directory_play(key_id,op,data); end if;
  if op='pair' then
    if station.closed_at is not null then return '{"error":"验证台已关闭，请联系主持人"}'; end if;
    if not pact_admin.consume_access_limit('player-code', key_id::text, 6) then
      return '{"error":"请求过多，请稍后再试"}';
    end if;
    target:=(data->>'item')::int;
    if station.managed and (not exists(select from rounds where sid=game.id and team is not null and not demo and state='won' and item=target and player.n=any(members))
      or exists(select from rounds where sid=game.id and team is null and not demo and leader=player.n and item=target)) then return '{"error":"仅限本人赢得且未尝试的联盟情报"}'; end if;
    if game.started_at is null or clock_timestamp()<game.started_at+interval '5 minutes'
       or clock_timestamp()>=game.started_at+interval '28 minutes'
       or not exists(select from intel where sid=game.id and num=target and cardinality(owners)>0)
       or exists(select from rounds where sid=game.id and leader=player.n and team is null
          and item=target and state='won' and not demo) then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    if station.player_key=key_id and station.valid_until>clock_timestamp() then
      return '{"error":"已配对，请在验证台继续"}';
    end if;
    update identities set pair_code=lpad((('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint%100000000)::text,8,'0'), pair_item=target,
      pair_until=least(clock_timestamp()+interval '2 minutes',game.started_at+interval '28 minutes')
      where credential=key_id;
    return '{"ok":true}';
  elsif op='unpair' then
    update identities set pair_code=null where credential=key_id;
    update stations set player_key=null, item=null, attempt=null,valid_until=null
      where sid=game.id and player_key=key_id and attempt is null;
    return '{"ok":true}';
  elsif op='open' and data->>'kind' in ('spot','cards') then
    return '{"error":"请前往主持人的验证台"}';
  elsif op in ('answer','quit') and exists(select from rounds where sid=game.id
      and id=(data->>'id')::uuid and team is null and state='playing') then
    return '{"error":"请在验证台完成本轮"}';
  end if;
  result:=pact_admin.directory_play(key_id,op,data);
  if op='status' then
    if game.content_version is not null and game.started_at+interval '28 minutes'<=clock_timestamp() then
      result:=result||jsonb_build_object('final',(select to_jsonb(scores)-'rank_no' from final_scores(game.id) scores where scores.player=player.n));
    end if;
    result:=result||jsonb_build_object('station',true,'managed',station.managed,
      'pair',case when player.pair_code is not null and player.pair_until>clock_timestamp()
        then jsonb_build_object('code',player.pair_code,'item',player.pair_item,'until',player.pair_until) end,
      'paired',case when station.player_key=key_id and station.valid_until>clock_timestamp()
        and station.attempt is null then station.item end);
    if result#>>'{round,state}'='playing' and result#>>'{round,kind}' in ('spot','cards') then
      result:=jsonb_set(result,'{round}',((result->'round') - 'board' - 'watch' - 'switchAt')||'{"station":true}'::jsonb);
    end if;
  end if;
  return result;
end $function$
;
CREATE OR REPLACE FUNCTION pact_admin.station_worker_action(operation text, payload jsonb, game pact_admin.sessions)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  desk pact_admin.stations%rowtype;
  person int;
  chosen text;
  moment timestamptz := clock_timestamp();
  response jsonb;
begin
  if game.started_at is null or moment < game.started_at + interval '5 minutes' then
    if operation = 'status' then return '{"idle":true,"waiting":true}'; end if;
    return pact_admin.access_error('NOT_ACTIVE');
  end if;
  select * into desk from pact_admin.stations where sid = game.id and lane=payload->>'lane' and closed_at is null;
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
  select n into person from pact_admin.identities where credential=desk.player_key and sid=game.id;
  if operation in ('pick','start') then
    if person is null or desk.valid_until<=moment or payload->>'pair' is distinct from desk.valid_until::text or desk.attempt is not null then return '{"error":"请重新配对"}'; end if;
    if operation='pick' then
      insert into pact_admin.gifts(sid,n,item,kind)
      select game.id,person,desk.item,k from jsonb_array_elements_text(game.trial_rules->'games') k
        where k in ('spot','cards') order by random() limit 1 on conflict do nothing;
      operation:='status';
    else
      select kind into chosen from pact_admin.gifts where sid=game.id and n=person and item=desk.item;
      if chosen is null or chosen is distinct from payload->>'kind' then return '{"error":"请先选择礼盒"}'; end if;
      if not exists(select from pact_admin.rounds where sid=game.id and team is not null and not demo and state='won' and item=desk.item and person=any(members))
        or exists(select from pact_admin.rounds where sid=game.id and team is null and not demo and leader=person and item=desk.item)
        or (select count(*) from pact_admin.debits where sid=game.id and n=person)>=3 then return '{"error":"本条情报不可验证或次数已用完"}'; end if;
    end if;
  end if;
  response := public.pact_station(desk.token, operation, payload);
  if response ? 'round' and jsonb_typeof(response->'round') = 'object' then
    response := jsonb_set(response, '{round}', (response->'round') - 'truth' - 'solution' - 'answers');
  end if;
  if response ? 'n' then
    select kind into chosen from pact_admin.gifts where sid=game.id and n=(response->>'n')::int and item=(response->>'item')::int;
    response:=response||jsonb_build_object('lane',desk.lane,'gift',chosen,'stop',game.started_at+interval '28 minutes');
  end if;
  return response;
end;
$function$
;
