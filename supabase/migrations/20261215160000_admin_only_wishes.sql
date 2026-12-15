-- Remove wishes at the source of player status, including legacy play paths.
-- Keep the admin identity view and final_scores calculation unchanged.
do $migration$
declare
  core text := pg_get_functiondef('pact_admin.pact_play(uuid,text,jsonb)'::regprocedure);
  api text := pg_get_functiondef('public.pact_play(uuid,text,jsonb)'::regprocedure);
begin
  if strpos(core,$$'wish',p.wish,$$)=0 or strpos(api,$$to_jsonb(scores)-'rank_no'$$)=0 then
    raise exception 'Unexpected player status definition';
  end if;
  execute replace(core,$$'wish',p.wish,$$,'');
  execute replace(api,$$to_jsonb(scores)-'rank_no'$$,$$to_jsonb(scores)-'rank_no'-'wish_points'$$);
end $migration$;
