create schema pact_admin;

revoke all on schema pact_admin from public, anon, authenticated;

create table pact_admin.moderators (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table pact_admin.sessions (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 80),
  created_at timestamptz not null default clock_timestamp(),
  started_at timestamptz
);

alter table pact_admin.moderators enable row level security;
alter table pact_admin.sessions enable row level security;

create function public.pact_moderator_session(
  action text default 'status',
  session_title text default null,
  session_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_session pact_admin.sessions%rowtype;
  server_now timestamptz;
  active_at timestamptz;
  lock_at timestamptz;
  phase text;
begin
  if not exists (
    select 1 from pact_admin.moderators where user_id = auth.uid()
  ) then
    raise exception 'Moderator access required' using errcode = '42501';
  end if;

  if action is null or action not in ('status', 'create', 'start') then
    raise exception 'Invalid moderator action' using errcode = '22023';
  end if;

  if action <> 'status' then
    perform pg_catalog.pg_advisory_xact_lock(72766372180);
  end if;

  select * into current_session
    from pact_admin.sessions
    order by created_at desc, id desc
    limit 1;

  server_now := clock_timestamp();

  if action = 'create' then
    if current_session.id is not null and (
      current_session.started_at is null
      or server_now < current_session.started_at + interval '28 minutes'
    ) then
      raise exception 'A session is already open' using errcode = '22023';
    end if;

    insert into pact_admin.sessions(title) values (btrim(session_title))
      returning * into current_session;
  elsif action = 'start' then
    if current_session.id is null or current_session.id is distinct from session_id then
      raise exception 'Session changed. Refresh and try again.' using errcode = '22023';
    end if;

    if current_session.started_at is null then
      update pact_admin.sessions
        set started_at = server_now
        where id = session_id
        returning * into current_session;
    end if;
  end if;

  active_at := current_session.started_at + interval '5 minutes';
  lock_at := current_session.started_at + interval '28 minutes';
  phase := case
    when current_session.id is null then 'EMPTY'
    when current_session.started_at is null then 'LOBBY'
    when server_now < active_at then 'BRIEFING'
    when server_now < lock_at then 'ACTIVE'
    else 'LOCKED'
  end;

  return jsonb_build_object(
    'id', current_session.id,
    'title', current_session.title,
    'server_now', server_now,
    'started_at', current_session.started_at,
    'active_at', active_at,
    'lock_at', lock_at,
    'phase', phase
  );
end;
$$;

revoke all on function public.pact_moderator_session(text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.pact_moderator_session(text, text, uuid)
  to authenticated;
