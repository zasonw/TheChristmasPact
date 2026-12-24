-- Disable secret wish (+2) bonus in V3.1 dynamic scoring per host decision.
-- Keep column signature identical to avoid breaking dependent functions/views.
drop function if exists pact_admin.scores30(uuid);
create or replace function pact_admin.scores30(g uuid)
returns table(
  player int,
  combination text,
  alliance numeric,
  wish_points int,
  verification int,
  adjustment bigint,
  total numeric,
  rank_no bigint,
  pool_players int
)
language sql
stable
set search_path = pg_catalog, pact_admin
as $$
with enrolled as (
  select i.*
  from identities i
  join sessions s on s.id = i.sid
  where i.sid = g
    and case
      when s.pact29_roster is not null then i.n = any(s.pact29_roster) and (i.admitted or i.credential is not null)
      else (i.admitted or i.credential is not null or not exists(select from cards))
    end
), teams as (
  select team, jsonb_agg(distinct pact_admin.v3_resource_name(resource)) as resources
  from enrolled
  group by team
), pools as (
  select
    coalesce(p ->> 'id', p ->> 'key') as label,
    coalesce((p ->> 'points')::numeric, 0) as points,
    p -> 'resources' as resources,
    coalesce((p ->> 'alive')::boolean, false) as alive,
    coalesce((p ->> 'consolation')::boolean, false) as consolation
  from session_snapshots snap
  cross join lateral jsonb_array_elements(snap.pools) p
  where snap.sid = g
    and snap.status = 'frozen'
), parts as (
  select
    i.n,
    p.label,
    case when p.label is not null then count(*) over (partition by p.label)::int else 0 end as pool_players,
    coalesce(
      case when p.points > 0 then p.points / count(*) over (partition by p.label) else 0 end,
      0
    ) as a,
    0 as w,
    (
      select coalesce(sum(case when h.state = 'won' then 1 else -1 end), 0)::int
      from debits d
      join rounds h on h.id = d.attempt
      where d.sid = g and d.n = i.n and not d.reversed
    ) as v,
    (
      select coalesce(sum(delta), 0)
      from adjustments
      where sid = g and n = i.n
    ) as x
  from enrolled i
  join teams t using(team)
  left join pools p on t.resources @> p.resources and t.resources <@ p.resources
)
select
  n,
  label,
  round(a, 2),
  w,
  v,
  x,
  round(a + v + x, 2),
  rank() over (order by a + v + x desc),
  pool_players
from parts
$$;

revoke all on function pact_admin.scores30(uuid) from public, anon, authenticated;
