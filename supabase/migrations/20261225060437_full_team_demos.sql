-- Preserve the existing invitation protocol: the initiator is ready, and
-- teammates join individually. Membership changes already cancel the round.
do $migration$
declare
  play_src text := pg_get_functiondef('pact_admin.pact_play(uuid,text,jsonb)'::regprocedure);
  prep_src text := pg_get_functiondef('pact_admin.prepare(pact_admin.rounds)'::regprocedure);
  gate text := 'if (r.demo and cardinality(r.ready) >= 2) or r.ready @> group_ids then';
  pair text := 'if r.demo then marks := array[3, 8]; end if;';
begin
  perform set_config('lock_timeout','1s',true);
  if exists (
    select from pact_admin.rounds r join pact_admin.sessions s on s.id = r.sid
    where r.demo and r.team is not null and r.state in ('waiting','playing')
      and s.retired_at is null and least(r.deadline, pact_admin.stop(s)) > pact_admin.moment(s)
  ) then
    raise exception 'Wait for the current alliance demo to finish';
  end if;
  if position(gate in play_src) = 0 or position(pair in prep_src) = 0 then
    raise exception 'Unexpected game function version';
  end if;
  -- Keep the two-player tutorial. Larger relays already generate one
  -- distinct number per member immediately before this branch.
  execute replace(prep_src, pair,
    'if r.demo and cardinality(r.members) = 2 then marks := array[3, 8]; end if;');
  execute replace(play_src, gate, 'if r.ready @> group_ids then');
end $migration$;
