-- V3.1 Hybrid forward migration: additive, idempotent, zero regression for legacy 2.7 sessions.

-- 1. Metadata row for content_version = '3.0' (satisfies sessions.content_version FK).
insert into pact_admin.event_content(version, data)
values ('3.0', '{"schema":"v3-dynamic"}'::jsonb)
on conflict (version) do nothing;

-- 2. Version & roster helper functions.
create or replace function pact_admin.is_modern_version(v text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(v in ('2.7', '3.0'), false)
$$;

create or replace function pact_admin.v3_resource_name(res text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when res = '星星' then '雪花' else res end
$$;

create or replace function pact_admin.compute_roster_hash(g uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        coalesce((
          select pg_catalog.string_agg(
            i.n::text || ':' || coalesce(pact_admin.v3_resource_name(i.resource), '') || ':' || coalesce(pact_admin.v3_resource_name(coalesce(i.wish_target, i.wish)), ''),
            E'\n'
            order by i.n
          )
          from pact_admin.sessions s
          join pact_admin.identities i on i.sid = s.id
          left join pact_admin.cards c on c.n = i.n
          where s.id = g
            and i.n <= coalesce(s.roster_limit, s.player_count)
            and coalesce(c.enabled, true)
        ), ''),
        'UTF8'
      )
    ),
    'hex'
  )
$$;

-- 3. Additive schema changes (all private tables with RLS enabled and revoked from public/anon/authenticated).
alter table pact_admin.sessions
  add column if not exists briefing_minutes integer not null default 5
    check (briefing_minutes between 0 and 30),
  add column if not exists station_unlock_minutes integer not null default 5
    check (station_unlock_minutes between 0 and 30),
  add column if not exists station_unlocked_early_at timestamptz,
  add column if not exists station_locked_manual boolean not null default false;

create or replace function pact_admin.station_lock_state(g pact_admin.sessions, now_at timestamptz)
returns table(locked boolean, unlock_at timestamptz)
language sql
stable
set search_path = ''
as $$
  with calc as (
    select
      coalesce(g.briefing_ended_at, g.started_at + make_interval(mins => g.briefing_minutes))
        + make_interval(mins => g.station_unlock_minutes) as unlock_base,
      (g.content_version = '3.0' and g.started_at is not null and now_at < pact_admin.stop(g)) as active_v3
  )
  select
    coalesce(active_v3 and (g.station_locked_manual or (g.station_unlocked_early_at is null and now_at < unlock_base)), false),
    case
      when active_v3 and not g.station_locked_manual and g.station_unlocked_early_at is null and now_at < unlock_base
        then unlock_base
      else null
    end
  from calc
$$;

create table if not exists pact_admin.starting_clues (
  sid uuid not null references pact_admin.sessions(id) on delete cascade,
  player_no integer not null,
  clue_code text not null,
  category text not null check (category in ('pool_hint', 'table_info')),
  clue text not null,
  predicate jsonb,
  primary key (sid, player_no),
  foreign key (sid, player_no) references pact_admin.identities(sid, n) on delete cascade
);
alter table pact_admin.starting_clues enable row level security;
revoke all on pact_admin.starting_clues from public, anon, authenticated;

create table if not exists pact_admin.session_snapshots (
  sid uuid primary key references pact_admin.sessions(id) on delete cascade,
  rules_version text not null default '3.0',
  status text not null default 'draft' check (status in ('draft', 'frozen')),
  roster_n integer not null check (roster_n between 10 and 40),
  roster_hash text not null,
  generator_seed text not null,
  config_params jsonb not null,
  active_combos jsonb not null,
  pools jsonb not null,
  decoy_worlds jsonb not null,
  tier1_clues jsonb not null,
  tier2_clues jsonb not null,
  leakage_audit jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  frozen_at timestamptz,
  check (status <> 'frozen' or frozen_at is not null)
);
alter table pact_admin.session_snapshots enable row level security;
revoke all on pact_admin.session_snapshots from public, anon, authenticated;

create table if not exists pact_admin.alliance_guarantees (
  sid uuid not null references pact_admin.sessions(id) on delete cascade,
  members int[] not null,
  fulfilled boolean not null default false,
  total_issued smallint not null default 0,
  true_issued smallint not null default 0,
  primary key (sid, members)
);
alter table pact_admin.alliance_guarantees enable row level security;
revoke all on pact_admin.alliance_guarantees from public, anon, authenticated;

create table if not exists pact_admin.team_member_draws (
  sid uuid not null references pact_admin.sessions(id) on delete cascade,
  members int[] not null,
  game text not null,
  primary key (sid, members)
);
alter table pact_admin.team_member_draws enable row level security;
revoke all on pact_admin.team_member_draws from public, anon, authenticated;

-- Migrate any active legacy team_draws rows into member-keyed team_member_draws.
insert into pact_admin.team_member_draws (sid, members, game)
select d.sid, m.members, d.kind
from pact_admin.team_draws d
join (
  select sid, team, array_agg(n order by n) as members
  from pact_admin.identities
  group by sid, team
) m on m.sid = d.sid and m.team = d.team
where cardinality(m.members) >= 2
on conflict (sid, members) do nothing;

alter table pact_admin.intel
  add column if not exists tier text not null default 'secret'
    check (tier in ('starting', 'secret')),
  add column if not exists fact_key text,
  add column if not exists predicate jsonb,
  add column if not exists decoy_mask integer;

update pact_admin.intel i
set tier = 'starting'
from pact_admin.identities x
where i.sid = x.sid and i.num = x.first_clue and i.tier <> 'starting';

create unique index if not exists intel_v3_unique_fact
  on pact_admin.intel(sid, fact_key)
  where fact_key is not null;

-- 4. Core triggers & helper functions upgraded for V3.1 hybrid.
create or replace function pact_admin.snapshot_time()
returns trigger
language plpgsql
set search_path = pg_catalog, pact_admin
as $$
declare
  cfg jsonb;
  sorted_members int[];
begin
  if new.began is not null and new.timing is null then
    select timers into cfg
    from sessions
    where id = new.sid and pact_admin.is_modern_version(content_version);
    if not found then return new; end if;
    new.timing := jsonb_build_object(
      'watch', coalesce((cfg ->> (new.kind || 'Watch'))::int, 0),
      'answer', coalesce(cfg -> new.kind, cfg -> (new.kind || 'Answer'))
    );
    if not new.demo and new.team is not null then
      select array_agg(x order by x) into sorted_members from unnest(new.members) x;
      if sorted_members is not null then
        delete from team_member_draws where sid = new.sid and members = sorted_members;
      end if;
      delete from team_draws where sid = new.sid and team = new.team;
    end if;
  end if;
  return new;
end $$;

create or replace function pact_admin.freeze_pact29_roster()
returns trigger
language plpgsql
set search_path = ''
as $$
declare roster int[];
begin
  if old.started_at is null and new.started_at is not null
    and pact_admin.is_modern_version(new.content_version)
    and new.pact29_roster is null then
    select array_agg(i.n order by i.n) into roster
    from pact_admin.identities i
    left join pact_admin.cards c using(n)
    where i.sid = new.id and i.n <= coalesce(new.roster_limit, new.player_count)
      and coalesce(c.enabled, true) and (i.admitted or i.credential is not null);
    if cardinality(roster) > 40 then raise exception '本场最多支持 40 位玩家'; end if;
    if cardinality(roster) >= 10 then new.pact29_roster := roster; end if;
  end if;
  return new;
end $$;

create or replace function pact_admin.pact29_remaining(game uuid, members_now int[])
returns int
language sql
stable
set search_path = ''
as $$
  with history as (
    select members
    from pact_admin.rounds
    where sid = game and team is not null
      and not demo and state = 'won' and item is not null
      and (not (members && returned) or not exists(select from pact_admin.sessions s where s.id = game and s.content_version = '3.0'))
  ), used as (
    select count(*)::int n from history where members = members_now
  )
  select case
    when cardinality(members_now) < 2 then 0
    when n > 0 then greatest(0, 3 - n)
    when exists (
      select from unnest(members_now) a cross join unnest(members_now) b
      where a < b and not exists(select from history where a = any(members) and b = any(members))
    ) then 3
    else 0
  end from used
$$;

create or replace function pact_admin.issued_secret(g uuid, clue_number integer)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select from pact_admin.rounds r
    join pact_admin.intel i on i.sid = r.sid and i.num = clue_number
    where r.sid = g
      and i.tier = 'secret'
      and (r.item = i.num or i.num = any(r.clue_batch))
      and r.team is not null
      and not r.demo and r.state = 'won' and cardinality(i.owners) > 0
  )
$$;

create or replace function pact_admin.deal(g uuid, player_no integer)
returns void
language plpgsql
set search_path = pg_catalog, pact_admin, pg_temp
as $$
declare
  ver text;
  c jsonb;
  card jsonb;
  res text;
  target text;
  clue_code text;
  clue_text text;
  old_num integer;
begin
  select s.content_version into ver from sessions s where s.id = g;
  if ver = '3.0' then
    select data into c from event_content where version = '2.7';
  else
    select data into c from event_content where version = ver;
  end if;
  if c is null then return; end if;
  card := c -> 'players' -> (case when c -> 'players' ? player_no::text then player_no else (player_no - 1) % 20 + 1 end)::text;
  select case when profile is null then card ->> 0 else resource end, first_clue
    into res, old_num
  from identities where sid = g and n = player_no;
  if player_no between 25 and 40 and c ? 'starting29' then
    res := case
      when player_no <= 29 then '礼物'
      when player_no <= 33 then '星星'
      when player_no <= 36 then '糖果'
      else '贺卡'
    end;
  end if;
  target := card ->> 2;
  if target = res then target := card ->> 0; end if;
  if ver = '3.0' then
    res := pact_admin.v3_resource_name(res);
    target := pact_admin.v3_resource_name(target);
    if target = res then target := pact_admin.v3_resource_name(card ->> 0); end if;
    update identities
      set first_clue = null, resource = res, wish_target = target,
          wish = '最终有效联盟中有持有「' || target || '」的队友'
    where sid = g and n = player_no;
    return;
  end if;
  select key into clue_code
  from jsonb_each(c -> 'initial')
  where value ->> 0 = res
  order by (key = card ->> 1) desc, key
  limit 1;
  if clue_code is null then raise exception 'Resource not in this edition'; end if;
  clue_text := case
    when player_no between 1 and 40 and c -> 'starting29' ->> 'basis' = (c -> 'pools')::text
      then c -> 'starting29' -> 'clues' ->> (player_no - 1)
  end;
  insert into intel(sid, num, owners, truth, clue, tier)
  values(g, 100 + player_no, array[player_no], true, coalesce(clue_text, clue_code || ' · ' || (c -> 'initial' -> clue_code ->> 1)), 'starting')
  on conflict(sid, num) do update set clue = excluded.clue, truth = true, owners = excluded.owners, tier = 'starting';
  update identities
    set first_clue = 100 + player_no, resource = res, wish_target = target,
        wish = '最终有效联盟中有持有「' || target || '」的队友'
  where sid = g and n = player_no;
  if old_num is not null and old_num <> 100 + player_no then raise exception 'Unexpected clue number'; end if;
end $$;

-- 5. V3.0 dynamic scoring (supports C15 consolation pool + alive-only wish bonus + pool_players) & score router.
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
    case
      when p.label is not null and p.alive and t.resources ? pact_admin.v3_resource_name(i.wish_target)
           and pact_admin.v3_resource_name(i.resource) <> pact_admin.v3_resource_name(i.wish_target)
        then 2
      else 0
    end as w,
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
  round(a + w + v + x, 2),
  rank() over (order by a + w + v + x desc),
  pool_players
from parts
$$;

create or replace function pact_admin.session_scores(g uuid)
returns table(
  player int,
  combination text,
  alliance numeric,
  wish_points int,
  verification int,
  adjustment bigint,
  total numeric,
  rank_no bigint
)
language sql
stable
set search_path = pg_catalog, pact_admin
as $$
  select player, combination, alliance, wish_points, verification, adjustment, total, rank_no
  from scores30(g)
  where exists(select from sessions where id = g and content_version = '3.0')
  union all
  select player, combination, alliance, wish_points, verification, adjustment, total, rank_no
  from scores27(g)
  where exists(select from sessions where id = g and content_version is distinct from '3.0')
$$;

create or replace function pact_admin.final_scores(g uuid)
returns table(
  player int,
  combination text,
  alliance numeric,
  wish_points int,
  verification int,
  total numeric,
  rank_no bigint
)
language sql
stable
set search_path = pg_catalog, pact_admin
as $$
  select * from original_scores(g)
  where exists(select from sessions where id = g and not pact_admin.is_modern_version(content_version) and paused_at is null)
    and not exists(select from adjustments where sid = g)
  union all
  select player, combination, alliance, wish_points, verification, total, rank_no
  from session_scores(g)
  where exists(
    select from sessions s
    where s.id = g
      and paused_at is null
      and stop(s) <= statement_timestamp()
      and (pact_admin.is_modern_version(s.content_version) or exists(select from adjustments where sid = g))
  )
$$;

-- 6. Atomic V3 session freeze function.
create or replace function pact_admin.freeze_v3_session(g uuid)
returns void
language plpgsql
set search_path = pg_catalog, pact_admin, pg_temp
as $$
declare
  s sessions;
  snap session_snapshots;
  roster int[];
  current_hash text;
  now_at timestamptz := clock_timestamp();
begin
  select * into strict s from sessions where id = g for update;
  if s.started_at is not null then raise exception 'Session already started'; end if;
  select * into snap from session_snapshots where sid = g for update;
  if not found then raise exception 'V3 draft not found'; end if;
  if snap.status <> 'draft' then raise exception 'V3 snapshot not in draft status'; end if;
  if not coalesce((snap.leakage_audit ->> 'passed')::boolean, false) then
    raise exception 'Leakage audit did not pass';
  end if;

  select array_agg(i.n order by i.n) into roster
  from identities i
  left join cards c using(n)
  where i.sid = g
    and i.n <= coalesce(s.roster_limit, s.player_count)
    and coalesce(c.enabled, true);

  if roster is null or cardinality(roster) not between 10 and 40 then
    raise exception 'Roster size must be between 10 and 40';
  end if;
  if cardinality(roster) <> snap.roster_n then
    raise exception 'Roster count drifted from draft';
  end if;

  current_hash := pact_admin.compute_roster_hash(g);
  if current_hash is distinct from snap.roster_hash then
    raise exception 'Roster hash mismatch; regenerate draft before starting';
  end if;

  -- Clear legacy starting clue references before replacing intel so FK (sid, first_clue) -> intel is preserved.
  update identities set first_clue = null where sid = g;
  delete from starting_clues where sid = g;
  delete from intel where sid = g;

  insert into starting_clues(sid, player_no, clue_code, category, clue, predicate)
  select
    g,
    (c ->> 'player_no')::int,
    c ->> 'clue_code',
    c ->> 'category',
    c ->> 'clue',
    c -> 'predicate'
  from jsonb_array_elements(snap.tier1_clues) c;

  insert into intel(sid, num, clue, truth, owners, tier, fact_key, predicate, decoy_mask)
  select
    g,
    (c ->> 'num')::int,
    c ->> 'clue',
    (c ->> 'truth')::boolean,
    '{}'::int[],
    'secret',
    c ->> 'fact_key',
    c -> 'predicate',
    (c ->> 'decoy_mask')::int
  from jsonb_array_elements(snap.tier2_clues) c;

  update identities
  set resource = pact_admin.v3_resource_name(resource),
      wish_target = pact_admin.v3_resource_name(wish_target),
      wish = case
        when wish_target in ('星星', '雪花') then '最终有效联盟中有持有「雪花」的队友'
        else wish
      end
  where sid = g and (resource = '星星' or wish_target = '星星');

  update sessions
  set content_version = '3.0',
      pact29_roster = roster,
      started_at = now_at
  where id = g;

  update session_snapshots
  set status = 'frozen',
      frozen_at = now_at
  where sid = g;
end $$;

-- 7. Game preparation & player play functions upgraded for V3.1.
create or replace function pact_admin.prepare(r pact_admin.rounds)
returns pact_admin.rounds
language plpgsql
set search_path = pg_catalog, pact_admin
as $function$
declare
  cards text[]; digits text; marks int[]; scene int[]; i int; symbols text[]; shared text;
  before_board text[]; after_board text[]; source_symbol text; replacement text; spot_pos int;
begin
  if r.kind = 'common' then
    select array_agg(mark order by random()) into symbols
    from unnest(array['🎁','🔔','🍭','⭐','🎄','🧦','☃️','🦌','🕯️','🍪','🎀','🧤','🛷','❄️','🎅','🍬','🧣','🌟','🏠','🍫','🧸']) mark;
    shared := symbols[21];
    select jsonb_object_agg(member, board) into r.puzzle
    from (
      select member, (select jsonb_agg(mark order by random())
        from unnest(array_prepend(shared, symbols[(pos::int - 1) * 4 + 1 : pos::int * 4])) mark) board
      from unnest(r.members) with ordinality as m(member, pos)
    ) boards;
    r.solution := to_jsonb(shared);
    return r;
  end if;
  if exists(select from sessions where id = r.sid and pact_admin.is_modern_version(content_version)) then
    if r.kind = 'cards' then
      select array(select rank || suit from unnest(array['A','2','3','4','5','6','7','8','9','10','J','Q','K']) rank
        cross join unnest(array['♠','♥','♦','♣']) suit order by random() limit 8) into cards;
      r.puzzle := to_jsonb(cards);
      r.solution := jsonb_build_array(1 + floor(random() * 8)::int);
      return r;
    elsif r.kind = 'spot' then
      symbols := array['🎁','🔔','🍭','⭐','🎄','🧦','☃️','🦌','🕯️','🍪','🎀','🧤','🛷','❄️','🎅','🍬','🧣','🌟','🏠','🍫','🧸','📦','🍎','🍏'];
      spot_pos := 1 + floor(random() * 9)::int;
      if random() < 0.5 then
        select a, b into source_symbol, replacement from (values ('⭐','🌟'),('🎁','📦'),('🍎','🍏')) pairs(a, b) order by random() limit 1;
        select array_agg(v order by random()) into before_board from
          (select v from unnest(symbols) v where v not in (source_symbol, replacement) order by random() limit 8) chosen;
        before_board := before_board[1 : spot_pos - 1] || array[source_symbol] || before_board[spot_pos : 8];
      else
        select array_agg(v order by random()) into before_board from
          (select v from unnest(symbols) v order by random() limit 9) chosen;
        select v into replacement from unnest(symbols) v where not (v = any(before_board)) order by random() limit 1;
      end if;
      after_board := before_board;
      after_board[spot_pos] := replacement;
      r.solution := jsonb_build_array(spot_pos);
      r.puzzle := jsonb_build_array(before_board, after_board);
      return r;
    elsif r.kind = 'relay' then
      select array(select j from generate_series(1, 99) j order by random() limit cardinality(r.members)) into marks;
      if r.demo then marks := array[3, 8]; end if;
      r.puzzle := to_jsonb(marks);
      return r;
    end if;
  end if;
  if r.kind = 'split' then
    select string_agg(case when r.demo then (j % 10)::text else floor(random() * 10)::int::text end, '' order by j)
    into digits from generate_series(1, case when cardinality(r.members) <= 3 or (cardinality(r.members) <= 5 and exists(select from sessions where id = r.sid and extended)) then 2 else 1 end * cardinality(r.members)) j;
    if r.demo and cardinality(r.members) = 2 then digits := '7249'; end if;
    r.solution := to_jsonb(digits);
  elsif r.kind = 'spot' then
    select array_agg(case when r.demo then j % 2 else floor(random() * 2)::int end order by j)
      into scene from generate_series(1, 12) j;
    select array(select j from generate_series(1, 12) j order by random() limit 3) into marks;
    if r.demo then marks := array[2, 6, 10]; end if;
    r.solution := to_jsonb(marks);
    r.puzzle := jsonb_build_array(scene);
    foreach i in array marks loop scene[i] := 1 - scene[i]; end loop;
    r.puzzle := r.puzzle || jsonb_build_array(scene);
  elsif r.kind = 'cards' then
    cards := case when r.demo then array['A♠','A♥','A♦','K♣','K♦','2♣']
      when random() < 0.5 then array['9♠','9♦','9♥','4♣','4♥','Q♠']
      else array['5♣','6♥','7♠','8♥','9♣','9♦'] end;
    if not r.demo then select array_agg(c order by random()) into cards from unnest(cards) c; end if;
    r.puzzle := to_jsonb(cards);
    select jsonb_agg(j) into r.solution from (
      select j, dense_rank() over (order by rank5(array_remove(cards, cards[j])) desc) place
      from generate_series(1, 6) j
    ) ranked where place = 1;
  else
    select jsonb_object_agg(m, layout) into r.puzzle from (
      select m, jsonb_agg(j order by random()) layout from unnest(r.members) m cross join generate_series(1, 4) j group by m
    ) layouts;
  end if;
  return r;
end $function$;

create or replace function pact_admin.pact_play(key_id uuid, op text default 'status'::text, data jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pact_admin
as $function$
declare
  s sessions; p identities; r rounds; t timestamptz; stop_at timestamptz; active boolean;
  k text := data ->> 'kind'; practice boolean := coalesce((data ->> 'demo')::boolean, false);
  group_ids int[]; busy_states text[] := array['waiting','playing']; a jsonb := data -> 'answer';
  valid boolean := false; view_data jsonb; idx int; length_code int; target int;
  req requests; new_team uuid; start_time timestamptz; duration interval; cfg jsonb;
  cap int; remaining int; batch_size int; batch int[];
  ag_true_issued smallint; ag_fulfilled boolean; swap_true int; swap_pos int;
  issued_cnt smallint; true_cnt smallint;
begin
  select * into s from sessions where id = (select sid from identities where credential = key_id) for update;
  select * into p from identities where credential = key_id and sid = s.id;
  if p.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
  cfg := s.trial_rules;
  if pact_admin.is_modern_version(s.content_version) then
    cfg := cfg || '{"common":15}'::jsonb || s.timers;
  end if;
  if s.paused_at is not null and op <> 'status' then return '{"error":"全场暂停中"}'; end if;
  if pact_admin.is_modern_version(s.content_version) then
    cfg := cfg || jsonb_build_object('watch', s.timers -> (k || 'Watch'), 'answer', s.timers -> (k || 'Answer'));
  end if;
  t := moment(s);
  stop_at := coalesce(s.ended_early_at, s.started_at + s.duration_minutes * interval '1 minute');
  active := coalesce(t >= coalesce(s.briefing_ended_at, s.started_at + make_interval(mins => s.briefing_minutes)) and t < stop_at, false);
  update rounds set state = 'expired', ended = t where sid = s.id and state = any(busy_states) and least(deadline, stop_at) <= t;
  if not active and op <> 'status' then return '{"error":"当前不在游戏时段"}'; end if;
  select array_agg(n order by n) into group_ids from identities where sid = s.id and team = p.team;
  if s.pact29_roster is not null then
    if not p.n = any(s.pact29_roster) then return '{"error":"本场名单已锁定"}'; end if;
    cap := case
      when cardinality(s.pact29_roster) = 40 then 5
      when cardinality(s.pact29_roster) >= 30 then 4
      else 3
    end;
    remaining := pact_admin.pact29_remaining(s.id, group_ids);
    batch_size := greatest(1, cardinality(group_ids) - 1);
  end if;

  update requests set status = 'expired' where sid = s.id and status in ('pending','voting') and expires <= t;

  if op = 'draw' then
    if not pact_admin.is_modern_version(s.content_version) or cardinality(group_ids) < 2
      or exists(select from rounds where sid = s.id and team = p.team and state in ('playing','waiting')) then
      return '{"error":"当前无法选择礼盒"}';
    end if;
    if (data ->> 'epoch') is distinct from (select count(*)::text from rounds where sid = s.id and members = group_ids and not demo and began is not null) then
      return '{"error":"请刷新礼盒"}';
    end if;
    with picked as (
      select v as game
      from jsonb_array_elements_text(cfg -> 'games') v
      where v in ('split','order','relay','common') and (v <> 'common' or cardinality(group_ids) <= 5)
      order by random() limit 1
    ), ins_members as (
      insert into team_member_draws(sid, members, game)
      select s.id, group_ids, game from picked
      on conflict (sid, members) do nothing
      returning game
    )
    insert into team_draws(sid, team, kind)
    select s.id, p.team, coalesce((select game from ins_members), (select game from team_member_draws where sid = s.id and members = group_ids))
    where coalesce((select game from ins_members), (select game from team_member_draws where sid = s.id and members = group_ids)) is not null
    on conflict (sid, team) do nothing;
  elsif op = 'invite' then
    target := (data ->> 'n')::int;
    if cap is not null and (cardinality(group_ids) >= cap or not coalesce(target = any(s.pact29_roster), false)) then
      return '{"error":"联盟已满或该玩家不在本场名单"}';
    end if;
    if not exists(select from identities where sid = s.id and n = target and team <> p.team and (not pact_admin.is_modern_version(s.content_version) or admitted)) then
      return '{"error":"请输入其他玩家编号"}';
    end if;
    if exists(select from requests where sid = s.id and team = p.team and candidate = target and status in ('pending','voting')) then
      return '{"error":"已发出邀请"}';
    end if;
    insert into requests(sid, team, sender, candidate, electorate, expires)
    values(s.id, p.team, p.n, target, group_ids, least(stop_at, t + interval '30 seconds'));
  elsif op in ('accept','decline','withdraw','approve','reject','leave') then
    if op = 'leave' then
      if cardinality(group_ids) = 1 then return '{"error":"尚未结盟"}'; end if;
      target := p.n;
      new_team := gen_random_uuid();
    else
      select * into req from requests where sid = s.id and id = (data ->> 'id')::uuid and status in ('pending','voting');
      if not found then return '{"error":"邀请已过期或已处理"}'; end if;
      if op = 'withdraw' and (p.n = req.sender or (p.n = req.candidate and req.status = 'voting'))
        or op = 'decline' and p.n = req.candidate and req.status = 'pending'
        or op = 'reject' and p.team = req.team and req.status = 'voting' and not p.n = any(req.votes) then
        update requests set status = case when op = 'withdraw' then 'withdrawn' else 'rejected' end where id = req.id;
        return '{"ok":true}';
      elsif op = 'accept' and p.n = req.candidate and req.status = 'pending' then
        if cardinality(group_ids) > 1 then return '{"error":"请先退出当前联盟"}'; end if;
        if cardinality(req.electorate) > 1 then
          update requests set status = 'voting', expires = least(stop_at, t + interval '30 seconds') where id = req.id;
          return '{"ok":true}';
        end if;
      elsif op = 'approve' and p.team = req.team and req.status = 'voting' and group_ids = req.electorate then
        if not p.n = any(req.votes) then req.votes := array_append(req.votes, p.n); end if;
        update requests set votes = req.votes where id = req.id;
        if not req.votes @> group_ids then return '{"ok":true}'; end if;
      else
        return '{"error":"无法处理该请求"}';
      end if;
      if not exists(select from identities where sid = s.id and n = req.candidate and team <> req.team
        and team in (select team from identities where sid = s.id group by team having count(*) = 1)) then
        return '{"error":"候选人已加入其他联盟"}';
      end if;
      if cap is not null and (select count(*) from identities where sid = s.id and team = req.team) >= cap then
        return '{"error":"联盟已达到人数上限"}';
      end if;
      update requests set status = 'joined' where id = req.id;
      target := req.candidate;
      new_team := req.team;
    end if;
    -- Invalidate every outstanding vote tied to either previous roster.
    update requests set status = 'changed' where sid = s.id and status in ('pending','voting')
      and (team = new_team or team = (select team from identities where sid = s.id and n = target)
        or (candidate = target and op <> 'leave'));
    update rounds set state = 'changed', ended = t where sid = s.id and state = any(busy_states)
      and team in (new_team, (select team from identities where sid = s.id and n = target));
    update identities set team = new_team where sid = s.id and n = target;
  elsif op = 'open' then
    if pact_admin.is_modern_version(s.content_version) and k in ('split','order','relay','common')
      and not exists(select from team_member_draws where sid = s.id and members = group_ids and game = k)
      and not exists(select from team_draws where sid = s.id and team = p.team and kind = k) then
      return '{"error":"请先打开联盟礼盒"}';
    end if;
    start_time := t + interval '3 seconds';
    if not (cfg -> 'games' ? k) then return '{"error":"本场未开放该游戏"}'; end if;
    duration := make_interval(secs => case when k in ('split','order','relay','common') then (cfg ->> k)::int
      else (cfg ->> 'watch')::int + (cfg ->> 'answer')::int end);
    if start_time + duration > stop_at then return '{"error":"剩余时间不足"}'; end if;
    if k is null or k not in ('split','order','relay','common','spot','cards') then return '{"error":"游戏无效"}'; end if;
    r.id := gen_random_uuid(); r.sid := s.id; r.leader := p.n; r.demo := practice; r.kind := k;
    if k in ('split','order','relay','common') then
      if k = 'common' and cardinality(group_ids) > 5 then return '{"error":"共同图案支持 2–5 人"}'; end if;
      if cardinality(group_ids) < 2 then return '{"error":"请先结盟"}'; end if;
      if exists(select from rounds where sid = s.id and state = any(busy_states)
        and (team = p.team or p.n = any(members) or (not practice and members && group_ids))) then
        return '{"error":"成员正在参与其他挑战"}';
      end if;
      insert into rounds(id, sid, team, members, leader, kind, demo, deadline)
      values(r.id, s.id, p.team, case when practice then array[p.n] else group_ids end, p.n, k, practice, stop_at);
      if practice then update rounds set ready = members where id = r.id; end if;
    else
      if not practice then
        target := (data ->> 'item')::int;
        if not exists(select from intel where sid = s.id and num = target and tier = 'secret' and cardinality(owners) > 0) then
          return '{"error":"这个编号目前无法验证"}';
        end if;
        if exists(select from debits where not reversed and sid = s.id and n = p.n and nonce = (data ->> 'nonce')::uuid) then
          return '{"ok":true}';
        end if;
        if data ->> 'nonce' is null or (select count(*) from debits where not reversed and sid = s.id and n = p.n) >= (cfg ->> 'checks')::int then
          return '{"error":"验证次数已用完或缺少请求编号"}';
        end if;
        if exists(select from rounds where sid = s.id and leader = p.n and team is null and not demo and item = target and not leader = any(returned) and state = 'won') then
          return '{"error":"已验证，请查看记录"}';
        end if;
      end if;
      if exists(select from rounds where sid = s.id and p.n = any(members) and state = any(busy_states)) then
        return '{"error":"请先结束当前挑战"}';
      end if;
      r := prepare(r);
      insert into rounds(id, sid, members, leader, kind, demo, state, began, deadline, item, puzzle, solution)
      values(r.id, s.id, array[p.n], p.n, k, practice, 'playing', start_time, start_time + duration, target, r.puzzle, r.solution);
      if not practice then
        insert into debits(attempt, sid, n, nonce) values(r.id, s.id, p.n, (data ->> 'nonce')::uuid);
      end if;
    end if;
  elsif op in ('ready','unready','answer','quit') then
    select * into r from rounds where sid = s.id and id = (data ->> 'id')::uuid and state = any(busy_states)
      and (p.n = any(members) or (op = 'ready' and demo and team = p.team and state = 'waiting'));
    if not found then
      if op = 'answer' and exists(select from rounds where sid = s.id and id = (data ->> 'id')::uuid
        and p.n = any(members) and answers -> p.n::text = a) then return '{"ok":true}'; end if;
      return '{"error":"本轮已结束"}';
    end if;
    if op = 'quit' then
      update rounds set state = 'cancelled', ended = t where id = r.id;
    elsif op = 'unready' and r.state = 'waiting' and not r.demo then
      update rounds set ready = array_remove(ready, p.n) where id = r.id;
    elsif op = 'ready' and r.state = 'waiting' and (r.demo or r.members = group_ids) and r.team = p.team then
      if r.demo and not p.n = any(r.members) then
        if exists(select from rounds where sid = s.id and p.n = any(members) and state = any(busy_states)) then
          return '{"error":"请先结束当前挑战"}';
        end if;
        r.members := array_append(r.members, p.n);
        update rounds set members = r.members where id = r.id;
      end if;
      if not p.n = any(r.ready) then r.ready := array_append(r.ready, p.n); end if;
      update rounds set ready = r.ready where id = r.id;
      if (r.demo and cardinality(r.ready) >= 2) or r.ready @> group_ids then
        start_time := t + interval '3 seconds';
        duration := make_interval(secs => (cfg ->> r.kind)::int);
        if start_time + duration > stop_at then
          update rounds set state = 'short', ended = t where id = r.id;
          return '{"error":"剩余时间不足"}';
        end if;
        if exists(select from rounds where sid = s.id and id <> r.id and state = any(busy_states) and members && r.members) then
          return '{"error":"成员忙碌"}';
        end if;
        if not r.demo then
          if cap is null and exists(select from rounds cross join lateral unnest(members) m where sid = s.id and team is not null
             and not demo and began is not null and not m = any(returned) and m = any(group_ids) group by m
             having count(*) >= (cfg ->> 'starts')::int or count(*) filter (where state = 'won') >= (cfg ->> 'wins')::int) then
            update rounds set state = 'limit', ended = t where id = r.id;
            return '{"error":"成员已达到挑战上限"}';
          end if;
          if cap is not null then
            if remaining = 0 then
              update rounds set state = 'limit', ended = t where id = r.id;
              return '{"error":"当前成员组合没有剩余情报机会"}';
            end if;
            -- G2_clue_in_3: draw random batch first; ONLY on 3rd win (remaining = 1),
            -- if alliance has 0 cumulative true clues and drawn batch has 0 true clues, swap 1 clue for an available true clue.
            select array_agg(num) into batch from (
              select i.num
              from intel i
              where i.sid = s.id and i.tier = 'secret' and cardinality(i.owners) = 0
                and not exists (
                  select from rounds q where q.sid = s.id and q.team is not null and q.state = 'playing'
                    and (q.item = i.num or i.num = any(q.clue_batch))
                )
              order by random() limit batch_size
            ) available;

            if cardinality(batch) = batch_size and remaining = 1 then
              select ag.true_issued, ag.fulfilled into ag_true_issued, ag_fulfilled
              from alliance_guarantees ag
              where ag.sid = s.id and ag.members = group_ids;

              if coalesce(ag_true_issued, 0) = 0 and not coalesce(ag_fulfilled, false)
                and not exists(select from intel i where i.sid = s.id and i.num = any(batch) and i.truth) then
                select i.num into swap_true
                from intel i
                where i.sid = s.id and i.tier = 'secret' and i.truth and cardinality(i.owners) = 0
                  and not (i.num = any(batch))
                  and not exists (
                    select from rounds q where q.sid = s.id and q.team is not null and q.state = 'playing'
                      and (q.item = i.num or i.num = any(q.clue_batch))
                  )
                order by random() limit 1;
                if swap_true is not null then
                  swap_pos := 1 + floor(random() * batch_size)::int;
                  batch[swap_pos] := swap_true;
                end if;
              end if;
            end if;

            if cardinality(batch) = batch_size then r.item := batch[1]; end if;
          else
            select num into r.item
            from intel i
            where i.sid = s.id and i.tier = 'secret' and cardinality(owners) = 0
              and not exists (select from rounds where sid = s.id and item = i.num and team is not null and state = 'playing')
            order by random() limit 1;
          end if;
          if r.item is null then
            update rounds set ready = '{}' where id = r.id;
            if exists(select from intel where sid = s.id and tier = 'secret' and cardinality(owners) = 0) then
              return '{"error":"情报暂时被预留，可稍后再试"}';
            end if;
            return '{"error":"本局联盟情报已发完"}';
          end if;
        end if;
        r := prepare(r);
        update rounds set state = 'playing', began = start_time, deadline = start_time + duration,
          item = r.item, clue_batch = batch, puzzle = r.puzzle, solution = r.solution
        where id = r.id;
      end if;
    elsif op = 'answer' and r.state = 'playing' then
      if t < r.began then return '{"error":"等待同步倒数"}'; end if;
      if r.answers -> p.n::text = a then return '{"ok":true}'; end if;
      if a is null or r.answers ? p.n::text then return '{"error":"请勿重复提交"}'; end if;
      if r.kind = 'split' then
        if not pact_admin.is_modern_version(s.content_version) and p.n <> r.leader then return '{"error":"由发起人提交"}'; end if;
        valid := a = r.solution;
      elsif r.kind = 'relay' then
        if (r.puzzle ->> (array_position(r.members, p.n) - 1))::int is distinct from (
          select min(v::int) from jsonb_array_elements_text(r.puzzle) with ordinality y(v, j)
          where not r.answers ? (r.members[j])::text
        ) then return '{"error":"先等队友"}'; end if;
        a := 'true'; valid := true;
      elsif r.kind = 'common' then
        if jsonb_typeof(a) is distinct from 'string' or not (r.puzzle -> p.n::text) @> jsonb_build_array(a) then
          return '{"error":"请选择你看到的图案"}';
        end if;
      elsif r.kind = 'order' then
        if jsonb_typeof(a) <> 'array' or jsonb_array_length(a) <> 4 or not a @> '[1,2,3,4]' then
          return '{"error":"请选择四个图案"}';
        end if;
      else
        if t < r.began + make_interval(secs => coalesce((r.timing ->> 'watch')::int, (cfg ->> 'watch')::int)) then
          return '{"error":"尚在看题"}';
        end if;
        if r.kind = 'spot' then
          valid := case when pact_admin.is_modern_version(s.content_version) then a = r.solution
            else jsonb_typeof(a) = 'array' and jsonb_array_length(a) = 3 and a @> r.solution end;
        elsif pact_admin.is_modern_version(s.content_version) then
          valid := a = r.solution;
        else
          valid := jsonb_array_length(a) = 5 and a <@ '[1,2,3,4,5,6]' and
            (select count(distinct v) from jsonb_array_elements(a) v) = 5 and
            exists(select from generate_series(1, 6) j where not a @> jsonb_build_array(j) and r.solution @> jsonb_build_array(j));
        end if;
      end if;
      r.answers := r.answers || jsonb_build_object(p.n, a);
      update rounds set answers = r.answers where id = r.id;
      if r.kind in ('relay','order','common') or (r.kind = 'split' and pact_admin.is_modern_version(s.content_version)) then
        if (select count(*) from jsonb_each(r.answers)) < cardinality(r.members) then return '{"ok":true}'; end if;
        valid := (select count(distinct value) = 1 from jsonb_each(r.answers)) and (r.kind not in ('split','common') or a = r.solution);
      end if;
      update rounds set state = case when valid then 'won' else 'lost' end, ended = t where id = r.id;
      if valid and not r.demo and r.team is not null then
        update intel set owners = r.members where sid = s.id and (num = r.item or num = any(r.clue_batch));
        select count(*)::smallint, count(*) filter (where i.truth)::smallint
          into issued_cnt, true_cnt
        from intel i
        where i.sid = s.id and (i.num = r.item or i.num = any(r.clue_batch));
        insert into alliance_guarantees(sid, members, fulfilled, total_issued, true_issued)
        values(s.id, r.members, true_cnt > 0, issued_cnt, true_cnt)
        on conflict (sid, members) do update set
          total_issued = alliance_guarantees.total_issued + excluded.total_issued,
          true_issued = alliance_guarantees.true_issued + excluded.true_issued,
          fulfilled = alliance_guarantees.fulfilled or (alliance_guarantees.true_issued + excluded.true_issued > 0);
      end if;
    else
      return '{"error":"阶段已变化"}';
    end if;
  elsif op = 'status' then
    if p.seen is null or p.seen < clock_timestamp() - interval '5 seconds' then
      update identities set seen = clock_timestamp() where sid = s.id and n = p.n;
    end if;
    select * into r from rounds where sid = s.id and p.n = any(members)
      order by (state = any(busy_states)) desc, ended desc limit 1;
    if r.id is not null then
      view_data := jsonb_build_object(
        'id', r.id, 'kind', r.kind, 'demo', r.demo, 'state', r.state, 'ready', r.ready,
        'leader', r.leader, 'until', least(r.deadline, stop_at), 'submitted', r.answers ? p.n::text,
        'players', r.members, 'sent', array(select jsonb_object_keys(r.answers)),
        'item', case when r.team is null or r.state = 'won' then r.item end,
        'items', case when r.state = 'won' then r.clue_batch end
      );
      if r.state = 'playing' and t < r.began then
        view_data := view_data || jsonb_build_object('countdown', r.began);
      elsif r.state = 'playing' then
        if r.kind = 'split' then
          length_code := length(r.solution #>> '{}');
          idx := array_position(r.members, p.n) - 1;
          view_data := view_data || jsonb_build_object(
            'length', length_code,
            'cells', (select jsonb_agg(jsonb_build_array(j, substr(r.solution #>> '{}', j, 1)) order by j)
              from generate_series(1 + idx, length_code, cardinality(r.members)) j)
          );
        elsif r.kind = 'relay' then
          view_data := view_data || jsonb_build_object('number', r.puzzle -> (array_position(r.members, p.n) - 1));
        elsif r.kind in ('order','common') then
          view_data := view_data || jsonb_build_object('board', r.puzzle -> p.n::text);
        else
          idx := (t >= r.began + make_interval(secs => coalesce((r.timing ->> 'watch')::int, (cfg ->> 'watch')::int)))::int;
          view_data := view_data || jsonb_build_object(
            'watch', idx = 0,
            'switchAt', r.began + make_interval(secs => coalesce((r.timing ->> 'watch')::int, (cfg ->> 'watch')::int)),
            'target', case when r.kind = 'cards' and idx = 1 and pact_admin.is_modern_version(s.content_version) then r.puzzle -> ((r.solution ->> 0)::int - 1) end,
            'board', case when r.kind = 'spot' then r.puzzle -> idx when idx = 0 then r.puzzle end
          );
        end if;
      elsif r.demo and r.ended is not null and r.began is not null then
        view_data := view_data || jsonb_build_object(
          'solution', r.solution, 'answers', r.answers,
          'board', case when r.kind = 'spot' then r.puzzle -> 1 when r.kind = 'order' then null when r.kind = 'common' then r.puzzle -> p.n::text else r.puzzle end
        );
      end if;
    end if;
    return jsonb_build_object(
      'n', p.n,
      'session', s.id,
      'modern', pact_admin.is_modern_version(s.content_version),
      'paused', s.paused_at,
      'gift', coalesce(
        (select game from team_member_draws where sid = s.id and members = group_ids),
        (select kind from team_draws where sid = s.id and team = p.team)
      ),
      'epoch', (select count(*) from rounds where sid = s.id and members = group_ids and not demo and began is not null),
      'rules', cfg,
      'title', s.title,
      'now', t,
      'active', active,
      'stop', stop_at,
      'resource', case when s.content_version = '3.0' then pact_admin.v3_resource_name(p.resource) else p.resource end,
      'members', group_ids,
      'allianceLimit', cap,
      'allianceRemaining', remaining,
      'allianceReward', batch_size,
      'teamInfo', (
        select jsonb_agg(jsonb_build_array(
          n, case when s.content_version = '3.0' then pact_admin.v3_resource_name(resource) else resource end,
          exists(select from rounds where sid = s.id and n = any(members) and state = 'playing'),
          (select count(*) from rounds where sid = s.id and n = any(members) and not n = any(returned) and team is not null and not demo and began is not null),
          (select count(*) from rounds where sid = s.id and n = any(members) and not n = any(returned) and team is not null and not demo and state = 'won')
        ) order by n)
        from identities where sid = s.id and team = p.team
      ),
      'requests', (
        select jsonb_agg(jsonb_build_object(
          'id', id, 'sender', sender, 'to', candidate, 'status', status,
          'until', expires, 'count', cardinality(votes), 'size', cardinality(electorate), 'voted', p.n = any(votes)
        ) order by expires desc)
        from requests where sid = s.id and (p.n in (candidate, sender) or (p.team = team and p.n = any(electorate)))
          and expires > t - interval '40 seconds'
      ),
      'round', view_data,
      'practice', (
        select jsonb_build_object('id', id, 'kind', kind, 'leader', leader)
        from rounds where sid = s.id and team = p.team and demo and state = 'waiting' and not p.n = any(members)
      ),
      'intel', coalesce((
        select jsonb_agg(jsonb_build_array(num, clue) order by num)
        from intel
        where sid = s.id and p.n = any(owners)
          and (s.content_version is distinct from '3.0' or tier = 'secret')
      ), '[]'::jsonb),
      'debits', (
        select jsonb_agg(jsonb_build_array(i.num, case when h.state = 'won' then i.clue end, h.kind, h.state, case when h.state = 'won' then i.truth end) order by h.began)
        from debits d join rounds h on h.id = d.attempt join intel i on i.sid = h.sid and i.num = h.item
        where d.sid = s.id and d.n = p.n and not d.reversed
      ),
      'history', (
        select jsonb_agg(jsonb_build_array(kind, state) order by began)
        from rounds where sid = s.id and team is not null and began is not null and not demo and p.n = any(members) and not p.n = any(returned)
      )
    );
  else
    return '{"error":"操作无效"}';
  end if;
  return '{"ok":true}';
end $function$;

create or replace function pact_admin.directory_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  ver text;
  sid_val uuid;
  player_no_val int;
  first_clue_val int;
begin
  result := pact_admin.pact_play(key_id, op, data);
  if op = 'status' and result ? 'n' then
    select x.sid, x.n, x.first_clue, s.content_version
      into sid_val, player_no_val, first_clue_val, ver
    from pact_admin.identities x
    join pact_admin.sessions s on s.id = x.sid
    where x.credential = key_id;

    result := result || jsonb_build_object(
      'role', (
        select p.role_name
        from pact_admin.identities x
        join pact_admin.profiles p on p.id = x.profile
        where x.credential = key_id
      ),
      'initial', case when ver = '3.0' then null else coalesce(first_clue_val, player_no_val) end,
      'startingClue', case when ver = '3.0' then (
        select sc.clue
        from pact_admin.starting_clues sc
        where sc.sid = sid_val and sc.player_no = player_no_val
      ) else null end
    );
  end if;
  return result;
end $$;

create or replace function pact_admin.pact_play_v27(key_id uuid, op text default 'status'::text, data jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pact_admin, pg_temp
as $function$
declare
  game sessions;
  player identities;
  result jsonb;
  target int;
  station stations;
  now_at timestamptz;
  lock_locked boolean;
  lock_unlock_at timestamptz;
begin
  select * into game from sessions where id = (select sid from identities where credential = key_id) for update;
  select * into player from identities where sid = game.id and credential = key_id;
  if player.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
  now_at := moment(game);
  select sl.locked, sl.unlock_at into lock_locked, lock_unlock_at from pact_admin.station_lock_state(game, now_at) sl;
  select * into station from stations where sid = game.id
    order by (player_key is not distinct from key_id and valid_until > now_at) desc nulls last, closed_at nulls first limit 1;
  if game.paused_at is not null and op <> 'status' then return '{"error":"全场暂停中"}'; end if;
  if station.sid is null then
    result := pact_admin.directory_play(key_id, op, data);
    if op = 'status' then
      result := result || jsonb_build_object(
        'stationLocked', lock_locked,
        'stationUnlockAt', lock_unlock_at,
        'stationUnlockMinutes', game.station_unlock_minutes
      );
      if game.content_version is not null
        and coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute') <= now_at then
        result := result || jsonb_build_object('final', (
          select case
            when game.content_version = '3.0' then
              (to_jsonb(scores) - 'rank_no') || jsonb_build_object(
                'wish', player.wish,
                'pool_players', coalesce((
                  select s3.pool_players
                  from scores30(game.id) s3
                  where s3.player = player.n
                ), 0),
                'consolation', exists(
                  select from session_snapshots snap, jsonb_array_elements(snap.pools) pl
                  where snap.sid = game.id and snap.status = 'frozen'
                    and coalesce(pl ->> 'id', pl ->> 'key') = scores.combination
                    and coalesce((pl ->> 'consolation')::boolean, false)
                )
              )
            else
              to_jsonb(scores) - 'rank_no' - 'wish_points'
          end
          from final_scores(game.id) scores where scores.player = player.n
        ));
      end if;
    end if;
    return result;
  end if;
  if op in ('lookup','pair') then
    if op = 'pair' and lock_locked then
      return '{"error":"验证台暂未开放，请先交流结盟赢取情报"}';
    end if;
    if not pact_admin.consume_access_limit('player-' || op, game.id::text || ':' || player.n, 6) then
      return '{"error":"请求过多，请稍后再试"}';
    end if;
    if coalesce(data ->> 'item', '') !~ '^[1-9][0-9]{0,2}$' then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    target := (data ->> 'item')::int;
    if (station.managed or op = 'lookup') and not pact_admin.issued_secret(game.id, target) then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    if game.started_at is null
       or now_at < coalesce(game.briefing_ended_at, game.started_at + make_interval(mins => game.briefing_minutes))
       or now_at >= coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute')
       or not exists(select from intel where sid = game.id and num = target and tier = 'secret' and cardinality(owners) > 0)
    then return '{"error":"这个编号目前无法验证"}'; end if;
    if op = 'lookup' then return '{"ok":true}'; end if;
    if station.closed_at is not null then return '{"error":"验证台已关闭，请联系主持人"}'; end if;
    if exists(select from rounds where sid = game.id and leader = player.n and team is null
          and item = target and not demo and not leader = any(returned)) then return '{"error":"本条已尝试"}'; end if;
    if station.managed and (select count(*) from debits where not reversed and sid = game.id and n = player.n)
        >= (game.trial_rules ->> 'checks')::int then return '{"error":"验证次数已用完"}'; end if;
    if station.player_key = key_id and station.valid_until > now_at then
      return '{"error":"已配对，请在验证台继续"}';
    end if;
    update identities set
      pair_code = lpad((('x' || left(gen_random_uuid()::text, 8))::bit(32)::bigint % 100000000)::text, 8, '0'),
      pair_item = target,
      pair_until = least(now_at + interval '2 minutes', coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'))
    where credential = key_id;
    return '{"ok":true}';
  elsif op = 'unpair' then
    update identities set pair_code = null where credential = key_id;
    update stations set player_key = null, item = null, attempt = null, valid_until = null
      where sid = game.id and player_key = key_id and attempt is null;
    return '{"ok":true}';
  elsif op = 'open' and data ->> 'kind' in ('spot','cards') then
    return '{"error":"请前往主持人的验证台"}';
  elsif op in ('answer','quit') and exists(select from rounds where sid = game.id
      and id = (data ->> 'id')::uuid and team is null and state = 'playing') then
    return '{"error":"请在验证台完成本轮"}';
  end if;
  result := pact_admin.directory_play(key_id, op, data);
  if op = 'status' then
    if pact_admin.is_modern_version(game.content_version) then
      result := result || jsonb_build_object(
        'giftCount', (select count(*) from jsonb_array_elements_text(game.trial_rules -> 'games') v where v in ('split','relay','order','common')),
        'rules', jsonb_build_object(
          'starts', game.trial_rules -> 'starts',
          'wins', game.trial_rules -> 'wins',
          'checks', game.trial_rules -> 'checks',
          'games', case when result ->> 'gift' is null then '[]'::jsonb else jsonb_build_array(result -> 'gift') end
        ) || case when result ->> 'gift' is null then '{}'::jsonb else jsonb_build_object(result ->> 'gift', coalesce(game.timers -> (result ->> 'gift'), '15'::jsonb)) end
      );
    end if;
    if game.content_version is not null
      and coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute') <= now_at then
      result := result || jsonb_build_object('final', (
        select case
          when game.content_version = '3.0' then
            (to_jsonb(scores) - 'rank_no') || jsonb_build_object(
              'wish', player.wish,
              'pool_players', coalesce((
                select s3.pool_players
                from scores30(game.id) s3
                where s3.player = player.n
              ), 0),
              'consolation', exists(
                select from session_snapshots snap, jsonb_array_elements(snap.pools) pl
                where snap.sid = game.id and snap.status = 'frozen'
                  and coalesce(pl ->> 'id', pl ->> 'key') = scores.combination
                  and coalesce((pl ->> 'consolation')::boolean, false)
              )
            )
          else
            to_jsonb(scores) - 'rank_no' - 'wish_points'
        end
        from final_scores(game.id) scores where scores.player = player.n
      ));
    end if;
    result := result || jsonb_build_object(
      'station', true,
      'managed', station.managed,
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', game.station_unlock_minutes,
      'pair', case when player.pair_code is not null and player.pair_until > now_at
        then jsonb_build_object('code', player.pair_code, 'item', player.pair_item, 'until', player.pair_until) end,
      'paired', case when station.player_key = key_id and station.valid_until > now_at
        and station.attempt is null then station.item end
    );
    if result #>> '{round,state}' = 'playing' and result #>> '{round,kind}' in ('spot','cards') then
      result := jsonb_set(result, '{round}', ((result -> 'round') - 'board' - 'target' - 'watch' - 'switchAt') || '{"station":true}'::jsonb);
    end if;
  end if;
  return result;
end $function$;

-- 8. Station functions upgraded for briefing_minutes, station_lock_state & is_modern_version.
create or replace function public.pact_station(station_key uuid, op text default 'status'::text, data jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pact_admin, pg_temp
as $function$
declare
  game sessions;
  desk stations;
  player identities;
  snapshot jsonb;
  current_round jsonb;
  response jsonb;
  now_at timestamptz;
  lock_locked boolean;
  lock_unlock_at timestamptz;
begin
  select * into game from sessions where id = (select sid from stations where token = station_key) for update;
  select * into desk from stations where sid = game.id and token = station_key;
  if not found then return '{"error":"验证台已关闭，请主持人重新开启"}'; end if;
  now_at := moment(game);
  select sl.locked, sl.unlock_at into lock_locked, lock_unlock_at from pact_admin.station_lock_state(game, now_at) sl;
  if game.paused_at is not null and op <> 'status' then return '{"error":"全场暂停中"}'; end if;
  if desk.valid_until <= now_at or not exists(select from identities where credential = desk.player_key) then
    desk.player_key := null;
  end if;
  if op = 'pair' and desk.player_key is null then
    if game.started_at is null
      or now_at < coalesce(game.briefing_ended_at, game.started_at + make_interval(mins => game.briefing_minutes))
      or now_at >= coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute') then
      return '{"error":"当前不在游戏时段"}';
    end if;
    if lock_locked then return '{"error":"验证台暂未开放"}'; end if;
    update identities set pair_code = null where sid = game.id and pair_code = upper(data ->> 'code')
      and pair_until > now_at and credential is not null returning * into player;
    if not found then return '{"error":"配对码无效或已过期"}'; end if;
    update stations set player_key = player.credential, item = player.pair_item, attempt = null,
      valid_until = least(now_at + interval '5 minutes', coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'))
      where token = station_key returning * into desk;
  end if;
  if desk.player_key is null then
    return jsonb_build_object(
      'idle', true,
      'now', now_at,
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', game.station_unlock_minutes
    );
  end if;
  select * into player from identities where credential = desk.player_key;
  if op not in ('pair','status') and data ->> 'pair' is distinct from desk.valid_until::text then
    return '{"error":"配对已更换，请刷新"}';
  end if;
  if op = 'start' and desk.attempt is null then
    if lock_locked then return '{"error":"验证台暂未开放"}'; end if;
    if data ->> 'kind' not in ('spot','cards') or data ->> 'kind' is null then
      return '{"error":"请选择个人验证游戏"}';
    end if;
    response := pact_admin.directory_play(desk.player_key, 'open',
      jsonb_build_object('kind', data ->> 'kind', 'nonce', gen_random_uuid(), 'item', desk.item));
    if response ? 'error' then return response; end if;
    select id into desk.attempt from rounds where sid = game.id and team is null
      and leader = player.n and state = 'playing';
    update stations set attempt = desk.attempt,
      valid_until = (select deadline + interval '30 seconds' from rounds where id = desk.attempt)
      where token = station_key returning * into desk;
  elsif op = 'answer' and desk.attempt is not null then
    response := pact_admin.directory_play(desk.player_key, 'answer',
      jsonb_build_object('id', desk.attempt, 'answer', data -> 'answer'));
  end if;
  snapshot := pact_admin.directory_play(desk.player_key, 'status', '{}');
  if desk.attempt is not null then
    current_round := snapshot -> 'round';
    if current_round ->> 'id' is distinct from desk.attempt::text then
      select jsonb_build_object('id', id, 'state', state, 'kind', kind) into current_round
      from rounds where id = desk.attempt;
    end if;
  end if;
  if op = 'clear' and coalesce(current_round ->> 'state', '') <> 'playing' then
    update stations set player_key = null, item = null, attempt = null, valid_until = null where token = station_key;
    return jsonb_build_object(
      'idle', true,
      'now', now_at,
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', game.station_unlock_minutes
    );
  end if;
  return jsonb_build_object(
    'n', player.n,
    'item', desk.item,
    'rules', game.trial_rules,
    'pair', desk.valid_until::text,
    'now', snapshot -> 'now',
    'round', current_round,
    'stationLocked', lock_locked,
    'stationUnlockAt', lock_unlock_at,
    'stationUnlockMinutes', game.station_unlock_minutes
  );
end $function$;

create or replace function pact_admin.station_worker_action(operation text, payload jsonb, game pact_admin.sessions)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  desk pact_admin.stations%rowtype;
  person int;
  chosen text;
  moment timestamptz := pact_admin.moment(game);
  lock_locked boolean;
  lock_unlock_at timestamptz;
  response jsonb;
begin
  select sl.locked, sl.unlock_at into lock_locked, lock_unlock_at from pact_admin.station_lock_state(game, moment) sl;
  if game.started_at is null or moment < coalesce(game.briefing_ended_at, game.started_at + make_interval(mins => game.briefing_minutes)) then
    if operation = 'status' then
      return jsonb_build_object(
        'idle', true,
        'waiting', true,
        'now', moment,
        'stationLocked', lock_locked,
        'stationUnlockAt', lock_unlock_at,
        'stationUnlockMinutes', game.station_unlock_minutes
      );
    end if;
    return pact_admin.access_error('NOT_ACTIVE');
  end if;
  select * into desk from pact_admin.stations where sid = game.id and lane = payload ->> 'lane' and closed_at is null;
  if not found then return pact_admin.access_error('INVALID_LINK', 403); end if;
  if game.paused_at is not null and operation <> 'status' then return '{"error":"全场暂停中"}'; end if;
  if operation in ('pair','start') and lock_locked then
    return '{"error":"验证台暂未开放"}';
  end if;
  if operation = 'start' and pact_admin.is_modern_version(game.content_version) and payload ->> 'version' is distinct from game.revision::text then
    return '{"error":"计时已更新，请重新确认","stale":true}';
  end if;
  if operation = 'pair' then
    if not pact_admin.consume_access_limit('station-pair', game.id::text, 12) then
      return pact_admin.access_error('RATE_LIMIT', 429);
    end if;
    if coalesce(payload ->> 'code', '') !~ '^[a-fA-F0-9]{8}$' then
      return '{"error":"请检查 8 位配对码"}';
    end if;
    if desk.valid_until > moment and exists (select 1 from pact_admin.identities where credential = desk.player_key) then
      return '{"error":"已有玩家配对，请先清场"}';
    end if;
  end if;
  select n into person from pact_admin.identities where credential = desk.player_key and sid = game.id;
  if operation in ('pick','start') then
    if person is null or desk.valid_until <= moment or payload ->> 'pair' is distinct from desk.valid_until::text or desk.attempt is not null then
      return '{"error":"请重新配对"}';
    end if;
    if operation = 'pick' then
      insert into pact_admin.gifts(sid, n, item, kind)
      select game.id, person, desk.item, k from jsonb_array_elements_text(game.trial_rules -> 'games') k
        where k in ('spot','cards') order by random() limit 1 on conflict do nothing;
      operation := 'status';
    else
      select kind into chosen from pact_admin.gifts where sid = game.id and n = person and item = desk.item;
      if chosen is null or chosen is distinct from payload ->> 'kind' then return '{"error":"请先选择礼盒"}'; end if;
      if not pact_admin.issued_secret(game.id, desk.item)
        or exists(select from pact_admin.rounds where sid = game.id and team is null and not demo and leader = person and item = desk.item and not leader = any(returned))
        or (select count(*) from pact_admin.debits where sid = game.id and n = person and not reversed) >= (game.trial_rules ->> 'checks')::int then
        return '{"error":"本条情报不可验证或次数已用完"}';
      end if;
    end if;
  end if;
  response := public.pact_station(desk.token, operation, payload);
  if response ? 'round' and jsonb_typeof(response -> 'round') = 'object' then
    response := jsonb_set(response, '{round}', (response -> 'round') - 'truth' - 'solution' - 'answers');
  end if;
  if response ? 'idle' then
    response := response || jsonb_build_object(
      'lane', desk.lane,
      'now', moment,
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', game.station_unlock_minutes
    );
  end if;
  if response ? 'n' then
    select kind into chosen from pact_admin.gifts where sid = game.id and n = (response ->> 'n')::int and item = (response ->> 'item')::int;
    response := response || jsonb_build_object(
      'lane', desk.lane,
      'gift', chosen,
      'stop', coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute')
    );
    response := response || jsonb_build_object(
      'version', game.revision,
      'modern', pact_admin.is_modern_version(game.content_version),
      'remaining', (game.trial_rules ->> 'checks')::int - (select count(*) from pact_admin.debits where sid = game.id and n = (response ->> 'n')::int and not reversed),
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', game.station_unlock_minutes,
      'rules', case when pact_admin.is_modern_version(game.content_version) then
        coalesce((select timing from pact_admin.rounds where id = (response #>> '{round,id}')::uuid),
          jsonb_build_object('watch', game.timers -> (chosen || 'Watch'), 'answer', game.timers -> (chosen || 'Answer')))
        else game.trial_rules end
    );
  end if;
  return response;
end $function$;

-- 9. Patch pact_trial_admin monitor to count only tier='secret' in issued/stock (idempotent).
do $patch_monitor$
declare
  src text := pg_get_functiondef('public.pact_trial_admin(uuid,text,integer,jsonb)'::regprocedure);
  updated text := src;
begin
  if strpos(updated, $$tier = 'secret'$$) = 0 and strpos(updated, $$tier='secret'$$) = 0 then
    updated := replace(updated,
      $$from intel where sid=game and cardinality(owners)>0$$,
      $$from intel where sid=game and tier='secret' and cardinality(owners)>0$$);
    updated := replace(updated,
      $$from intel where sid=game and cardinality(owners)=0$$,
      $$from intel where sid=game and tier='secret' and cardinality(owners)=0$$);
    if updated <> src then
      execute updated;
    end if;
  end if;
end $patch_monitor$;

-- 10. Moderator control() with V3.1 ops (v3RosterContext, saveV3Draft, atomic V3 start),
--     briefing_minutes, 10..40 formal attendance, checks 1..5, session_scores router, and reset duration fix.
create or replace function pact_admin.control(p jsonb)
returns jsonb
language plpgsql
set search_path = pg_catalog, pact_admin, pg_temp
as $$
declare
  g sessions; op text := coalesce(p ->> 'op', 'status'); requested uuid := (p ->> 'sessionId')::uuid;
  aid uuid := coalesce((p ->> 'actionId')::uuid, gen_random_uuid()); actor_id uuid := current_setting('pact.verified_device', true)::uuid;
  t timestamptz; elapsed interval; cfg jsonb := p -> 'timers'; result jsonb; x jsonb; event host_events;
  slot int := (p ->> 'n')::int; rid uuid := (p ->> 'round')::uuid; desk stations; r rounds; who int; k uuid; team_id uuid;
  why text := left(btrim(p ->> 'reason'), 150); diff text; before_score numeric; delta int := (p ->> 'delta')::int; lane_id text := p ->> 'lane';
  card_count int; new_count int; attendance int; enabled_count int;
  current_hash text; snap session_snapshots; snap_payload jsonb;
  t2_total int; t2_true int; t2_false int; t2_unique_fk int; t2_unique_num int;
  briefing_val int; station_unlock_val int; checks_val int; variant_val text; mode_val text; starts_val int; wins_val int;
  lock_locked boolean; lock_unlock_at timestamptz;
  dissolve_members int[];
begin
  select * into strict g from sessions order by created_at desc, id desc limit 1 for update;
  t := moment(g);
  select sl.locked, sl.unlock_at into lock_locked, lock_unlock_at from pact_admin.station_lock_state(g, t) sl;
  select
    count(*) filter (where i.admitted or i.credential is not null)::int,
    count(*)::int
    into attendance, enabled_count
  from identities i
  left join cards c using(n)
  where i.sid = g.id and i.n <= coalesce(g.roster_limit, g.player_count)
    and coalesce(c.enabled, true);
  current_hash := pact_admin.compute_roster_hash(g.id);

  if op = 'v3RosterContext' then
    return jsonb_build_object(
      'sid', g.id,
      'started', g.started_at is not null,
      'roster_n', enabled_count,
      'entered_n', attendance,
      'roster_hash', current_hash,
      'roster', coalesce((
        select jsonb_agg(jsonb_build_object(
          'n', i.n,
          'resource', pact_admin.v3_resource_name(i.resource),
          'wish', pact_admin.v3_resource_name(coalesce(i.wish_target, i.wish, '')),
          'wish_target', pact_admin.v3_resource_name(coalesce(i.wish_target, ''))
        ) order by i.n)
        from identities i
        left join cards c using(n)
        where i.sid = g.id
          and i.n <= coalesce(g.roster_limit, g.player_count)
          and coalesce(c.enabled, true)
      ), '[]'::jsonb),
      'checks', coalesce((g.trial_rules ->> 'checks')::int, 3),
      'variant', coalesce(g.trial_rules ->> 'variant', 'C15')
    );
  end if;

  if op = 'status' then
    if g.paused_at is null then
      update rounds set state = 'expired', ended = clock_timestamp()
      where sid = g.id and state in ('waiting','playing') and least(deadline, stop(g)) <= t;
    end if;
    result := legacy_control(p);
    result := jsonb_set(result, '{monitor,cost}', to_jsonb((select count(*) from debits where sid = g.id and not reversed)));
    result := jsonb_set(result, '{monitor,issued}', to_jsonb((select count(*) from intel where sid = g.id and tier = 'secret' and cardinality(owners) > 0)));
    result := jsonb_set(result, '{monitor,stock}', to_jsonb((select count(*) from intel where sid = g.id and tier = 'secret' and cardinality(owners) = 0)));
    result := jsonb_set(result, '{monitor,rounds}', coalesce((
      select jsonb_agg(v || jsonb_build_object(
        'timing', r1.timing,
        'left', greatest(0, ceil(extract(epoch from r1.deadline - coalesce(r1.ended, t)))),
        'returned', r1.returned
      ))
      from jsonb_array_elements(nullif(result #> '{monitor,rounds}', 'null')) v
      join rounds r1 on r1.id = (v ->> 'id')::uuid
    ), '[]'));

    select * into snap from session_snapshots where sid = g.id;

    return result || jsonb_build_object(
      'now', t,
      'paused', g.paused_at,
      'stop', stop(g),
      'timers', '{"common":15}'::jsonb || g.timers,
      'version', g.revision,
      'attendance', attendance,
      'enabledCount', enabled_count,
      'formalRoster', cardinality(g.pact29_roster),
      'mode', g.edition,
      'extended', g.extended,
      'briefing', g.briefing_minutes,
      'briefingMinutes', g.briefing_minutes,
      'stationLocked', lock_locked,
      'stationUnlockAt', lock_unlock_at,
      'stationUnlockMinutes', g.station_unlock_minutes,
      'stationLockedManual', g.station_locked_manual,
      'stationUnlockedEarlyAt', g.station_unlocked_early_at,
      'contentVersion', g.content_version,
      'variant', coalesce(g.trial_rules ->> 'variant', 'C15'),
      'rosterHash', current_hash,
      'v3Draft', case when snap.sid is not null then jsonb_build_object(
        'status', snap.status,
        'rules_version', snap.rules_version,
        'roster_n', snap.roster_n,
        'roster_hash', snap.roster_hash,
        'roster_drifted', snap.status = 'draft' and snap.roster_hash is distinct from current_hash,
        'generator_seed', snap.generator_seed,
        'config_params', snap.config_params,
        'active_combos', snap.active_combos,
        'pools', snap.pools,
        'leakage_audit', snap.leakage_audit,
        'tier1_count', jsonb_array_length(snap.tier1_clues),
        'tier2_count', jsonb_array_length(snap.tier2_clues),
        'created_at', snap.created_at,
        'frozen_at', snap.frozen_at
      ) else null end,
      'people', coalesce((
        select jsonb_agg(v || jsonb_build_object(
          'checks', (select count(*) from debits where sid = g.id and n = (v ->> 'n')::int and not reversed),
          'net', coalesce(sc.verification, 0),
          'startingClue', case when g.content_version = '3.0' then (
            select sc1.clue from starting_clues sc1 where sc1.sid = g.id and sc1.player_no = (v ->> 'n')::int
          ) else (
            select i1.clue from identities x1 join intel i1 on i1.sid = x1.sid and i1.num = x1.first_clue
            where x1.sid = g.id and x1.n = (v ->> 'n')::int
          ) end,
          'startingClueCategory', (
            select sc1.category from starting_clues sc1 where sc1.sid = g.id and sc1.player_no = (v ->> 'n')::int
          ),
          'secretClues', coalesce((
            select jsonb_agg(jsonb_build_array(i2.num, i2.clue) order by i2.num)
            from intel i2
            where i2.sid = g.id and i2.tier = 'secret' and (v ->> 'n')::int = any(i2.owners)
          ), '[]'::jsonb)
        ) order by (v ->> 'n')::int)
        from jsonb_array_elements(nullif(result -> 'people', 'null')) v
        left join session_scores(g.id) sc on sc.player = (v ->> 'n')::int
      ), '[]'),
      'desks', (
        select jsonb_agg(v || jsonb_build_object(
          'n', case when s.valid_until > t then (select n from identities where sid = g.id and credential = s.player_key) end,
          'round', s.attempt, 'kind', a.kind, 'state', a.state
        ))
        from jsonb_array_elements(nullif(result -> 'desks', 'null')) v
        join stations s on s.sid = g.id and s.lane = v ->> 'lane'
        left join rounds a on a.id = s.attempt
      ),
      'results', (select jsonb_agg(to_jsonb(sc) order by rank_no, player) from session_scores(g.id) sc),
      'intel', (
        select jsonb_agg(jsonb_build_object(
          'id', 'I-' || lpad(i.num::text, 3, '0'),
          'text', clue,
          'truth', truth,
          'owners', owners,
          'held', exists(select from rounds where sid = g.id and team is not null and (item = i.num or i.num = any(clue_batch)) and state = 'playing'),
          'verify', coalesce((select jsonb_agg(jsonb_build_array(leader, state)) from rounds where sid = g.id and team is null and item = i.num and not demo and not leader = any(returned)), '[]')
        ) order by i.num)
        from intel i where sid = g.id and i.tier = 'secret'
      ),
      'logs', (
        select jsonb_agg(v)
        from (select sid, host_events.op, n, lane, round, at, reason, change, ok, left(actor::text, 8) actor from host_events order by at desc limit 500) v
      )
    );
  end if;

  select * into event from host_events where action_id = aid;
  if found then
    if event.sid = requested and event.op = op and event.actor = actor_id and (g.id = requested or op in ('reset','cancelSession')) then
      return event.response;
    end if;
    return access_error('STALE');
  end if;
  if requested is distinct from g.id then
    if op = 'reset' and exists(select from sessions where id = requested and successor = g.id) then
      return jsonb_build_object('id', g.id);
    end if;
    return access_error('SESSION_CHANGED');
  end if;

  begin
    if op in ('cancelRound','score','dissolve','refund','clear','time') and coalesce(why, '') = '' then
      raise exception 'Reason required';
    end if;
    if op in ('timers','rules') and (p ->> 'version')::int is distinct from g.revision then
      raise exception 'Stale settings';
    end if;
    if op in ('pause','resume','time','dissolve','cancelRound','endBriefing','unlockStation','lockStation') and (g.started_at is null or t >= stop(g)) then
      raise exception 'Not running';
    end if;
    if op in ('time','endBriefing') and g.paused_at is not null then
      raise exception 'Paused';
    end if;

    if op = 'saveV3Draft' then
      if g.started_at is not null then raise exception 'Already started'; end if;
      snap_payload := coalesce(p -> 'snapshot', p);
      if coalesce((snap_payload ->> 'roster_n')::int, 0) not between 10 and 40 then
        raise exception 'Invalid roster_n';
      end if;
      if coalesce(snap_payload ->> 'roster_hash', '') is distinct from current_hash then
        raise exception 'Roster hash mismatch';
      end if;
      if coalesce(btrim(snap_payload ->> 'generator_seed'), '') = '' then
        raise exception 'Missing generator_seed';
      end if;
      if jsonb_typeof(snap_payload -> 'config_params') <> 'object'
        or jsonb_typeof(snap_payload -> 'leakage_audit') <> 'object'
        or jsonb_typeof(snap_payload -> 'active_combos') <> 'array'
        or jsonb_typeof(snap_payload -> 'pools') <> 'array'
        or jsonb_typeof(snap_payload -> 'decoy_worlds') <> 'array'
        or jsonb_typeof(snap_payload -> 'tier1_clues') <> 'array'
        or jsonb_typeof(snap_payload -> 'tier2_clues') <> 'array' then
        raise exception 'Invalid snapshot payload shape';
      end if;

      -- Validate Tier-2: non-empty, strictly 50/50 true/false, unique fact_key and unique positive num.
      select
        count(*)::int,
        count(*) filter (where (c ->> 'truth')::boolean is true)::int,
        count(*) filter (where (c ->> 'truth')::boolean is false)::int,
        count(distinct nullif(btrim(c ->> 'fact_key'), ''))::int,
        count(distinct (c ->> 'num')::int) filter (where (c ->> 'num')::int > 0)::int
      into t2_total, t2_true, t2_false, t2_unique_fk, t2_unique_num
      from jsonb_array_elements(snap_payload -> 'tier2_clues') c;

      if t2_total = 0 or t2_true <> t2_false or t2_unique_fk <> t2_total or t2_unique_num <> t2_total then
        raise exception 'Tier-2 must be 50/50 true/false with unique fact_key and positive num';
      end if;

      -- Validate Tier-1 items.
      if exists (
        select from jsonb_array_elements(snap_payload -> 'tier1_clues') c
        where coalesce((c ->> 'player_no')::int, 0) <= 0
          or coalesce(btrim(c ->> 'clue_code'), '') = ''
          or coalesce(c ->> 'category', '') not in ('pool_hint', 'table_info')
          or coalesce(btrim(c ->> 'clue'), '') = ''
      ) then
        raise exception 'Invalid tier1_clues entry';
      end if;

      insert into session_snapshots(
        sid, rules_version, status, roster_n, roster_hash, generator_seed,
        config_params, active_combos, pools, decoy_worlds,
        tier1_clues, tier2_clues, leakage_audit, created_at, frozen_at
      )
      values (
        g.id,
        coalesce(nullif(snap_payload ->> 'rules_version', ''), '3.0'),
        'draft',
        (snap_payload ->> 'roster_n')::int,
        snap_payload ->> 'roster_hash',
        snap_payload ->> 'generator_seed',
        snap_payload -> 'config_params',
        snap_payload -> 'active_combos',
        snap_payload -> 'pools',
        snap_payload -> 'decoy_worlds',
        snap_payload -> 'tier1_clues',
        snap_payload -> 'tier2_clues',
        snap_payload -> 'leakage_audit',
        clock_timestamp(),
        null
      )
      on conflict (sid) do update set
        rules_version = excluded.rules_version,
        status = 'draft',
        roster_n = excluded.roster_n,
        roster_hash = excluded.roster_hash,
        generator_seed = excluded.generator_seed,
        config_params = excluded.config_params,
        active_combos = excluded.active_combos,
        pools = excluded.pools,
        decoy_worlds = excluded.decoy_worlds,
        tier1_clues = excluded.tier1_clues,
        tier2_clues = excluded.tier2_clues,
        leakage_audit = excluded.leakage_audit,
        created_at = clock_timestamp(),
        frozen_at = null;

      diff := 'V3草稿已保存 (N=' || (snap_payload ->> 'roster_n') || ', T2=' || t2_total::text || ')';
      result := jsonb_build_object(
        'ok', true,
        'sid', g.id,
        'status', 'draft',
        'roster_hash', snap_payload ->> 'roster_hash',
        'tier2_count', t2_total
      );
    elsif op = 'timers' then
      if not cfg ? 'common' then cfg := jsonb_build_object('common', coalesce(g.timers -> 'common', '15'::jsonb)) || cfg; end if;
      if cfg is null or jsonb_typeof(cfg) <> 'object'
        or not cfg ?& array['split','order','relay','common','spotWatch','spotAnswer','cardsWatch','cardsAnswer']
        or (select count(*) from jsonb_each(cfg)) <> 8
        or exists(select from jsonb_each(cfg) where jsonb_typeof(value) <> 'number' or value::text !~ '^[1-9][0-9]{0,2}$' or value::int > 600) then
        raise exception 'Timers';
      end if;
      diff := g.timers::text || ' → ' || cfg::text;
      update sessions set timers = cfg, revision = revision + 1 where id = g.id;
    elsif op = 'rules' then
      briefing_val := coalesce((p ->> 'briefing')::int, (p ->> 'briefingMinutes')::int, (p ->> 'briefing_minutes')::int, g.briefing_minutes);
      station_unlock_val := coalesce((p ->> 'stationUnlockMinutes')::int, (p ->> 'station_unlock_minutes')::int, g.station_unlock_minutes);
      checks_val := coalesce((p ->> 'checks')::int, (g.trial_rules ->> 'checks')::int, 3);
      variant_val := coalesce(nullif(p ->> 'variant', ''), g.trial_rules ->> 'variant', 'C15');
      mode_val := coalesce(nullif(p ->> 'mode', ''), g.edition);
      starts_val := coalesce((p ->> 'starts')::int, (g.trial_rules ->> 'starts')::int, 4);
      wins_val := coalesce((p ->> 'wins')::int, (g.trial_rules ->> 'wins')::int, 3);

      if g.started_at is not null
        or jsonb_typeof(p -> 'games') <> 'array'
        or jsonb_typeof(p -> 'extended') <> 'boolean'
        or coalesce((p ->> 'duration')::int, 0) not between 10 and 180
        or briefing_val not between 0 and 30
        or station_unlock_val not between 0 and 30
        or checks_val not between 1 and 5
        or variant_val not in ('C15', 'A')
        or mode_val not in ('H', 'I', 'J')
        or starts_val not between 1 and 99
        or wins_val not between 1 and 99
        or wins_val > starts_val
        or not p -> 'games' <@ '["order","split","relay","common","spot","cards"]'
        or not (p -> 'games' ?| array['split','order','relay','common'])
        or not (p -> 'games' ?| array['spot','cards']) then
        raise exception 'Invalid configuration';
      end if;

      if g.content_version is distinct from '3.0' and p ? 'mode' and exists(select from event_content where version = '2.7') then
        perform apply_edition(g.id, mode_val);
      end if;

      update sessions
      set trial_rules = trial_rules || jsonb_build_object(
            'games', p -> 'games',
            'starts', starts_val,
            'wins', wins_val,
            'checks', checks_val,
            'variant', variant_val
          ),
          duration_minutes = (p ->> 'duration')::int,
          briefing_minutes = briefing_val,
          station_unlock_minutes = station_unlock_val,
          extended = (p ->> 'extended')::boolean,
          revision = revision + 1
      where id = g.id;

      diff := concat_ws(' / ', g.edition, g.duration_minutes, g.briefing_minutes, g.station_unlock_minutes, g.trial_rules -> 'games', g.trial_rules -> 'checks', coalesce(g.trial_rules ->> 'variant', 'C15'), g.extended)
        || ' → '
        || concat_ws(' / ', mode_val, p ->> 'duration', briefing_val, station_unlock_val, p -> 'games', checks_val, variant_val, p ->> 'extended');
    elsif op = 'endBriefing' then
      if g.started_at is null or g.ended_early_at is not null or g.retired_at is not null then
        return access_error('NOT_ACTIVE');
      end if;
      update sessions set briefing_ended_at = clock_timestamp()
      where id = g.id and briefing_ended_at is null
        and t < started_at + make_interval(mins => g.briefing_minutes);
      diff := '讲解阶段 → 正式开始';
    elsif op = 'unlockStation' then
      update sessions
      set station_unlocked_early_at = clock_timestamp(),
          station_locked_manual = false
      where id = g.id;
      diff := '验证台 → 立即开放';
    elsif op = 'lockStation' then
      update sessions
      set station_locked_manual = true
      where id = g.id;
      diff := '验证台 → 临时锁定';
    elsif op = 'pause' then
      if g.paused_at is not null then raise exception 'Already paused'; end if;
      update sessions set paused_at = t where id = g.id;
      diff := '进行中 → 暂停';
    elsif op in ('resume','finish') then
      if g.paused_at is not null then
        elapsed := clock_timestamp() - t;
        update sessions
        set paused_at = null,
            started_at = started_at + elapsed,
            briefing_ended_at = briefing_ended_at + elapsed,
            station_unlocked_early_at = station_unlocked_early_at + elapsed
        where id = g.id;
        update rounds set began = began + elapsed, deadline = deadline + elapsed where sid = g.id and state in ('playing','waiting') and deadline > t;
        update requests set expires = expires + elapsed where sid = g.id and expires > t and status in ('pending','voting');
        update identities set pair_until = pair_until + elapsed where sid = g.id and pair_until > t;
        update stations set valid_until = valid_until + elapsed where sid = g.id and valid_until > t;
      elsif op = 'resume' then
        raise exception 'Not paused';
      end if;
      if op = 'finish' then result := legacy_control(p); end if;
      diff := case when op = 'finish' then '进行中 → 已锁定' else '暂停 → 进行中' end;
    elsif op = 'time' then
      if delta is null or delta = 0 or abs(delta) > 120 or (p ->> 'expected')::timestamptz is distinct from stop(g) or stop(g) + delta * interval '1 minute' <= t then
        raise exception 'Invalid change';
      end if;
      update sessions set duration_minutes = duration_minutes + delta where id = g.id;
      diff := stop(g)::text || ' → ' || (stop(g) + delta * interval '1 minute')::text;
    elsif op = 'score' then
      select total into strict before_score from session_scores(g.id) where player = slot;
      if delta is null or delta = 0 or abs(delta) > 999 or before_score is distinct from (p ->> 'expected')::numeric then
        raise exception 'Score changed';
      end if;
      insert into adjustments values(aid, g.id, slot, delta);
      diff := before_score::text || ' → ' || (before_score + delta)::text;
    elsif op = 'refund' then
      perform reverse_attempt(g.id, rid, slot);
      diff := '已用 → 已返还';
    elsif op = 'dissolve' then
      select team into strict team_id from identities where sid = g.id and n = slot;
      if (select jsonb_agg(n order by n) from identities where sid = g.id and team = team_id) is distinct from p -> 'members' then
        raise exception 'Roster changed';
      end if;
      select array_agg(n order by n) into dissolve_members from identities where sid = g.id and team = team_id;
      update rounds set state = 'changed', ended = t where sid = g.id and team = team_id and state in ('waiting','playing');
      delete from team_member_draws where sid = g.id and members = dissolve_members;
      delete from team_draws where sid = g.id and team = team_id;
      update requests set status = 'changed' where sid = g.id and team = team_id and status in ('pending','voting');
      update identities set team = gen_random_uuid() where sid = g.id and team = team_id;
      diff := (p -> 'members')::text || ' → 已解散';
    elsif op in ('clear','unbind','cancelRound') then
      if op <> 'cancelRound' then
        select * into strict desk from stations where sid = g.id and lane = lane_id;
        if desk.attempt is distinct from rid or desk.valid_until is distinct from (p ->> 'pair')::timestamptz then
          raise exception 'Station changed';
        end if;
      end if;
      select * into r from rounds where sid = g.id and id = rid;
      if found and r.state in ('waiting','playing') then
        if r.deadline <= t or stop(g) <= t then raise exception 'Expired'; end if;
        update rounds set state = 'cancelled', ended = t where id = r.id;
        if (p ->> 'fault')::boolean and not r.demo and r.began is not null then
          foreach who in array r.members loop perform reverse_attempt(g.id, rid, who); end loop;
        end if;
        diff := r.members::text || case when (p ->> 'fault')::boolean then ' → 故障撤销' else ' → 正常终止' end;
      elsif op = 'cancelRound' then
        raise exception 'No active round';
      end if;
      if op <> 'cancelRound' then
        update stations set player_key = null, valid_until = null, attempt = null, item = null where sid = g.id and lane = lane_id;
        if op = 'unbind' then result := legacy_control(p); end if;
      end if;
    elsif op in ('reset','cancelSession') then
      if op = 'cancelSession' and g.started_at is not null then raise exception 'Already started'; end if;
      result := legacy_control(p || '{"op":"reset"}'::jsonb);
      k := (result ->> 'id')::uuid;
      if k is not null then
        update sessions set paused_at = null where id = g.id;
        update sessions
        set timers = g.timers,
            extended = g.extended,
            duration_minutes = g.duration_minutes,
            briefing_minutes = g.briefing_minutes,
            station_unlock_minutes = g.station_unlock_minutes
        where id = k;
        if exists(select from event_content where version = '2.7') then
          perform apply_edition(k, g.edition);
          for who in select n from identities where sid = k loop perform deal(k, who); end loop;
        end if;
        diff := left(g.id::text, 6) || ' → ' || left(k::text, 6);
      end if;
    elsif op = 'expandCards' then
      select count(*) into card_count from cards;
      if g.started_at is not null or g.admission or card_count not between 24 and 39
        or (p ->> 'expected')::int is distinct from card_count or jsonb_typeof(p -> 'cards') is distinct from 'array' then
        raise exception 'Card inventory changed';
      end if;
      new_count := card_count + jsonb_array_length(p -> 'cards');
      if new_count <= card_count or new_count > 40 or not pact_admin.is_modern_version(g.content_version) then
        raise exception 'Invalid card count';
      end if;
      if g.content_version is distinct from '3.0' and not exists(
        select from event_content where version = '2.7'
          and jsonb_array_length(data -> 'starting29' -> 'clues') >= new_count
          and data -> 'starting29' ->> 'basis' = (data -> 'pools')::text
      ) then
        raise exception 'Starting clues unavailable';
      end if;
      who := card_count;
      for x in select value from jsonb_array_elements(p -> 'cards') loop
        who := who + 1;
        if coalesce(x ->> 'qr', '') !~ '^[a-f0-9]{64}$' or coalesce(x ->> 'pin', '') !~ '^[0-9]{6}$' then
          raise exception 'Invalid card';
        end if;
        insert into cards(n, qr, pin) values(who, card_hash(x ->> 'qr'), card_hash(x ->> 'pin'));
        insert into players(session_id, player_number) values(g.id, who) on conflict do nothing;
        insert into identities(sid, n) values(g.id, who) on conflict do nothing;
        perform deal(g.id, who);
      end loop;
      update sessions set player_count = greatest(player_count, new_count), roster_limit = new_count where id = g.id;
      diff := card_count::text || ' → ' || new_count::text;
    else
      if op = 'setRoster' and slot > 40 then raise exception 'Too many'; end if;
      if op = 'init' and jsonb_array_length(p -> 'cards') > 24 then raise exception 'Use expansion'; end if;
      if op = 'start' and p ->> 'mode' = 'formal' and (
        ((g.content_version = '3.0' or exists(select from session_snapshots where sid = g.id)) and enabled_count not between 10 and 40)
        or (not (g.content_version = '3.0' or exists(select from session_snapshots where sid = g.id)) and attendance not between 20 and 40)
      ) then
        return access_error('FORMAL_ATTENDANCE', 409);
      end if;
      if op = 'configure' and pact_admin.is_modern_version(g.content_version) then raise exception 'Use rules'; end if;
      if op = 'start' and g.started_at is null and coalesce(p ->> 'mode', 'formal') <> 'practice'
        and (g.content_version = '3.0' or exists(select from session_snapshots where sid = g.id)) then
        if not g.admission then raise exception 'Admission not open'; end if;
        perform freeze_v3_session(g.id);
        result := jsonb_build_object('ok', true, 'id', g.id, 'frozen', true);
      else
        if op = 'start' and g.started_at is null and (coalesce(p ->> 'mode', 'formal') = 'practice' or g.content_version is distinct from '3.0')
          and exists(select from event_content where version = '2.7') then
          delete from session_snapshots where sid = g.id and status = 'draft';
          perform apply_edition(g.id, g.edition);
        end if;
        result := legacy_control(p);
      end if;
      diff := case op
        when 'note' then '私人备注已更新'
        when 'setRoster' then coalesce(g.roster_limit, g.player_count)::text || ' → ' || slot
        when 'toggle' then case when (p ->> 'enabled')::boolean then '停用 → 启用' else '启用 → 停用' end
        when 'start' then '准备中 → 已开场'
        else '已执行'
      end;
    end if;
  exception when raise_exception or data_exception or integrity_constraint_violation or no_data_found then
    result := access_error('INVALID_REQUEST', 409);
  end;

  result := coalesce(result, '{"ok":true}');
  insert into host_events(action_id, sid, actor, op, n, lane, round, reason, change, ok, response)
  values(aid, g.id, actor_id, op, slot, lane_id, rid, why, diff, not result ? 'error', result);
  return result;
end $$;

-- 11. Late-join-capable redeem & live overview wrapper.
create or replace function pact_admin.redeem(p jsonb, address text, old_device text)
returns jsonb
language plpgsql
set search_path = pg_catalog, pact_admin, pg_temp
as $function$
declare
  g sessions; i identities; k text := p ->> 'key'; fresh uuid; proof text;
  denied jsonb := '{"error":"暂时无法入场，请核对卡片或联系主持人"}';
begin
  if not consume_access_limit('card-network', coalesce(address, 'unknown'), 90)
    or not consume_access_limit('card-client', coalesce(address, 'unknown') || coalesce(p ->> 'client', ''), 10)
  then return '{"error":"请求过多，请稍后再试"}'; end if;
  select * into g from sessions order by created_at desc, id desc limit 1 for update;
  if g.paused_at is not null or not g.admission or g.retired_at is not null
    or coalesce(g.ended_early_at, g.started_at + g.duration_minutes * interval '1 minute') <= clock_timestamp()
    or coalesce(k, '') !~ '^([0-9]{6}|[a-f0-9]{64})$' then return denied; end if;
  select x.* into i
  from identities x
  join cards c using(n)
  where x.sid = g.id and c.enabled and x.n <= coalesce(g.roster_limit, g.player_count)
    and (case when length(k) = 6 then c.pin else c.qr end) = card_hash(k);
  if not found then return denied; end if;
  if old_device = i.credential::text then return jsonb_build_object('token', i.credential); end if;
  proof := encode(card_hash(g.id::text || ':' || coalesce(i.credential::text, '') || ':' || k), 'hex');
  if p ? 'proof' and p ->> 'proof' is distinct from proof then return denied; end if;
  if i.credential is not null and not (p ? 'proof') then
    return jsonb_build_object('confirm', i.n, 'proof', proof);
  end if;
  fresh := gen_random_uuid();
  update identities set credential = fresh, admitted = true, code = null, seen = clock_timestamp()
  where sid = g.id and n = i.n;
  update stations set player_key = fresh where sid = g.id and player_key = i.credential;

  if g.started_at is not null and g.content_version = '3.0' and g.pact29_roster is not null and not (i.n = any(g.pact29_roster)) then
    update sessions
    set pact29_roster = (
      select array_agg(v order by v)
      from (select distinct unnest(array_append(pact29_roster, i.n)) v) q
    )
    where id = g.id;
  end if;

  if g.started_at is not null and g.content_version = '3.0' then
    update identities
    set resource = pact_admin.v3_resource_name(resource),
        wish_target = pact_admin.v3_resource_name(wish_target),
        wish = case
          when wish_target in ('星星', '雪花') then '最终有效联盟中有持有「雪花」的队友'
          else wish
        end
    where sid = g.id and n = i.n and (resource = '星星' or wish_target = '星星');

    if not exists (select 1 from starting_clues where sid = g.id and player_no = i.n) then
      insert into starting_clues(sid, player_no, clue_code, category, clue, predicate)
      values (
        g.id,
        i.n,
        'LATE-' || lpad(i.n::text, 2, '0'),
        'table_info',
        '本场共有 4 个双身份组合和 2 个三身份组合拥有正式奖池。',
        '{"kind":"late_join_rule"}'::jsonb
      )
      on conflict (sid, player_no) do nothing;
    end if;
  end if;

  return jsonb_build_object('token', fresh);
end $function$;

create or replace function public.pact_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pact_admin
as $$
declare
  result jsonb := pact_admin.pact_play_v27(key_id, op, data);
  overview jsonb;
begin
  if op <> 'status' or result ? 'error' then return result; end if;
  select jsonb_build_object(
    'players', coalesce(sum(size), 0),
    'allied', coalesce(sum(size) filter (where size >= 2), 0),
    'alliances', count(*) filter (where size >= 2),
    'free', coalesce(sum(size) filter (where size = 1), 0)
  ) into overview
  from (
    select count(*) size
    from pact_admin.identities i
    join pact_admin.sessions s on s.id = i.sid
    where i.sid = (select sid from pact_admin.identities where credential = key_id)
      and case
        when s.pact29_roster is not null then i.n = any(s.pact29_roster) and (i.admitted or i.credential is not null)
        else i.n <= coalesce(s.roster_limit, s.player_count) and (i.admitted or i.credential is not null)
      end
    group by i.team
  ) teams;
  return result || jsonb_build_object('overview', overview);
end $$;

-- 12. Lock down all new/updated internal functions.
revoke all on function
  pact_admin.v3_resource_name(text),
  pact_admin.is_modern_version(text),
  pact_admin.compute_roster_hash(uuid),
  pact_admin.station_lock_state(pact_admin.sessions, timestamptz),
  pact_admin.snapshot_time(),
  pact_admin.freeze_pact29_roster(),
  pact_admin.pact29_remaining(uuid, int[]),
  pact_admin.issued_secret(uuid, integer),
  pact_admin.deal(uuid, integer),
  pact_admin.scores30(uuid),
  pact_admin.session_scores(uuid),
  pact_admin.final_scores(uuid),
  pact_admin.freeze_v3_session(uuid),
  pact_admin.prepare(pact_admin.rounds),
  pact_admin.pact_play(uuid, text, jsonb),
  pact_admin.directory_play(uuid, text, jsonb),
  pact_admin.pact_play_v27(uuid, text, jsonb),
  pact_admin.station_worker_action(text, jsonb, pact_admin.sessions),
  pact_admin.redeem(jsonb, text, text),
  pact_admin.control(jsonb)
from public, anon, authenticated;
