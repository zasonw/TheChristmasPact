-- A station token is valid for one session and grants only the paired challenge.
create table pact_admin.stations (
  token uuid primary key default gen_random_uuid(),
  sid uuid unique not null references pact_admin.sessions on delete cascade,
  player_key uuid, item int, attempt uuid references pact_admin.rounds,
  valid_until timestamptz
);
alter table pact_admin.stations enable row level security;
alter table pact_admin.identities add column pair_code text,
  add column pair_item int, add column pair_until timestamptz,
  add unique(sid,pair_code);

-- An unused pairing code must never follow a replacement credential.
create function pact_admin.reset_pairing() returns trigger
language plpgsql set search_path='' as $$
begin
  new.pair_code:=null;
  new.pair_item:=null;
  new.pair_until:=null;
  return new;
end $$;
create trigger credential_pairing before update of credential on pact_admin.identities
  for each row when (old.credential is distinct from new.credential)
  execute function pact_admin.reset_pairing();

create function public.pact_start_station(game uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,pact_admin,pg_temp as $$
declare station_token uuid;
begin
  if not exists(select from moderators where user_id=auth.uid()) then
    raise exception 'Moderator access required';
  end if;
  perform from sessions where id=game and
    (started_at is null or clock_timestamp()<started_at+interval '28 minutes') for update;
  if not found then raise exception 'Session closed'; end if;
  if not exists(select from stations where sid=game) and exists(
    select from rounds where sid=game and team is null and state='playing' and deadline>clock_timestamp()
  ) then raise exception 'Wait for active phone challenges'; end if;
  insert into stations(sid) values(game)
    on conflict(sid) do update set token=gen_random_uuid()
    returning token into station_token;
  return station_token;
end $$;

-- Keep the original game transaction, including the debit and deadline checks.
alter function public.pact_play(uuid,text,jsonb) rename to directory_play;
alter function public.directory_play(uuid,text,jsonb) set schema pact_admin;
revoke execute on function pact_admin.directory_play(uuid,text,jsonb) from public,anon,authenticated;

create function public.pact_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin,pg_temp as $$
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
  select * into station from stations where sid=game.id;
  if station.sid is null then return pact_admin.directory_play(key_id,op,data); end if;
  if op='pair' then
    target:=(data->>'item')::int;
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
    update identities set pair_code=upper(left(gen_random_uuid()::text,8)), pair_item=target,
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
    result:=result||jsonb_build_object('station',true,
      'pair',case when player.pair_code is not null and player.pair_until>clock_timestamp()
        then jsonb_build_object('code',player.pair_code,'item',player.pair_item,'until',player.pair_until) end,
      'paired',case when station.player_key=key_id and station.valid_until>clock_timestamp()
        and station.attempt is null then station.item end);
    if result#>>'{round,state}'='playing' and result#>>'{round,kind}' in ('spot','cards') then
      result:=jsonb_set(result,'{round}',((result->'round') - 'board' - 'watch' - 'switchAt')||'{"station":true}'::jsonb);
    end if;
  end if;
  return result;
end $$;

create function public.pact_station(station_key uuid, op text default 'status', data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
  game sessions;
  desk stations;
  player identities;
  snapshot jsonb;
  current_round jsonb;
  response jsonb;
  now_at timestamptz;
begin
  select * into game from sessions where id=(select sid from stations where token=station_key) for update;
  select * into desk from stations where sid=game.id and token=station_key;
  if not found then return '{"error":"验证台已关闭，请主持人重新开启"}'; end if;
  now_at:=clock_timestamp();
  if desk.valid_until<=now_at or not exists(select from identities where credential=desk.player_key) then
    desk.player_key:=null;
  end if;
  if op='pair' and desk.player_key is null then
    if game.started_at is null or now_at<game.started_at+interval '5 minutes'
      or now_at>=game.started_at+interval '28 minutes' then return '{"error":"当前不在游戏时段"}'; end if;
    update identities set pair_code=null where sid=game.id and pair_code=upper(data->>'code')
      and pair_until>now_at and credential is not null returning * into player;
    if not found then return '{"error":"配对码无效或已过期"}'; end if;
    update stations set player_key=player.credential,item=player.pair_item,attempt=null,
      valid_until=least(now_at+interval '5 minutes',game.started_at+interval '28 minutes')
      where token=station_key returning * into desk;
  end if;
  if desk.player_key is null then return '{"idle":true}'; end if;
  select * into player from identities where credential=desk.player_key;
  if op not in ('pair','status') and data->>'pair' is distinct from desk.valid_until::text then
    return '{"error":"配对已更换，请刷新"}';
  end if;
  if op='start' and desk.attempt is null then
    if data->>'kind' not in ('spot','cards') or data->>'kind' is null then
      return '{"error":"请选择个人验证游戏"}';
    end if;
    response:=pact_admin.directory_play(desk.player_key,'open',
      jsonb_build_object('kind',data->>'kind','nonce',gen_random_uuid(),'item',desk.item));
    if response ? 'error' then return response; end if;
    select id into desk.attempt from rounds where sid=game.id and team is null
      and leader=player.n and state='playing';
    update stations set attempt=desk.attempt,
      valid_until=(select deadline+interval '30 seconds' from rounds where id=desk.attempt)
      where token=station_key returning * into desk;
  elsif op='answer' and desk.attempt is not null then
    perform pact_admin.directory_play(desk.player_key,'answer',
      jsonb_build_object('id',desk.attempt,'answer',data->'answer'));
  end if;
  snapshot:=pact_admin.directory_play(desk.player_key,'status','{}');
  if desk.attempt is not null then
    current_round:=snapshot->'round';
    if current_round->>'id' is distinct from desk.attempt::text then
      select jsonb_build_object('id',id,'state',state,'kind',kind) into current_round
        from rounds where id=desk.attempt;
    end if;
  end if;
  if op='clear' and coalesce(current_round->>'state','')<>'playing' then
    update stations set player_key=null,item=null,attempt=null,valid_until=null where token=station_key;
    return '{"idle":true}';
  end if;
  return jsonb_build_object('n',player.n,'item',desk.item,'rules',game.trial_rules,
    'pair',desk.valid_until::text,'now',snapshot->'now','round',current_round);
end $$;
revoke all on function public.pact_start_station(uuid), public.pact_station(uuid,text,jsonb),
  public.pact_play(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pact_start_station(uuid) to authenticated;
grant execute on function public.pact_station(uuid,text,jsonb), public.pact_play(uuid,text,jsonb) to anon,authenticated;
