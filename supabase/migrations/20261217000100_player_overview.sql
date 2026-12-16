alter function public.pact_play(uuid,text,jsonb) rename to pact_play_v27;
alter function public.pact_play_v27(uuid,text,jsonb) set schema pact_admin;
revoke all on function pact_admin.pact_play_v27(uuid,text,jsonb) from public,anon,authenticated;

create function public.pact_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb := pact_admin.pact_play_v27(key_id,op,data);
  overview jsonb;
begin
  if op <> 'status' or result ? 'error' then return result; end if;
  select jsonb_build_object(
    'players', coalesce(sum(size),0),
    'allied', coalesce(sum(size) filter (where size >= 2),0),
    'alliances', count(*) filter (where size >= 2),
    'free', coalesce(sum(size) filter (where size = 1),0)
  ) into overview
  from (
    select count(*) size
    from pact_admin.identities i
    join pact_admin.sessions s on s.id=i.sid
    where i.sid = (select sid from pact_admin.identities where credential=key_id)
      and i.n <= coalesce(s.roster_limit,s.player_count)
      and (i.admitted or i.credential is not null)
    group by i.team
  ) teams;
  return result || jsonb_build_object('overview',overview);
end $$;

revoke all on function public.pact_play(uuid,text,jsonb) from public;
grant execute on function public.pact_play(uuid,text,jsonb) to anon,authenticated;
