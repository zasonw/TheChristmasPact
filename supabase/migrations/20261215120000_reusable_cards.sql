alter table pact_admin.identities add column admitted boolean not null default false;
alter table pact_admin.sessions add column admission boolean not null default false,
 add column retired_at timestamptz, add column successor uuid;
create table pact_admin.cards (
 n integer primary key check(n between 1 and 200),
 qr bytea unique not null, pin bytea unique not null,
 enabled boolean not null default true
);
alter table pact_admin.cards enable row level security;
revoke all on pact_admin.cards from public,anon,authenticated;

-- Keep the PIN verifier separate from the credential table.
create table pact_admin.card_secret(secret bytea not null);
alter table pact_admin.card_secret enable row level security;
revoke all on pact_admin.card_secret from public,anon,authenticated;
insert into pact_admin.card_secret values(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')));
create function pact_admin.card_hash(value text) returns bytea language sql stable
 set search_path='' as $$select sha256(secret||convert_to(value,'UTF8')) from pact_admin.card_secret$$;

create function pact_admin.redeem(p jsonb, address text, old_device text)
returns jsonb language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare g sessions; i identities; k text:=p->>'key'; fresh uuid; proof text;
 denied jsonb:='{"error":"暂时无法入场，请核对卡片或联系主持人"}';
begin
 if not consume_access_limit('card-network',coalesce(address,'unknown'),90)
   or not consume_access_limit('card-client',coalesce(address,'unknown')||coalesce(p->>'client',''),10)
 then return '{"error":"请求过多，请稍后再试"}'; end if;
 select * into g from sessions order by created_at desc,id desc limit 1 for update;
 if not g.admission or g.retired_at is not null or g.started_at+interval '28 minutes'<=clock_timestamp()
    or coalesce(k,'') !~ '^([0-9]{6}|[a-f0-9]{64})$' then return denied; end if;
 select x.* into i from identities x join cards c using(n) where x.sid=g.id and c.enabled
    and (case when length(k)=6 then c.pin else c.qr end)=card_hash(k);
 if not found then return denied; end if;
 if old_device=i.credential::text then return jsonb_build_object('token',i.credential); end if;
 proof:=encode(card_hash(g.id::text||':'||coalesce(i.credential::text,'')||':'||k),'hex');
 if p ? 'proof' and p->>'proof' is distinct from proof then return denied; end if;
 if i.credential is not null and not (p ? 'proof') then
   return jsonb_build_object('confirm',i.n,'proof',proof);
 end if;
 fresh:=gen_random_uuid();
 update identities set credential=fresh,admitted=true,code=null,seen=clock_timestamp() where sid=g.id and n=i.n;
 update stations set player_key=fresh where sid=g.id and player_key=i.credential;
 return jsonb_build_object('token',fresh);
end $$;

create function pact_admin.control(p jsonb) returns jsonb
language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare g sessions; op text:=coalesce(p->>'op','status'); requested uuid:=(p->>'sessionId')::uuid;
 slot integer:=(p->>'n')::int; lane_id text:=p->>'lane'; row_card jsonb; amount integer;
 next_id uuid; entry integer; monitor jsonb; people jsonb; desks jsonb; issue boolean;
begin
 select * into g from sessions order by created_at desc,id desc limit 1 for update;
 if op='reset' and exists(select from sessions where id=requested and successor=g.id) then
   return jsonb_build_object('id',g.id);
 end if;
 if op<>'status' and (g.id is null or g.id is distinct from requested) then return access_error('SESSION_CHANGED'); end if;
 select count(*) into amount from cards;
 if op='status' then
   monitor:=public.pact_trial_admin(g.id,'monitor');
   select jsonb_agg(jsonb_build_object('n',x.n,'note',x.host_note,'resource',x.resource,'wish',x.wish,
     'enabled',c.enabled,'entered',x.admitted or x.credential is not null,'online',x.seen>clock_timestamp()-interval '20 seconds',
     'team',(select min(n) from identities where sid=g.id and team=x.team having count(*)>1),
     'clues',(select jsonb_agg(jsonb_build_array(num,clue) order by num) from intel where sid=g.id and x.n=any(owners)),
     'net',(select coalesce(sum(case when r.state='won' then 1 else -1 end),0) from debits d join rounds r on r.id=d.attempt where d.sid=g.id and d.n=x.n),
     'checks',(select count(*) from debits where sid=g.id and n=x.n)) order by x.n)
    into people from identities x left join cards c using(n) where x.sid=g.id;
   select jsonb_agg(jsonb_build_object('lane',l.lane,'connected',d.last_seen>clock_timestamp()-interval '16 seconds',
     'bound',d.id is not null,'n',case when s.valid_until>clock_timestamp() then i.n end,'until',s.valid_until)
     order by l.lane) into desks from access_links l left join access_devices d on d.link_id=l.id and d.expires_at>clock_timestamp()
     left join stations s on s.sid=g.id and s.lane=l.lane left join identities i on i.credential=s.player_key
     where l.role='station' and l.revoked_at is null and l.session_id=g.id;
   return jsonb_build_object('id',g.id,'title',g.title,'now',clock_timestamp(),'start',g.started_at,
     'admission',g.admission,'count',amount,'people',people,'monitor',monitor,'desks',desks,
     'results',(select jsonb_agg(to_jsonb(f) order by rank_no,player) from final_scores(g.id) f
       join identities x on x.sid=g.id and x.n=f.player where x.admitted or x.credential is not null));
 elsif op in ('init','replace') then
   issue:=op='init';
   if issue and (amount<>0 or g.started_at is not null or exists(select from identities where sid=g.id and credential is not null))
      then return access_error('ALREADY_INITIALIZED'); end if;
   if not issue and (jsonb_array_length(p->'cards')<>1 or not exists(select from cards where n=slot)) then raise exception 'Invalid replacement'; end if;
   entry:=0;
   for row_card in select value from jsonb_array_elements(p->'cards') loop
     entry:=entry+1;
     if coalesce(row_card->>'qr','') !~ '^[a-f0-9]{64}$' or coalesce(row_card->>'pin','') !~ '^[0-9]{6}$' then raise exception 'Invalid card'; end if;
     if issue then
       insert into cards(n,qr,pin) values(entry,card_hash(row_card->>'qr'),card_hash(row_card->>'pin'));
     else
       update cards set qr=card_hash(row_card->>'qr'),pin=card_hash(row_card->>'pin'),enabled=true where n=slot;
       update identities set credential=null,code=null,seen=null where sid=g.id and n=slot;
     end if;
   end loop;
   if not issue and entry<>1 then raise exception 'Missing replacement'; end if;
   if entry=0 then raise exception 'Empty'; end if;
   if issue then
     if entry<greatest(2,g.player_count) then raise exception 'Roster too small'; end if;
     for j in g.player_count+1..entry loop
       insert into players(session_id,player_number) values(g.id,j) on conflict do nothing;
       insert into identities(sid,n) values(g.id,j);
       perform deal(g.id,j);
     end loop;
     update sessions set player_count=entry where id=g.id;
     update identities set code=null where sid=g.id;
   end if;
 elsif op='toggle' then
   update cards set enabled=(p->>'enabled')::boolean where n=slot;
   if not (p->>'enabled')::boolean then update identities set credential=null,seen=null where sid=g.id and n=slot; end if;
 elsif op='note' then
   update identities set host_note=coalesce(p->>'note','') where sid=g.id and n=slot;
 elsif op='unbind' then
   delete from access_devices where link_id in (select id from access_links where role='station' and lane=lane_id);
 elsif op='open' and amount>0 and g.started_at is null then
   update sessions set admission=true where id=g.id;
 elsif op='start' and g.admission then
   perform public.pact_moderator_session('start',null,g.id);
 elsif op='configure' then
   if (p->'settings'->>'checks')::integer>3 or not (p->'settings'->'games' ?| array['spot','cards']) or not (p->'settings'->'games' ?| array['split','order']) then raise exception 'Invalid configuration'; end if;
   perform public.pact_trial_admin(g.id,'configure',null,p->'settings');
 elsif op='reset' and amount>0 then
   insert into sessions(title,trial_rules) values(g.title,g.trial_rules) returning id into next_id;
   update sessions set admission=false,retired_at=clock_timestamp(),successor=next_id where id=g.id;
   update identities set host_note='',admitted=false,profile=null,credential=null,code=null,seen=null,pair_code=null where sid=g.id;
   update players set score_token=gen_random_uuid() where session_id=g.id;
   update stations set player_key=null,valid_until=null,attempt=null,token=gen_random_uuid(),closed_at=clock_timestamp() where sid=g.id;
   update rounds set state='expired',ended=clock_timestamp() where sid=g.id and state in ('waiting','playing');
   perform public.pact_moderator_roster(next_id,'resize',amount);
   perform public.pact_trial_admin(next_id,'setup');
   perform activate_event(next_id);
   update identities set code=null where sid=next_id;
   update access_links set session_id=next_id where role='station' and revoked_at is null;
   insert into stations(sid,lane,managed,closed_at)
    select next_id,t.name,true,case when l.id is null then clock_timestamp() end from (values('A'),('B')) t(name)
    left join access_links l on l.role='station' and l.lane=t.name and l.session_id=next_id and l.revoked_at is null;
   return jsonb_build_object('id',next_id);
 else return access_error('INVALID_REQUEST',400);
 end if;
 return '{"ok":true}';
end $$;
revoke all on function pact_admin.redeem(jsonb,text,text),pact_admin.card_hash(text),pact_admin.control(jsonb) from public,anon,authenticated;
-- Bridge authorization and session scope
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
  if caller_role='player' and operation='redeem' then
    perform pg_advisory_xact_lock(72766372180);
    return pact_admin.redeem(payload,request_address,device_key);
  end if;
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
    if game.id is distinct from link.session_id then
      return pact_admin.access_error('INVALID_LINK',403);
    end if;
  end if;

  if operation = 'exchange' then
    if caller_role = 'station' then
      delete from pact_admin.access_devices where link_id=link.id and expires_at<=now_at;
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
    elsif operation in ('control','session','roster','trial','directory','station-status','station-issue','station-close') then
      perform set_config('pact.verified_device', device.id::text, true);
      begin
        if operation='control' then
          result:=pact_admin.control(payload);
        elsif operation not in ('station-issue','station-close','station-status') and exists(select from pact_admin.cards) then
          return pact_admin.access_error('INVALID_REQUEST',400);
        else
          result := pact_admin.admin_worker_action(operation, payload, link.id, issued_key);
          if operation='station-issue' and not result ? 'error' then
            update pact_admin.access_links set expires_at='infinity' where role='station' and token_hash=sha256(convert_to(issued_key,'UTF8'));
          end if;
        end if;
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
    if operation<>'status' and exists(select from pact_admin.cards) and (payload->>'sessionId') is distinct from game.id::text then
      return '{"error":"场次已更换，请重新配对"}';
    end if;
    if game.started_at + interval '28 minutes'<=now_at then
      result:='{"idle":true,"waiting":true,"ended":true}';
    else
      result := pact_admin.station_worker_action(operation, payload || jsonb_build_object('lane',link.lane), game);
    end if;
    result:=result||jsonb_build_object('lane',link.lane,'sessionId',game.id,'title',game.title,'now',clock_timestamp(),'stop',game.started_at+interval '28 minutes');
  else return pact_admin.access_error('INVALID_REQUEST',400);
  end if;

  if operation not in ('status','station-status')
    and not (operation='control' and payload->>'op'='status' or operation = 'session' and coalesce(payload->>'action','status') = 'status'
      or operation = 'roster' and coalesce(payload->>'operation','status') = 'status'
      or operation = 'trial' and coalesce(payload->>'op','status') in ('status','audit','monitor')
      or operation = 'directory' and coalesce(payload->>'action','list') in ('list','details')) then
    insert into pact_admin.access_audit(operation, session_id, credential_id, result)
      values (case when operation='control' then 'control-'||left(payload->>'op',16) else operation end, coalesce(link.session_id,
        (select id from pact_admin.sessions order by created_at desc,id desc limit 1)),
        link.id, case when result ? 'error' then 'REJECTED' else 'OK' end);
  end if;
  return result;
end;
$function$

;
create or replace function pact_admin.final_scores(g uuid)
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
   where i.sid=g and (i.admitted or i.credential is not null or not exists(select from pact_admin.cards)) and exists(select from sessions where id=g and content_version is not null and started_at+interval '28 minutes'<=statement_timestamp())
 )
 select n,label,round(a,2),w,v,round(a+w+v,2),rank() over(order by a+w+v desc) from parts
$$;

create or replace function pact_admin.moderator_authorized()
returns boolean language sql set search_path = '' as $$
  select (not exists(select from pact_admin.cards) and exists (select 1 from pact_admin.moderators where user_id = auth.uid()))
    or exists (
      select 1 from pact_admin.access_devices d join pact_admin.access_links l on l.id = d.link_id
      where d.id::text = current_setting('pact.verified_device', true)
        and l.role = 'admin' and l.revoked_at is null
        and least(l.expires_at, d.expires_at) > clock_timestamp()
    );
$$;
