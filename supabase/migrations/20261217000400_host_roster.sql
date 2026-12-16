CREATE OR REPLACE FUNCTION pact_admin.deal(g uuid, player_no integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
 c jsonb; card jsonb; res text; target text; clue_code text; clue_text text; old_num integer;
begin
 select data into c from sessions s join event_content e on e.version=s.content_version where s.id=g;
 if c is null then return; end if;
 card:=c->'players'->(case when c->'players' ? player_no::text then player_no else (player_no-1)%20+1 end)::text;
 select case when profile is null then card->>0 else resource end, first_clue into res,old_num from identities where sid=g and n=player_no;
  if player_no between 25 and 40 and c ? 'starting29' then
   res:=case when player_no<=29 then '礼物' when player_no<=33 then '星星'
     when player_no<=36 then '糖果' else '贺卡' end;
 end if;
 select key into clue_code from jsonb_each(c->'initial') where value->>0=res order by (key=card->>1) desc,key limit 1;
 if clue_code is null then raise exception 'Resource not in this edition'; end if;
 clue_text:=case when player_no between 1 and 40 and c->'starting29'->>'basis'=(c->'pools')::text
   then c->'starting29'->'clues'->>(player_no-1) end;
 target:=card->>2;
 if target=res then target:=card->>0; end if;
 insert into intel(sid,num,owners,truth,clue) values(g,100+player_no,array[player_no],true,coalesce(clue_text,clue_code||' · '||(c->'initial'->clue_code->>1)))
 on conflict(sid,num) do update set clue=excluded.clue,truth=true,owners=excluded.owners;
 update identities set first_clue=100+player_no,resource=res,wish_target=target,wish='最终有效联盟中有持有「'||target||'」的队友' where sid=g and n=player_no;
 if old_num is not null and old_num<>100+player_no then raise exception 'Unexpected clue number'; end if;
end $function$;

create or replace function pact_admin.control(p jsonb) returns jsonb language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
 g sessions; op text:=coalesce(p->>'op','status'); requested uuid:=(p->>'sessionId')::uuid;
 aid uuid:=coalesce((p->>'actionId')::uuid,gen_random_uuid()); actor_id uuid:=current_setting('pact.verified_device',true)::uuid;
 t timestamptz; elapsed interval; cfg jsonb:=p->'timers'; result jsonb; x jsonb; event host_events;
 slot int:=(p->>'n')::int; rid uuid:=(p->>'round')::uuid; desk stations; r rounds; who int; k uuid; team_id uuid;
 why text:=left(btrim(p->>'reason'),150); diff text; before_score numeric; delta int:=(p->>'delta')::int; lane_id text:=p->>'lane';
 card_count int; new_count int; attendance int;
begin
 select * into strict g from sessions order by created_at desc,id desc limit 1 for update;
 t:=moment(g);
 select count(*) into attendance
 from identities i join cards c using(n)
 where i.sid=g.id and i.n<=coalesce(g.roster_limit,g.player_count)
   and c.enabled and (i.admitted or i.credential is not null);
 if op='status' then
   if g.paused_at is null then
     update rounds set state='expired',ended=clock_timestamp() where sid=g.id and state in ('waiting','playing') and least(deadline,stop(g))<=t;
   end if;
   result:=legacy_control(p);
   result:=jsonb_set(result,'{monitor,cost}',to_jsonb((select count(*) from debits where sid=g.id and not reversed)));
   result:=jsonb_set(result,'{monitor,rounds}',coalesce((select jsonb_agg(v||jsonb_build_object('timing',r1.timing,'left',greatest(0,ceil(extract(epoch from r1.deadline-coalesce(r1.ended,t)))),'returned',r1.returned))
     from jsonb_array_elements(nullif(result#>'{monitor,rounds}','null')) v join rounds r1 on r1.id=(v->>'id')::uuid),'[]'));
   return result||jsonb_build_object('now',t,'paused',g.paused_at,'stop',stop(g),'timers',g.timers,'version',g.revision,'attendance',attendance,'formalRoster',cardinality(g.pact29_roster),'mode',g.edition,'extended',g.extended,
    'people',coalesce((select jsonb_agg(v||jsonb_build_object('checks',(select count(*) from debits where sid=g.id and n=(v->>'n')::int and not reversed),'net',coalesce(sc.verification,0)) order by (v->>'n')::int)
     from jsonb_array_elements(nullif(result->'people','null')) v left join scores27(g.id) sc on sc.player=(v->>'n')::int),'[]'),
    'desks',(select jsonb_agg(v||jsonb_build_object('n',case when s.valid_until>t then (select n from identities where sid=g.id and credential=s.player_key) end,'round',s.attempt,'kind',a.kind,'state',a.state)) from jsonb_array_elements(nullif(result->'desks','null')) v
      join stations s on s.sid=g.id and s.lane=v->>'lane' left join rounds a on a.id=s.attempt),
    'results',(select jsonb_agg(to_jsonb(sc) order by rank_no,player) from scores27(g.id) sc),
    'intel',(select jsonb_agg(jsonb_build_object('id','I-'||lpad(i.num::text,3,'0'),'text',clue,'truth',truth,'owners',owners,
      'held',exists(select from rounds where sid=g.id and team is not null and (item=i.num or i.num=any(clue_batch)) and state='playing'),
      'verify',coalesce((select jsonb_agg(jsonb_build_array(leader,state)) from rounds where sid=g.id and team is null and item=i.num and not demo and not leader=any(returned)),'[]')) order by i.num)
      from intel i where sid=g.id and num<=48),
    'logs',(select jsonb_agg(v) from (select sid,host_events.op,n,lane,round,at,reason,change,ok,left(actor::text,8) actor from host_events order by at desc limit 500) v));
 end if;
 select * into event from host_events where action_id=aid;
 if found then
   if event.sid=requested and event.op=op and event.actor=actor_id and (g.id=requested or op in ('reset','cancelSession')) then return event.response; end if;
   return access_error('STALE');
 end if;
 if requested is distinct from g.id then
   if op='reset' and exists(select from sessions where id=requested and successor=g.id) then return jsonb_build_object('id',g.id); end if;
   return access_error('SESSION_CHANGED');
 end if;
 begin
   if op in ('cancelRound','score','dissolve','refund','clear','time') and coalesce(why,'')='' then raise exception 'Reason required'; end if;
   if op in ('timers','rules') and (p->>'version')::int is distinct from g.revision then raise exception 'Stale settings'; end if;
   if op in ('pause','resume','time','dissolve','cancelRound','endBriefing') and (g.started_at is null or t>=stop(g)) then raise exception 'Not running'; end if;
   if op in ('time','endBriefing') and g.paused_at is not null then raise exception 'Paused'; end if;
   if op='timers' then
     if cfg is null or jsonb_typeof(cfg)<>'object' or not cfg ?& array['split','order','relay','spotWatch','spotAnswer','cardsWatch','cardsAnswer']
       or (select count(*) from jsonb_each(cfg))<>7 or exists(select from jsonb_each(cfg) where jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]{0,2}$' or value::int>600) then raise exception 'Timers'; end if;
     diff:=g.timers::text||' → '||cfg::text;
     update sessions set timers=cfg,revision=revision+1 where id=g.id;
   elsif op='rules' then
     if g.started_at is not null or jsonb_typeof(p->'games')<>'array' or jsonb_typeof(p->'extended')<>'boolean' or coalesce((p->>'duration')::int,0) not between 10 and 180 or not p ?& array['games','starts','wins','checks','mode','extended','duration']
       or not p->'games' <@ '["order","split","relay","spot","cards"]' or not (p->'games' ?| array['split','order','relay']) or not (p->'games' ?| array['spot','cards'])
       or exists(select from jsonb_each(p) where key in ('wins','starts','checks') and (jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]?$')) or (p->>'wins')::int>(p->>'starts')::int then raise exception 'Invalid configuration'; end if;
     perform apply_edition(g.id,p->>'mode');
     update sessions set trial_rules=trial_rules||jsonb_build_object('games',p->'games','starts',p->'starts','wins',p->'wins','checks',p->'checks'),
       duration_minutes=(p->>'duration')::int,extended=(p->>'extended')::boolean,revision=revision+1 where id=g.id;
     diff:=concat_ws(' / ',g.edition,g.duration_minutes,g.trial_rules->'games',g.trial_rules->'starts',g.trial_rules->'wins',g.trial_rules->'checks',g.extended)||' → '||concat_ws(' / ',p->>'mode',p->>'duration',p->'games',p->>'starts',p->>'wins',p->>'checks',p->>'extended');
   elsif op='pause' then
     if g.paused_at is not null then raise exception 'Already paused'; end if;
     update sessions set paused_at=t where id=g.id;
     diff:='进行中 → 暂停';
   elsif op in ('resume','finish') then
     if g.paused_at is not null then
       elapsed:=clock_timestamp()-t;
       update sessions set paused_at=null, started_at=started_at+elapsed,briefing_ended_at=briefing_ended_at+elapsed where id=g.id;
       update rounds set began=began+elapsed,deadline=deadline+elapsed where sid=g.id and state in ('playing','waiting') and deadline>t;
       update requests set expires=expires+elapsed where sid=g.id and expires>t and status in ('pending','voting');
       update identities set pair_until=pair_until+elapsed where sid=g.id and pair_until>t;
       update stations set valid_until=valid_until+elapsed where sid=g.id and valid_until>t;
     elsif op='resume' then raise exception 'Not paused'; end if;
     if op='finish' then result:=legacy_control(p); end if;
     diff:=case when op='finish' then '进行中 → 已锁定' else '暂停 → 进行中' end;
   elsif op='time' then
     if delta is null or delta=0 or abs(delta)>120 or (p->>'expected')::timestamptz is distinct from stop(g) or stop(g)+delta*interval '1 minute'<=t then raise exception 'Invalid change'; end if;
     update sessions set duration_minutes=duration_minutes+delta where id=g.id;
     diff:=stop(g)::text||' → '||(stop(g)+delta*interval '1 minute')::text;
   elsif op='score' then
     select total into strict before_score from scores27(g.id) where player=slot;
     if delta is null or delta=0 or abs(delta)>999 or before_score is distinct from (p->>'expected')::numeric then raise exception 'Score changed'; end if;
     insert into adjustments values(aid,g.id,slot,delta);
     diff:=before_score::text||' → '||(before_score+delta)::text;
   elsif op='refund' then
     perform reverse_attempt(g.id,rid,slot);diff:='已用 → 已返还';
   elsif op='dissolve' then
     select team into strict team_id from identities where sid=g.id and n=slot;
     if (select jsonb_agg(n order by n) from identities where sid=g.id and team=team_id) is distinct from p->'members' then raise exception 'Roster changed'; end if;
     update rounds set state='changed',ended=t where sid=g.id and team=team_id and state in ('waiting','playing');
     delete from team_draws where sid=g.id and team=team_id;
     update requests set status='changed' where sid=g.id and team=team_id and status in ('pending','voting');
     update identities set team=gen_random_uuid() where sid=g.id and team=team_id;
     diff:=(p->'members')::text||' → 已解散';
   elsif op in ('clear','unbind','cancelRound') then
     if op<>'cancelRound' then
       select * into strict desk from stations where sid=g.id and lane=lane_id;
       if desk.attempt is distinct from rid or desk.valid_until is distinct from (p->>'pair')::timestamptz then raise exception 'Station changed';end if;
     end if;
     select * into r from rounds where sid=g.id and id=rid;
     if found and r.state in ('waiting','playing') then
       if r.deadline<=t or stop(g)<=t then raise exception 'Expired'; end if;
       update rounds set state='cancelled',ended=t where id=r.id;
       if (p->>'fault')::boolean and not r.demo and r.began is not null then
         foreach who in array r.members loop perform reverse_attempt(g.id,rid,who); end loop;
       end if;
       diff:=r.members::text||case when (p->>'fault')::boolean then ' → 故障撤销' else ' → 正常终止' end;
     elsif op='cancelRound' then raise exception 'No active round'; end if;
     if op<>'cancelRound' then
       update stations set player_key=null,valid_until=null,attempt=null,item=null where sid=g.id and lane=lane_id;
       if op='unbind' then result:=legacy_control(p);end if;
     end if;
   elsif op in ('reset','cancelSession') then
     if op='cancelSession' and g.started_at is not null then raise exception 'Already started';end if;
     result:=legacy_control(p||'{"op":"reset"}'::jsonb);
     k:=(result->>'id')::uuid;
     if k is not null then
       update sessions set paused_at=null where id=g.id;
       update sessions set timers=g.timers,extended=g.extended,duration_minutes=case when exists(select from event_content where version='2.7') then 35 else g.duration_minutes end where id=k;
       if exists(select from event_content where version='2.7') then
         perform apply_edition(k,g.edition);
         for who in select n from identities where sid=k loop perform deal(k,who);end loop;
       end if;
       diff:=left(g.id::text,6)||' → '||left(k::text,6);
     end if;
   elsif op='expandCards' then
     select count(*) into card_count from cards;
     if g.started_at is not null or g.admission or card_count not between 24 and 39
       or (p->>'expected')::int is distinct from card_count or jsonb_typeof(p->'cards') is distinct from 'array'
       then raise exception 'Card inventory changed'; end if;
     new_count:=card_count+jsonb_array_length(p->'cards');
     if new_count<=card_count or new_count>40 or g.content_version is distinct from '2.7'
       then raise exception 'Invalid card count'; end if;
     if not exists(select from event_content where version='2.7'
       and jsonb_array_length(data->'starting29'->'clues')>=new_count
       and data->'starting29'->>'basis'=(data->'pools')::text)
       then raise exception 'Starting clues unavailable'; end if;
     who:=card_count;
     for x in select value from jsonb_array_elements(p->'cards') loop
       who:=who+1;
       if coalesce(x->>'qr','') !~ '^[a-f0-9]{64}$' or coalesce(x->>'pin','') !~ '^[0-9]{6}$'
         then raise exception 'Invalid card'; end if;
       insert into cards(n,qr,pin) values(who,card_hash(x->>'qr'),card_hash(x->>'pin'));
       insert into players(session_id,player_number) values(g.id,who) on conflict do nothing;
       insert into identities(sid,n) values(g.id,who) on conflict do nothing;
       perform deal(g.id,who);
     end loop;
     update sessions set player_count=greatest(player_count,new_count),roster_limit=new_count where id=g.id;
     diff:=card_count::text||' → '||new_count::text;
   else
     if op='setRoster' and slot>40 then raise exception 'Too many';end if;
     if op='init' and jsonb_array_length(p->'cards')>24 then raise exception 'Use expansion';end if;
     if op='start' and p->>'mode'='formal' and attendance not between 20 and 40
       then return access_error('FORMAL_ATTENDANCE',409); end if;
     if op='configure' and g.content_version='2.7' then raise exception 'Use rules'; end if;
     if op='start' and g.started_at is null and exists(select from event_content where version='2.7') then perform apply_edition(g.id,g.edition);end if;
     result:=legacy_control(p);
     diff:=case op when 'note' then '私人备注已更新' when 'setRoster' then coalesce(g.roster_limit,g.player_count)::text||' → '||slot when 'toggle' then case when (p->>'enabled')::boolean then '停用 → 启用' else '启用 → 停用' end else '已执行' end;
   end if;
 exception when raise_exception or data_exception or integrity_constraint_violation or no_data_found then
   result:=access_error('INVALID_REQUEST',409);
 end;
 result:=coalesce(result,'{"ok":true}');
 insert into host_events(action_id,sid,actor,op,n,lane,round,reason,change,ok,response)
 values(aid,g.id,actor_id,op,slot,lane_id,rid,why,diff,not result ? 'error',result);
 return result;
end $$;
revoke all on function pact_admin.reverse_attempt(uuid,uuid,int),pact_admin.control(jsonb) from public,anon,authenticated;
