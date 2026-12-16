-- Additive session settings. The original content version stays attached to prior games.
alter table pact_admin.sessions
 add column timers jsonb, add column revision integer not null default 0,
 add column paused_at timestamptz, add column extended boolean not null default false,
 add column edition text not null default 'H' check(edition in ('H','I','J'));
update pact_admin.sessions set timers=jsonb_build_object('split',trial_rules->'split','order',trial_rules->'order','relay',25,
 'spotWatch',trial_rules->'watch','cardsWatch',trial_rules->'watch','spotAnswer',trial_rules->'answer','cardsAnswer',trial_rules->'answer');
alter table pact_admin.sessions alter column timers set default '{"split":15,"order":15,"relay":25,"spotWatch":15,"spotAnswer":10,"cardsWatch":10,"cardsAnswer":10}',alter column timers set not null;
alter table pact_admin.rounds add column timing jsonb, add column returned int[] not null default '{}';
alter table pact_admin.debits add column reversed boolean not null default false;
create table pact_admin.team_draws(sid uuid references pact_admin.sessions, team uuid, kind text not null, primary key(sid,team));
create table pact_admin.host_events(
 action_id uuid primary key, sid uuid not null references pact_admin.sessions,actor uuid not null,
 at timestamptz default clock_timestamp(), op text not null, n int, lane text, round uuid,
 reason text, change text, ok boolean not null, response jsonb not null);
create index host_event_history on pact_admin.host_events(sid,at);
create table pact_admin.adjustments(action_id uuid primary key,sid uuid,n integer,delta integer not null,
 foreign key(sid,n) references pact_admin.identities);
alter table pact_admin.adjustments enable row level security;
alter table pact_admin.host_events enable row level security;
alter table pact_admin.team_draws enable row level security;
revoke all on pact_admin.host_events,pact_admin.adjustments,pact_admin.team_draws from public,anon,authenticated;

create function pact_admin.stop(g pact_admin.sessions) returns timestamptz language sql stable set search_path='' as $$
 select coalesce(g.ended_early_at,g.started_at+g.duration_minutes*interval '1 minute')
$$;
create function pact_admin.moment(g pact_admin.sessions) returns timestamptz language sql volatile set search_path='' as $$
 select coalesce(g.paused_at,clock_timestamp())
$$;

create function pact_admin.snapshot_time() returns trigger language plpgsql set search_path=pg_catalog,pact_admin as $$
declare cfg jsonb;
begin
 if new.began is not null and new.timing is null then
   select timers into cfg from sessions where id=new.sid and content_version='2.7'; if not found then return new; end if;
   new.timing:=jsonb_build_object('watch',coalesce((cfg->>(new.kind||'Watch'))::int,0),
      'answer',coalesce(cfg->new.kind,cfg->(new.kind||'Answer')));
   if not new.demo and new.team is not null then delete from team_draws where sid=new.sid and team=new.team; end if;
 end if;
 return new;
end $$;
create trigger capture_time before insert or update of began on pact_admin.rounds for each row execute function pact_admin.snapshot_time();

create or replace function pact_admin.sweep() returns void language plpgsql set search_path=pg_catalog,pact_admin as $$
declare g sessions;
begin
 for g in select * from sessions s where paused_at is null and
   (exists(select from rounds where sid=s.id and state in ('waiting','playing') and least(deadline,stop(s))<=clock_timestamp())
    or exists(select from requests where sid=s.id and status in ('pending','voting') and expires<=clock_timestamp()))
   for update skip locked loop
   update requests set status='expired' where sid=g.id and status in ('pending','voting') and least(expires,stop(g))<=clock_timestamp();
   update rounds set state='expired',ended=clock_timestamp() where sid=g.id and state in ('waiting','playing') and least(deadline,stop(g))<=clock_timestamp();
 end loop;
end $$;

-- Only enabled expansion clues enter the available inventory.
create function pact_admin.apply_edition(g uuid, mode text) returns void
language plpgsql set search_path=pg_catalog,pact_admin as $$
declare c jsonb; limit_n int:=case mode when 'J' then 48 when 'I' then 44 else 40 end;
begin
 select data into c from event_content where version='2.7';
 if c is null or not exists(select from sessions where id=g and started_at is null) then raise exception 'Edition not ready'; end if;
 update sessions set content_version='2.7',edition=mode where id=g;
 delete from intel where sid=g and num between limit_n+1 and 48 and cardinality(owners)=0;
 insert into intel(sid,num,clue,truth)
 select g,key::int,value->>0,(value->>1)::boolean from jsonb_each(c->'clues') where key::int<=limit_n on conflict do nothing;
end $$;

create function pact_admin.scores27(g uuid) returns table(player int,combination text,alliance numeric,wish_points int,verification int,adjustment bigint,total numeric,rank_no bigint)
language sql stable set search_path=pg_catalog,pact_admin as $$
with enrolled as (
 select * from identities where sid=g and (admitted or credential is not null or not exists(select from cards))
), teams as (
 select team,jsonb_agg(distinct resource) resources from enrolled group by team
), pools as (
 select p->>'id' label,(p->>'points')::numeric points,p->'resources' resources
 from sessions s join event_content e on e.version=s.content_version cross join lateral jsonb_array_elements(e.data->'pools') p
 where s.id=g and p->>'id'<=s.edition
), parts as (
 select i.n,p.label,coalesce(p.points/count(*) over(partition by p.label),0) a,
 case when p.label is not null and t.resources ? i.wish_target and i.resource<>i.wish_target then 2 else 0 end w,
 (select coalesce(sum(case when h.state='won' then 1 else -1 end),0)::int from debits d join rounds h on h.id=d.attempt where d.sid=g and d.n=i.n and not reversed) v,
 (select coalesce(sum(delta),0) from adjustments where sid=g and n=i.n) x
 from enrolled i join teams t using(team) left join pools p on t.resources @> p.resources and t.resources <@ p.resources
)
select n,label,round(a,2),w,v,x,round(a+w+v+x,2),rank() over(order by a+w+v+x desc) from parts
$$;
alter function pact_admin.final_scores(uuid) rename to original_scores;
create function pact_admin.final_scores(g uuid) returns table(player int,combination text,alliance numeric,wish_points int,verification int,total numeric,rank_no bigint)
language sql stable set search_path=pg_catalog,pact_admin as $$
 select * from original_scores(g) where exists(select from sessions where id=g and content_version is distinct from '2.7' and paused_at is null)
 and not exists(select from adjustments where sid=g)
 union all
 select player,combination,alliance,wish_points,verification,total,rank_no from scores27(g)
 where exists(select from sessions s where s.id=g and paused_at is null and stop(s)<=statement_timestamp()
 and (content_version='2.7' or exists(select from adjustments where sid=g)))
$$;
revoke all on function pact_admin.snapshot_time(),pact_admin.stop(pact_admin.sessions),pact_admin.moment(pact_admin.sessions),
 pact_admin.scores27(uuid),pact_admin.final_scores(uuid),pact_admin.apply_edition(uuid,text) from public,anon,authenticated;
