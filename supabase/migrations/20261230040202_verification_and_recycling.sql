-- Count only completed, non-refunded individual checks. pact_play locks
-- the session before enforcing this guard, including both station lanes.
create function pact_admin.verification_wins(game uuid, person_no int)
returns int language sql stable set search_path = '' as $$
  select count(*)::int from pact_admin.debits d join pact_admin.rounds r on r.id=d.attempt
  where d.sid=game and d.n=person_no and not d.reversed and r.state='won'
    and r.team is null and not r.demo
$$;
revoke all on function pact_admin.verification_wins(uuid,int) from public,anon,authenticated;

do $patch$
declare
  f regprocedure;
  src text;
  old_part text;
  new_part text;
begin
  perform set_config('lock_timeout','1s',true);
  for f,old_part,new_part in select name::regprocedure,old_text,new_text from (values
    ('pact_admin.pact_play(uuid,text,jsonb)',
     $a$if data ->> 'nonce' is null or (select count(*) from debits$a$,
     $b$if pact_admin.verification_wins(s.id,p.n) >= 3 then
          return '{"error":"已成功验证 3 条情报"}';
        end if;
        if data ->> 'nonce' is null or (select count(*) from debits$b$),
    ('pact_admin.pact_play_v27(uuid,text,jsonb)',
     $a$if station.managed and (select count(*) from debits$a$,
     $b$if pact_admin.verification_wins(game.id,player.n) >= 3 then
      return '{"error":"已成功验证 3 条情报"}';
    end if;
    if station.managed and (select count(*) from debits$b$),
    ('pact_admin.station_worker_action(text,jsonb,pact_admin.sessions)',
     $a$'remaining', (game.trial_rules$a$,
     $b$'successes', pact_admin.verification_wins(game.id,(response ->> 'n')::int),
      'remaining', (game.trial_rules$b$),
    ('pact_admin.pact_play(uuid,text,jsonb)',
     'issued_cnt smallint; true_cnt smallint;',
     'issued_cnt smallint; true_cnt smallint; recycle boolean;'),
    ('pact_admin.pact_play(uuid,text,jsonb)',
     'select array_agg(num) into batch from (',
     $b$-- One category preference per reward batch. Fall back to the other
            -- category when short. Always prefer zero member overlap.
            recycle := random() < case
              when t < s.started_at + make_interval(mins=>s.briefing_minutes)
                + (stop_at-s.started_at-make_interval(mins=>s.briefing_minutes))/3 then 0.2
              when t < stop_at - (stop_at-s.started_at-make_interval(mins=>s.briefing_minutes))/3 then 0.4
              else 0.6 end;
            select array_agg(num) into batch from ($b$),
    ('pact_admin.pact_play(uuid,text,jsonb)',
     $a$order by (cardinality(i.owners) = 0) desc,
                         (select count(*) from unnest(group_ids) member_no where member_no = any(i.owners)),$a$,
     $b$order by (select count(*) from unnest(group_ids) member_no where member_no = any(i.owners)),
                         ((cardinality(i.owners)>0) = recycle) desc,$b$),
    ('pact_admin.control(jsonb)',
     $a$'started', g.started_at is not null,
      'roster_n', enabled_count,$a$,
     $b$'started', g.started_at is not null,
      'previousPools', (select pools from session_snapshots where sid=g.id),
      'roster_n', enabled_count,$b$),
    ('pact_admin.control(jsonb)',
     'set timers = g.timers,',
     $b$set trial_rules = trial_rules || '{"checks":5}'::jsonb,
            timers = g.timers,$b$)
  ) patches(name,old_text,new_text)
  loop
    src := pg_get_functiondef(f);
    if strpos(src,old_part)=0 then raise exception 'Unexpected function version %: %',f,old_part; end if;
    execute replace(src,old_part,new_part);
  end loop;
end
$patch$;
