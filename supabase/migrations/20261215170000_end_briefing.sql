-- Starting play early changes only the opening time, never the end time.
alter table pact_admin.sessions add column briefing_ended_at timestamptz;

do $install$
declare
  fn record;
  patched integer := 0;
  src text;
begin
  for fn in
    select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where ((n.nspname='public' and p.proname in ('pact_moderator_session','pact_play','pact_station'))
        or (n.nspname='pact_admin' and p.proname in ('pact_play','station_worker_action')))
      and p.prosrc ~ $re$[a-z_]+\.started_at\s*\+\s*interval '5 minutes'$re$
  loop
    -- Only match start-relative gates. Leave station pairing expiry unchanged.
    execute regexp_replace(pg_get_functiondef(fn.oid),
      $re$([a-z_]+)\.started_at\s*\+\s*interval '5 minutes'$re$,
      $expr$coalesce(\1.briefing_ended_at, \1.started_at + interval '5 minutes')$expr$, 'g');
    patched := patched+1;
  end loop;
  if patched<>5 then raise exception 'Unexpected briefing gates: %',patched; end if;

  src:=pg_get_functiondef('pact_admin.control(jsonb)'::regprocedure);
  src:=replace(src,$$'start',g.started_at,$$,$$'start',g.started_at,'briefingEndedAt',g.briefing_ended_at,$$);
  -- control already locks the latest session and checks the requested session ID.
  src:=replace(src,$$ elsif op='finish' then$$,$$
 elsif op='endBriefing' then
   if g.started_at is null or g.ended_early_at is not null or g.retired_at is not null then
     return access_error('NOT_ACTIVE');
   end if;
   update sessions set briefing_ended_at=clock_timestamp()
     where id=g.id and briefing_ended_at is null and clock_timestamp()<started_at+interval '5 minutes';
 elsif op='finish' then$$);
  if strpos(src,'briefingEndedAt')=0 or strpos(src,'endBriefing')=0 then
    raise exception 'Unexpected admin control definition';
  end if;
  execute src;
end $install$;
