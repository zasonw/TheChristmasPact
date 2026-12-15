-- Upgrades may have installed the finish feature before reusable cards.
-- Reapply the shared deadline only where the old constant is still present.
do $install$
declare fn record;
begin
  for fn in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','pact_admin') and p.proname in ('pact_worker','redeem','final_scores')
      and p.prosrc like '%28 minutes%'
  loop
    execute regexp_replace(pg_get_functiondef(fn.oid),
      $re$((?:[a-z_]+\.)?)started_at\s*\+\s*interval '28 minutes'$re$,
      $expr$coalesce(\1ended_early_at, \1started_at + \1duration_minutes * interval '1 minute')$expr$, 'gi');
  end loop;
end $install$;
create or replace function pact_admin.control(p jsonb) returns jsonb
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
   return jsonb_build_object('id',g.id,'title',g.title,'duration',g.duration_minutes,'finished',g.ended_early_at,'now',clock_timestamp(),'start',g.started_at,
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
 elsif op='finish' then
   perform public.pact_moderator_session('finish',null,g.id);
 elsif op='configure' then
   if (p->>'duration')::int in (28,35) and g.started_at is null then
     update sessions set duration_minutes=(p->>'duration')::int where id=g.id;
   end if;
   if (p->'settings'->>'checks')::integer>3 or not (p->'settings'->'games' ?| array['spot','cards']) or not (p->'settings'->'games' ?| array['split','order']) then raise exception 'Invalid configuration'; end if;
   perform public.pact_trial_admin(g.id,'configure',null,p->'settings');
 elsif op='reset' and (amount>0 or g.started_at is not null) then
   if amount=0 then amount:=greatest(2,g.player_count); end if;
   insert into sessions(title,trial_rules,duration_minutes) values(g.title,g.trial_rules,g.duration_minutes) returning id into next_id;
   update sessions set admission=false,retired_at=clock_timestamp(),successor=next_id where id=g.id;
   update identities set host_note='',admitted=false,profile=null,credential=null,code=null,seen=null,pair_code=null where sid=g.id;
   update players set score_token=gen_random_uuid() where session_id=g.id;
   update stations set player_key=null,valid_until=null,attempt=null,token=gen_random_uuid(),closed_at=clock_timestamp() where sid=g.id;
   update rounds set state='expired',ended=clock_timestamp() where sid=g.id and state in ('waiting','playing');
   perform public.pact_moderator_roster(next_id,'resize',amount);
   perform public.pact_trial_admin(next_id,'setup');
   perform activate_event(next_id);
   update identities set code=null where sid=next_id;
   update requests set status='expired' where sid=g.id and status in ('pending','voting');
   update access_links set session_id=next_id where role='station' and revoked_at is null;
   insert into stations(sid,lane,managed,closed_at)
    select next_id,t.name,true,case when l.id is null then clock_timestamp() end from (values('A'),('B')) t(name)
    left join access_links l on l.role='station' and l.lane=t.name and l.session_id=next_id and l.revoked_at is null;
   return jsonb_build_object('id',next_id);
 else return access_error('INVALID_REQUEST',400);
 end if;
 return '{"ok":true}';
end $$;
