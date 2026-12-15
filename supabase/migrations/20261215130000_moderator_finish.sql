-- Preserve existing deadlines, including historical scores. Only new starts get 35 minutes.
alter table pact_admin.sessions
  add column duration_minutes integer not null default 28,
  add column ended_early_at timestamptz;
alter table pact_admin.sessions alter column duration_minutes set default 35;
update pact_admin.sessions set duration_minutes=35 where started_at is null;

-- Keep the existing security checks, signatures and grants in every deployed layer.
-- This includes renamed legacy functions used by phone and station wrappers.
do $install$
declare
  fn record;
  src text;
  changed text;
  installed boolean := false;
begin
  for fn in
    select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='pact_admin' or (n.nspname='public' and p.proname like 'pact_%'))
      and p.prokind='f' and p.prosrc like '%28 minutes%'
  loop
    src := pg_get_functiondef(fn.oid);
    changed := regexp_replace(src,
      $re$((?:[a-z_]+\.)?)started_at\s*\+\s*interval '28 minutes'$re$,
      $expr$coalesce(\1ended_early_at, \1started_at + \1duration_minutes * interval '1 minute')$expr$, 'gi');
    if changed=src or changed like '%28 minutes%' then
      raise exception 'Unexpected clock in %', fn.proname;
    end if;
    if fn.proname='pact_moderator_session' then
      changed := replace(changed, '(''status'', ''create'', ''start'')',
        '(''status'', ''create'', ''start'', ''finish'')');
      changed := replace(changed, '  elsif action = ''start'' then', $finish$
  elsif action = 'finish' then
    if current_session.id is null or current_session.id is distinct from session_id then
      raise exception 'Session changed' using errcode='22023';
    end if;
    select * into strict current_session from pact_admin.sessions where id=session_id for update;
    if current_session.started_at is null then
      raise exception 'Game has not started' using errcode='22023';
    end if;
    server_now := clock_timestamp();
    if current_session.ended_early_at is null and
       server_now < current_session.started_at + current_session.duration_minutes * interval '1 minute' then
      update pact_admin.sessions set ended_early_at=server_now
        where id=session_id returning * into current_session;
      update pact_admin.rounds set state='expired', ended=least(server_now,deadline)
        where sid=session_id and state in ('waiting','playing');
      update pact_admin.requests set status='expired'
        where sid=session_id and status in ('pending','voting');
      update pact_admin.identities set pair_code=null,pair_item=null,pair_until=null
        where sid=session_id and pair_code is not null;
      update pact_admin.stations set player_key=null,item=null,attempt=null,valid_until=null
        where sid=session_id;
    end if;
  elsif action = 'start' then$finish$);
      changed := replace(changed, 'when server_now < active_at', 'when server_now >= lock_at then ''LOCKED'' when server_now < active_at');
      if changed not like '%action = ''finish''%' or changed not like '%''start'', ''finish''%' or
         changed not like '%server_now >= lock_at%' then raise exception 'Unexpected moderator RPC'; end if;
      installed := true;
    end if;
    execute changed;
  end loop;
  if not installed then raise exception 'Missing moderator clock'; end if;
end $install$;
