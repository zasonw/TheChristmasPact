-- A nickname identifies a person to moderators only. No credentials or
-- progress are stored on the reusable record.
create table pact_admin.profiles (
  id uuid primary key default gen_random_uuid(),
  role_name text not null check(length(role_name) between 1 and 48),
  resource text not null,
  nickname text not null check (length(nickname) between 1 and 48)
);
create unique index distinct_nickname on pact_admin.profiles(lower(nickname));
alter table pact_admin.profiles enable row level security;
alter table pact_admin.identities
  add column profile uuid references pact_admin.profiles,
  add column first_clue int,
  add unique(sid,profile),
  add foreign key(sid,first_clue) references pact_admin.intel;

-- Ordinary roster resizing stays disabled. Only the atomic append operation
-- below has already created a matching new identity before changing the count.
create or replace function pact_admin.fixed_count() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.player_count<>old.player_count and exists(select from pact_admin.identities where sid=old.id)
    and new.player_count<>(select count(*) from pact_admin.identities where sid=old.id)
 then raise exception 'Fixed playtest roster'; end if;
 return new;
end $$;

create function public.pact_directory(game uuid, action text default 'list',
  slot int default null, person uuid default null, nickname text default null, role_label text default '玩家', chosen_resource text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
  s sessions; new_n int; first_num int; who uuid:=person; assigned text;
begin
  if not exists(select from moderators where user_id=auth.uid()) then raise insufficient_privilege; end if;
  if action in ('assign','append') then
    perform pg_advisory_xact_lock(72766372180);
    select * into strict s from sessions where id=game for update;
    if clock_timestamp()>=s.started_at+interval '28 minutes'
       or not exists(select from identities where sid=game)
    then raise exception 'Need an open trial'; end if;
    if who is null then
      if chosen_resource is not null and chosen_resource not in ('铃铛','松枝','蜡烛') then raise exception 'Invalid resource'; end if;
      assigned:=coalesce(chosen_resource,
        case when action='assign' then (select resource from identities where sid=game and n=slot) end,
        (array['铃铛','松枝','蜡烛'])[1+(s.player_count+1)%3]);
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
      select max(i.num)+1 into first_num from intel i where sid=game;
      insert into intel(sid,num,clue,truth,owners)
        select game,j,format('测试档案 %s 号的封蜡是红色。',j),random()<0.5,
          case when j=first_num then array[new_n] else '{}'::int[] end
        from generate_series(first_num,first_num+2) j;
      insert into identities(sid,n,profile,first_clue,resource,wish)
        values(game,new_n,who,first_num,assigned,
          (array['收集两种资源','与持有松枝的玩家结盟','找到一条错误情报'])[1+new_n%3]);
      update sessions set player_count=new_n where id=game;
    end if;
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
revoke all on function public.pact_directory(uuid,text,int,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.pact_directory(uuid,text,int,uuid,text,text,text) to authenticated;

-- The original roster uses clue number = player number. A late arrival
-- needs a fresh clue number because the old pool can already be in use.
alter function public.pact_play(uuid,text,jsonb) set schema pact_admin;
revoke all on function pact_admin.pact_play(uuid,text,jsonb) from public,anon,authenticated;
create function public.pact_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 result:=pact_admin.pact_play(key_id,op,data);
 if op='status' and result ? 'n' then
   result:=result||jsonb_build_object('role',(select p.role_name from pact_admin.identities x
     join pact_admin.profiles p on p.id=x.profile where x.credential=key_id),'initial',(select coalesce(first_clue,n)
     from pact_admin.identities where credential=key_id));
 end if;
 return result;
end $$;
revoke all on function public.pact_play(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pact_play(uuid,text,jsonb) to anon,authenticated;
