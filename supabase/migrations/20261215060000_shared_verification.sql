-- One official attempt per session, player and issued clue, independent of outcome.
create unique index verification_once_per_player on pact_admin.rounds(sid,leader,item)
  where team is null and not demo and item is not null;

create function pact_admin.issued_secret(g uuid, clue_number integer)
returns boolean language sql stable set search_path='' as $$
  select exists (
    select 1 from pact_admin.rounds r
    join pact_admin.intel i on i.sid=r.sid and i.num=r.item
    where r.sid=g and r.item=clue_number and r.team is not null
      and not r.demo and r.state='won' and cardinality(i.owners)>0
  )
$$;
revoke all on function pact_admin.issued_secret(uuid,integer) from public,anon,authenticated;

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
  if op in ('lookup','pair') then
    if not pact_admin.consume_access_limit('player-'||op,game.id::text||':'||player.n,6) then
      return '{"error":"请求过多，请稍后再试"}';
    end if;
    if coalesce(data->>'item','') !~ '^[1-9][0-9]{0,2}$' then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    target:=(data->>'item')::int;
    if (station.managed or op='lookup') and not pact_admin.issued_secret(game.id,target) then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    if game.started_at is null or clock_timestamp()<game.started_at+interval '5 minutes'
       or clock_timestamp()>=game.started_at+interval '28 minutes'
       or not exists(select from intel where sid=game.id and num=target and cardinality(owners)>0)
    then return '{"error":"这个编号目前无法验证"}'; end if;
    if op='lookup' then return '{"ok":true}'; end if;
    if station.closed_at is not null then return '{"error":"验证台已关闭，请联系主持人"}'; end if;
    if exists(select from rounds where sid=game.id and leader=player.n and team is null
          and item=target and not demo) then return '{"error":"本条已尝试"}'; end if;
    if station.managed and (select count(*) from debits where sid=game.id and n=player.n)
        >=least(3,(game.trial_rules->>'checks')::int) then return '{"error":"验证次数已用完"}'; end if;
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
      if not pact_admin.issued_secret(game.id,desk.item)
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
