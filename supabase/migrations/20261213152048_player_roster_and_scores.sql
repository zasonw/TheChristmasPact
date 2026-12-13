alter table pact_admin.sessions add column player_count integer not null default 0
  check (player_count between 0 and 200);

create table pact_admin.players (
  session_id uuid not null references pact_admin.sessions(id) on delete cascade,
  player_number integer not null check (player_number between 1 and 200),
  score_token uuid not null default gen_random_uuid() unique,
  points numeric(9, 2) not null default 0,
  primary key (session_id, player_number)
);

alter table pact_admin.players enable row level security;

create function public.pact_moderator_roster(
  target_session uuid,
  operation text default 'status',
  new_count integer default null,
  target_player integer default null,
  new_points numeric default null,
  expected_points numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_session pact_admin.sessions%rowtype;
begin
  if not exists (select 1 from pact_admin.moderators where user_id = auth.uid()) then
    raise exception 'Moderator access required' using errcode = '42501';
  end if;

  if operation is null or operation not in ('status', 'resize', 'score') then
    raise exception 'Invalid operation' using errcode = '22023';
  end if;

  if operation <> 'status' then
    -- Serialize with the existing create/start RPC and other roster writes.
    perform pg_catalog.pg_advisory_xact_lock(72766372180);
  end if;

  select * into current_session from pact_admin.sessions
    order by created_at desc, id desc limit 1;
  if current_session.id is null or current_session.id is distinct from target_session then
    raise exception 'Session changed' using errcode = '22023';
  end if;

  if operation <> 'status' and
     clock_timestamp() >= current_session.started_at + interval '28 minutes' then
    raise exception 'Session locked' using errcode = '22023';
  end if;

  if operation = 'resize' then
    if new_count is null or new_count not between 1 and 200 then
      raise exception 'Invalid player count' using errcode = '22023';
    end if;

    insert into pact_admin.players (session_id, player_number)
      select target_session, slot from pg_catalog.generate_series(1, new_count) as slots(slot)
      on conflict (session_id, player_number) do nothing;

    update pact_admin.sessions set player_count = new_count
      where id = target_session returning * into current_session;
  elsif operation = 'score' then
    if target_player is null or target_player not between 1 and current_session.player_count
       or new_points is null or abs(new_points) > 9999999.99 or round(new_points, 2) <> new_points then
      raise exception 'Invalid player number or score' using errcode = '22023';
    end if;

    update pact_admin.players set points = new_points
      where session_id = target_session and player_number = target_player
        and (points = expected_points or points = new_points);

    if not found then
      raise exception 'Score changed' using errcode = 'PT409';
    end if;
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'number', player_number, 'points', points, 'token', score_token
    ) order by player_number), '[]'::jsonb)
    from pact_admin.players
    where session_id = target_session and player_number <= current_session.player_count
  );
end;
$$;

-- The unguessable per-player token authorizes only this read-only projection.
create function public.pact_player_score(entry_token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('title', s.title, 'number', p.player_number, 'points', p.points)
  from pact_admin.players p
  join pact_admin.sessions s on s.id = p.session_id
  where p.score_token = entry_token and p.player_number <= s.player_count;
$$;

revoke all on function public.pact_moderator_roster(uuid, text, integer, integer, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.pact_moderator_roster(uuid, text, integer, integer, numeric, numeric)
  to authenticated;

revoke all on function public.pact_player_score(uuid) from public, anon, authenticated;
grant execute on function public.pact_player_score(uuid) to anon, authenticated;
