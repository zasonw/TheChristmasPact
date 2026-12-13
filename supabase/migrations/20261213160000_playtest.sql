alter table pact_admin.sessions add column trial_rules jsonb not null default
 '{"games":["split","order","spot","cards"],"starts":4,"wins":3,"checks":3,"split":30,"order":20,"watch":10,"answer":10}';

-- Game identities are independent of read-only score tokens.
create table pact_admin.identities (
 sid uuid, n int, primary key(sid,n),
 foreign key(sid,n) references pact_admin.players on delete cascade,
 code uuid unique default gen_random_uuid(), credential uuid unique,
 team uuid not null default gen_random_uuid(), seen timestamptz,
 resource text, wish text
);
create table pact_admin.requests (
 id uuid primary key default gen_random_uuid(), sid uuid references pact_admin.sessions on delete cascade,
 team uuid, sender int, candidate int, electorate int[], votes int[] default '{}',
 status text default 'pending', expires timestamptz
);
alter table pact_admin.requests enable row level security;
create index request_session on pact_admin.requests(sid,status);
create table pact_admin.intel (
 sid uuid references pact_admin.sessions on delete cascade,
 num int, primary key(sid,num), clue text, truth boolean,
 owners int[] not null default '{}'
);
create table pact_admin.rounds (
 id uuid primary key default gen_random_uuid(), sid uuid references pact_admin.sessions on delete cascade,
 team uuid, members int[], leader int, ready int[] default '{}',
 kind text, demo boolean, state text default 'waiting',
 began timestamptz, deadline timestamptz, ended timestamptz,
 item int, puzzle jsonb, solution jsonb, answers jsonb default '{}',
 foreign key(sid,item) references pact_admin.intel
);
create unique index held on pact_admin.rounds(sid,item)
 where team is not null and state='playing';
create unique index one_team on pact_admin.rounds(sid,team)
 where state in ('waiting','playing');
create index session_rounds on pact_admin.rounds(sid);
create table pact_admin.debits (
 attempt uuid primary key references pact_admin.rounds on delete cascade,
 sid uuid, n int, nonce uuid not null, unique(sid,n,nonce),
 foreign key(sid,n) references pact_admin.identities on delete cascade,
 amount int default -1 check(amount=-1)
);
alter table pact_admin.identities enable row level security;
alter table pact_admin.intel enable row level security;
alter table pact_admin.rounds enable row level security;
alter table pact_admin.debits enable row level security;

create function pact_admin.fixed_count() returns trigger language plpgsql set search_path='' as $$
begin
 if new.player_count<>old.player_count and exists(select from pact_admin.identities where sid=old.id)
 then raise exception 'Fixed playtest roster'; end if;
 return new;
end $$;
create trigger fixed_count before update of player_count on pact_admin.sessions
 for each row execute function pact_admin.fixed_count();

create function pact_admin.manual_scores_only() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from pact_admin.identities where sid=new.session_id)
 then raise exception 'Trial has a separate ledger'; end if;
 return new;
end $$;
create trigger manual_scores_only before update of points on pact_admin.players
 for each row execute function pact_admin.manual_scores_only();

create function public.pact_trial_admin(game uuid, op text default 'status', slot int default null, settings jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin as $$
declare s sessions; result jsonb;
begin
 if not exists(select from moderators where user_id=auth.uid()) then raise insufficient_privilege; end if;
 perform pg_advisory_xact_lock(72766372180);
 select * into strict s from sessions where id=game for update;
 if op='configure' then
   if s.started_at is not null or settings is null or jsonb_typeof(settings)<>'object'
     or not (settings ?& array['games','starts','wins','checks','split','order','watch','answer'])
     or jsonb_typeof(settings->'games')<>'array' or jsonb_array_length(settings->'games')=0
     or not (settings->'games' <@ '["split","order","spot","cards"]')
     or exists(select from jsonb_each(settings-'games') where key not in ('starts','wins','checks','split','order','watch','answer')
        or jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]?$')
     or (settings->>'wins')::int>(settings->>'starts')::int
     then raise exception 'Invalid or frozen configuration'; end if;
   update sessions set trial_rules=settings where id=game;
   return settings;
 elsif op='monitor' then
   return jsonb_build_object(
     'rules',s.trial_rules,'count',(select count(*) from identities where sid=game),
     'missing',array(select n from identities where sid=game and credential is null order by n),
     'members',(select count(*) from identities p where sid=game and exists
       (select from identities where sid=game and team=p.team and n<>p.n)),
     'issued',(select count(*) from intel where sid=game and cardinality(owners)>0),
     'stock',(select count(*) from intel where sid=game and cardinality(owners)=0),
     'held',(select count(*) from rounds where sid=game and team is not null and not demo and state='playing'),
     'cost',(select count(*) from debits where sid=game),
     'requests',(select jsonb_agg(jsonb_build_array(sender,candidate,status,cardinality(votes),cardinality(electorate)) order by expires desc)
       from requests where sid=game),
     'rounds',(select jsonb_agg(jsonb_build_object('id',id,'members',members,'demo',demo,'kind',kind,
       'state',state,'leader',leader,'ready',ready,'submitted',array(select jsonb_object_keys(answers)),
       'start',began,'end',deadline,'finished',ended,'reward',case when state='won' and not demo and team is not null then cardinality(members) else 0 end)
       order by coalesce(ended,deadline) desc) from rounds where sid=game));
 elsif op='setup' then
   if s.started_at is not null or s.player_count<2 then raise exception 'Need unstarted roster'; end if;
   insert into identities(sid,n,resource,wish)
   select game,i, (array['铃铛','松枝','蜡烛'])[1+i%3],
     (array['收集两种资源','与持有松枝的玩家结盟','找到一条错误情报'])[1+i%3]
   from generate_series(1,s.player_count) i;
   insert into intel
   select game,i,format('测试档案 %s 号的封蜡是红色。',i),random()<0.5,
     case when i<=s.player_count then array[i] else '{}'::int[] end
   from generate_series(1,s.player_count*3) i;
 elsif op='rotate' then
   update identities set credential=null,seen=null,code=gen_random_uuid() where sid=game and n=slot;
 end if;
 select jsonb_agg(jsonb_build_object('n',n,'code',code,'online',coalesce(seen>clock_timestamp()-interval '15 seconds',false),
   'team',(select case when count(*)>1 then min(n) end from identities where sid=game and team=p.team),
   'starts',(select count(*) from rounds where sid=game and p.n=any(members) and team is not null and not demo and began is not null),
   'cost',(select count(*) from debits d where d.sid=game and d.n=p.n),
   'history',(select jsonb_agg(jsonb_build_array(kind,state,case when ended is not null then greatest(0,round(extract(epoch from ended-began),1)) end) order by began)
    from rounds where sid=game and team is null and not demo and leader=p.n)) order by n)
 into result from identities p where sid=game;
 return coalesce(result,'[]');
end $$;

create function public.pact_enter(ticket uuid) returns uuid language sql security definer set search_path='' as $$
 update pact_admin.identities set credential=gen_random_uuid(),code=null where code=ticket returning credential
$$;

-- Reservations exist only for playing team rounds. All writers lock the session first.
create function pact_admin.sweep() returns void language plpgsql set search_path=pg_catalog,pact_admin as $$
declare k uuid;
begin
 update requests set status='expired' where status in ('pending','voting') and expires<=clock_timestamp();
 for k in select id from sessions s where exists
 (select from rounds where sid=s.id and state in ('waiting','playing') and least(deadline,s.started_at+interval '28 minutes')<=clock_timestamp())
 for update skip locked loop
   update rounds set state='expired', ended=deadline where sid=k and state in ('waiting','playing') and least(deadline,(select started_at+interval '28 minutes' from sessions where id=k))<=clock_timestamp();
 end loop;
end $$;

-- Comparable rank vector: category followed by groups in kicker order.
create function pact_admin.rank5(cards text[]) returns int[] language sql immutable set search_path=pg_catalog as $$
 with groups as (
 select strpos('23456789TJQKA',left(c,1))+1 v,count(*)::int m from unnest(cards) c group by 1
 ), hand as (
 select array_agg(v order by m desc,v desc) a, array_agg(m order by m desc) b,
 (select count(distinct right(c,1))=1 from unnest(cards) c) f from groups
 ), flags as (
 select *,case when a=array[14,5,4,3,2] then 5 when cardinality(a)=5 and a[1]-a[5]=4 then a[1] end h from hand
 )
 select array[case when f and h is not null then 8 when b[1]=4 then 7 when b[1:2]=array[3,2] then 6
 when f then 5 when h is not null then 4 when b[1]=3 then 3 when b[1:2]=array[2,2] then 2
 when b[1]=2 then 1 else 0 end] || case when h is null then a else array[h] end from flags
$$;

create function pact_admin.prepare(r pact_admin.rounds) returns pact_admin.rounds
language plpgsql set search_path=pg_catalog,pact_admin as $$
declare cards text[]; digits text; marks int[]; scene int[]; i int;
begin
 if r.kind='split' then
   select string_agg(case when r.demo then (j%10)::text else floor(random()*10)::int::text end,'' order by j)
   into digits from generate_series(1,case when cardinality(r.members)<=3 then 2 else 1 end * cardinality(r.members)) j;
   if r.demo and cardinality(r.members)=2 then digits:='7249'; end if;
   r.solution:=to_jsonb(digits);
 elsif r.kind='spot' then
   select array_agg(case when r.demo then j%2 else floor(random()*2)::int end order by j)
    into scene from generate_series(1,12) j;
   select array(select j from generate_series(1,12) j order by random() limit 3) into marks;
   if r.demo then marks:=array[2,6,10]; end if;
   r.solution:=to_jsonb(marks);
   r.puzzle:=jsonb_build_array(scene);
   foreach i in array marks loop scene[i]:=1-scene[i]; end loop;
   r.puzzle:=r.puzzle||jsonb_build_array(scene);
 elsif r.kind='cards' then
   cards:=case when r.demo then array['A♠','A♥','A♦','K♣','K♦','2♣']
    when random()<0.5 then array['9♠','9♦','9♥','4♣','4♥','Q♠']
    else array['5♣','6♥','7♠','8♥','9♣','9♦'] end;
   if not r.demo then select array_agg(c order by random()) into cards from unnest(cards) c; end if;
   r.puzzle:=to_jsonb(cards);
   select jsonb_agg(j) into r.solution from (
    select j,dense_rank() over(order by rank5(array_remove(cards,cards[j])) desc) place
    from generate_series(1,6) j
   ) ranked where place=1;
 else
   -- Store one stable shuffled layout per participant. Answers use canonical IDs.
   select jsonb_object_agg(m, layout) into r.puzzle from (
     select m,jsonb_agg(j order by random()) layout from unnest(r.members) m cross join generate_series(1,4) j group by m
   ) layouts;
 end if;
 return r;
end $$;
create function public.pact_play(key_id uuid, op text default 'status', data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pact_admin as $$
declare
 s sessions; p identities; r rounds; t timestamptz; stop_at timestamptz; active boolean;
 k text:=data->>'kind'; practice boolean:=coalesce((data->>'demo')::boolean,false);
 group_ids int[]; busy_states text[]:=array['waiting','playing']; a jsonb:=data->'answer';
 valid boolean:=false; view_data jsonb; idx int; length_code int; target int;
 req requests; new_team uuid; start_time timestamptz; duration interval; cfg jsonb;
begin
 select * into s from sessions where id=(select sid from identities where credential=key_id) for update;
 select * into p from identities where credential=key_id and sid=s.id;
 if p.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
 cfg:=s.trial_rules;
 t:=clock_timestamp(); stop_at:=s.started_at+interval '28 minutes';
 active:=coalesce(t>=s.started_at+interval '5 minutes' and t<stop_at,false);
 update rounds set state='expired',ended=deadline where sid=s.id and state=any(busy_states) and least(deadline,stop_at)<=t;
 if not active and op<>'status' then return '{"error":"当前不在游戏时段"}'; end if;
 select array_agg(n order by n) into group_ids from identities where sid=s.id and team=p.team;

 update requests set status='expired' where sid=s.id and status in ('pending','voting') and expires<=t;
 if op='invite' then
   target:=(data->>'n')::int;
   if not exists(select from identities where sid=s.id and n=target and team<>p.team)
     then return '{"error":"请输入其他玩家编号"}'; end if;
   if exists(select from requests where sid=s.id and team=p.team and candidate=target and status in ('pending','voting'))
     then return '{"error":"已发出邀请"}'; end if;
   insert into requests(sid,team,sender,candidate,electorate,expires)
     values(s.id,p.team,p.n,target,group_ids,least(stop_at,t+interval '30 seconds'));
 elsif op in ('accept','decline','withdraw','approve','reject','leave') then
   if op='leave' then
     if cardinality(group_ids)=1 then return '{"error":"尚未结盟"}'; end if;
     target:=p.n;
     new_team:=gen_random_uuid();
   else
     select * into req from requests where sid=s.id and id=(data->>'id')::uuid and status in ('pending','voting');
     if not found then return '{"error":"邀请已过期或已处理"}'; end if;
     if op='withdraw' and (p.n=req.sender or (p.n=req.candidate and req.status='voting'))
       or op='decline' and p.n=req.candidate and req.status='pending'
       or op='reject' and p.team=req.team and req.status='voting' and not p.n=any(req.votes) then
       update requests set status=case when op='withdraw' then 'withdrawn' else 'rejected' end where id=req.id;
       return '{"ok":true}';
     elsif op='accept' and p.n=req.candidate and req.status='pending' then
       if cardinality(group_ids)>1 then return '{"error":"请先退出当前联盟"}'; end if;
       if cardinality(req.electorate)>1 then
         update requests set status='voting',expires=least(stop_at,t+interval '30 seconds') where id=req.id;
         return '{"ok":true}';
       end if;
     elsif op='approve' and p.team=req.team and req.status='voting' and group_ids=req.electorate then
       if not p.n=any(req.votes) then req.votes:=array_append(req.votes,p.n); end if;
       update requests set votes=req.votes where id=req.id;
       if not req.votes @> group_ids then return '{"ok":true}'; end if;
     else return '{"error":"无法处理该请求"}';
     end if;
     if not exists(select from identities where sid=s.id and n=req.candidate and team<>req.team
       and team in (select team from identities where sid=s.id group by team having count(*)=1))
       then return '{"error":"候选人已加入其他联盟"}'; end if;
     update requests set status='joined' where id=req.id;
     target:=req.candidate;
     new_team:=req.team;
   end if;
   -- Invalidate every outstanding vote tied to either previous roster.
   update requests set status='changed' where sid=s.id and status in ('pending','voting')
     and (team=new_team or team=(select team from identities where sid=s.id and n=target)
       or (candidate=target and op<>'leave'));
   update rounds set state='changed',ended=t where sid=s.id and state=any(busy_states)
     and team in (new_team,(select team from identities where sid=s.id and n=target));
   update identities set team=new_team where sid=s.id and n=target;
 elsif op='open' then
   start_time:=t+interval '3 seconds';
   if not (cfg->'games' ? k) then return '{"error":"本场未开放该游戏"}'; end if;
   duration:=make_interval(secs=>case when k in ('split','order') then (cfg->>k)::int
     else (cfg->>'watch')::int+(cfg->>'answer')::int end);
   if start_time+duration>stop_at then return '{"error":"剩余时间不足"}'; end if;
   if k is null or k not in ('split','order','spot','cards') then return '{"error":"游戏无效"}'; end if;
   r.id:=gen_random_uuid(); r.sid:=s.id; r.leader:=p.n; r.demo:=practice; r.kind:=k;
   if k in ('split','order') then
     if cardinality(group_ids)<2 then return '{"error":"请先结盟"}'; end if;
     if exists(select from rounds where sid=s.id and state=any(busy_states)
       and (team=p.team or p.n=any(members) or (not practice and members && group_ids)))
       then return '{"error":"成员正在参与其他挑战"}'; end if;
     insert into rounds(id,sid,team,members,leader,kind,demo,deadline)
       values(r.id,s.id,p.team,case when practice then array[p.n] else group_ids end,p.n,k,practice,stop_at);
     if practice then update rounds set ready=members where id=r.id; end if;
   else
     if not practice then
       target:=(data->>'item')::int;
       if not exists(select from intel where sid=s.id and num=target and cardinality(owners)>0)
         then return '{"error":"这个编号目前无法验证"}'; end if;
       if exists(select from debits where sid=s.id and n=p.n and nonce=(data->>'nonce')::uuid)
         then return '{"ok":true}'; end if;
       if data->>'nonce' is null or (select count(*) from debits where sid=s.id and n=p.n)>=(cfg->>'checks')::int
         then return '{"error":"验证次数已用完或缺少请求编号"}'; end if;
       if exists(select from rounds where sid=s.id and leader=p.n and team is null and not demo and item=target and state='won')
         then return '{"error":"已验证，请查看记录"}'; end if;
     end if;
     if exists(select from rounds where sid=s.id and p.n=any(members) and state=any(busy_states))
       then return '{"error":"请先结束当前挑战"}'; end if;
     r:=prepare(r);
     insert into rounds(id,sid,members,leader,kind,demo,state,began,deadline,item,puzzle,solution)
       values(r.id,s.id,array[p.n],p.n,k,practice,'playing',start_time,start_time+duration,target,r.puzzle,r.solution);
     if not practice then
       insert into debits(attempt,sid,n,nonce) values(r.id,s.id,p.n,(data->>'nonce')::uuid);
     end if;
   end if;
 elsif op in ('ready','unready','answer','quit') then
   select * into r from rounds where sid=s.id and id=(data->>'id')::uuid and state=any(busy_states)
     and (p.n=any(members) or (op='ready' and demo and team=p.team and state='waiting'));
   if not found then
     if op='answer' and exists(select from rounds where sid=s.id and id=(data->>'id')::uuid
       and p.n=any(members) and answers->p.n::text=a) then return '{"ok":true}'; end if;
     return '{"error":"本轮已结束"}';
   end if;
   if op='quit' then
     update rounds set state='cancelled',ended=t where id=r.id;
   elsif op='unready' and r.state='waiting' and not r.demo then
     update rounds set ready=array_remove(ready,p.n) where id=r.id;
   elsif op='ready' and r.state='waiting' and (r.demo or r.members=group_ids) and r.team=p.team then
     if r.demo and not p.n=any(r.members) then
       if exists(select from rounds where sid=s.id and p.n=any(members) and state=any(busy_states))
         then return '{"error":"请先结束当前挑战"}'; end if;
       r.members:=array_append(r.members,p.n);
       update rounds set members=r.members where id=r.id;
     end if;
     if not p.n=any(r.ready) then r.ready:=array_append(r.ready,p.n); end if;
     update rounds set ready=r.ready where id=r.id;
     if (r.demo and cardinality(r.ready)>=2) or r.ready @> group_ids then
       start_time:=t+interval '3 seconds';
       duration:=make_interval(secs=>(cfg->>r.kind)::int);
       if start_time+duration>stop_at then
         update rounds set state='short',ended=t where id=r.id;
         return '{"error":"剩余时间不足"}';
       end if;
       if exists(select from rounds where sid=s.id and id<>r.id and state=any(busy_states) and members && r.members)
         then return '{"error":"成员忙碌"}'; end if;
       if not r.demo then
         if exists(select from rounds cross join lateral unnest(members) m where sid=s.id and team is not null
            and not demo and began is not null and m=any(group_ids) group by m
            having count(*)>=(cfg->>'starts')::int or count(*) filter(where state='won')>=(cfg->>'wins')::int) then
           update rounds set state='limit',ended=t where id=r.id;
           return '{"error":"成员已达到挑战上限"}';
         end if;
         select num into r.item from intel i where i.sid=s.id and cardinality(owners)=0 and not exists
           (select from rounds where sid=s.id and item=i.num and team is not null and state='playing')
           order by random() limit 1;
         if r.item is null then
           update rounds set ready='{}' where id=r.id;
           if exists(select from intel where sid=s.id and cardinality(owners)=0) then return '{"error":"情报暂时被预留，可稍后再试"}'; end if;
           return '{"error":"本局联盟情报已发完"}';
         end if;
       end if;
       r:=prepare(r);
       update rounds set state='playing',began=start_time,deadline=start_time+duration,
         item=r.item,puzzle=r.puzzle,solution=r.solution where id=r.id;
     end if;
   elsif op='answer' and r.state='playing' then
     if t<r.began then return '{"error":"等待同步倒数"}'; end if;
     if r.answers->p.n::text=a then return '{"ok":true}'; end if;
     if a is null or r.answers ? p.n::text then return '{"error":"请勿重复提交"}'; end if;
     if r.kind='split' then
       if p.n<>r.leader then return '{"error":"由发起人提交"}'; end if;
       valid:=a=r.solution;
     elsif r.kind='order' then
       if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>4 or not a @> '[1,2,3,4]' then return '{"error":"请选择四个图案"}'; end if;
     else
       if t<r.began+make_interval(secs=>(cfg->>'watch')::int) then return '{"error":"尚在看题"}'; end if;
       if r.kind='spot' then
         valid:=jsonb_array_length(a)=3 and a @> r.solution;
       else
         valid:=jsonb_array_length(a)=5 and a <@ '[1,2,3,4,5,6]' and
           (select count(distinct v) from jsonb_array_elements(a) v)=5 and
           exists(select from generate_series(1,6) j where not a @> jsonb_build_array(j) and r.solution @> jsonb_build_array(j));
       end if;
     end if;
     r.answers:=r.answers||jsonb_build_object(p.n,a);
     update rounds set answers=r.answers where id=r.id;
     if r.kind='order' then
       if (select count(*) from jsonb_each(r.answers))<cardinality(r.members) then return '{"ok":true}'; end if;
       valid:=(select count(distinct value)=1 from jsonb_each(r.answers));
     end if;
     update rounds set state=case when valid then 'won' else 'lost' end,ended=t where id=r.id;
     if valid and not r.demo and r.team is not null then
       update intel set owners=r.members where sid=s.id and num=r.item;
     end if;
   else return '{"error":"阶段已变化"}';
   end if;
 elsif op='status' then
   if p.seen is null or p.seen<t-interval '5 seconds' then
     update identities set seen=t where sid=s.id and n=p.n;
   end if;
   select * into r from rounds where sid=s.id and p.n=any(members)
     order by (state=any(busy_states)) desc,ended desc limit 1;
   if r.id is not null then
     view_data:=jsonb_build_object('id',r.id,'kind',r.kind,'demo',r.demo,'state',r.state,'ready',r.ready,
       'leader',r.leader,'until',r.deadline,'submitted',r.answers ? p.n::text,
       'players',r.members,'sent',array(select jsonb_object_keys(r.answers)),
       'item',case when r.team is null or r.state='won' then r.item end);
     if r.state='playing' and t<r.began then
       view_data:=view_data||jsonb_build_object('countdown',r.began);
     elsif r.state='playing' then
       if r.kind='split' then
         length_code:=length(r.solution#>>'{}');
         idx:=array_position(r.members,p.n)-1;
         view_data:=view_data||jsonb_build_object('length',length_code,'cells',
           (select jsonb_agg(jsonb_build_array(j,substr(r.solution#>>'{}',j,1)) order by j)
             from generate_series(1+idx,length_code,cardinality(r.members)) j));
       elsif r.kind='order' then view_data:=view_data||jsonb_build_object('board',r.puzzle->p.n::text);
       else
         idx:=(t>=r.began+make_interval(secs=>(cfg->>'watch')::int))::int;
         view_data:=view_data||jsonb_build_object('watch',idx=0,'switchAt',r.began+make_interval(secs=>(cfg->>'watch')::int),
           'board',case when r.kind='spot' then r.puzzle->idx when idx=0 then r.puzzle end);
       end if;
     elsif r.demo and r.ended is not null and r.began is not null then
       view_data:=view_data||jsonb_build_object('solution',r.solution,'answers',r.answers,'board',
         case when r.kind='spot' then r.puzzle->1 when r.kind='order' then null else r.puzzle end);
     end if;
   end if;
   return jsonb_build_object('n',p.n,'session',s.id,'rules',cfg,'title',s.title,'now',t,'active',active,'stop',stop_at,
    'resource',p.resource,'wish',p.wish,'members',group_ids,
    'teamInfo',(select jsonb_agg(jsonb_build_array(n,resource,
      exists(select from rounds where sid=s.id and n=any(members) and state='playing'),
      (select count(*) from rounds where sid=s.id and n=any(members) and team is not null and not demo and began is not null),
      (select count(*) from rounds where sid=s.id and n=any(members) and team is not null and not demo and state='won')
      ) order by n) from identities where sid=s.id and team=p.team),
    'requests',(select jsonb_agg(jsonb_build_object('id',id,'sender',sender,'to',candidate,'status',status,
      'until',expires,'count',cardinality(votes),'size',cardinality(electorate),'voted',p.n=any(votes)) order by expires desc)
      from requests where sid=s.id and (p.n in (candidate,sender) or (p.team=team and p.n=any(electorate)))
      and expires>t-interval '40 seconds'),
    'round',view_data,
    'practice',(select jsonb_build_object('id',id,'kind',kind,'leader',leader) from rounds
      where sid=s.id and team=p.team and demo and state='waiting' and not p.n=any(members)),
    'intel',(select jsonb_agg(jsonb_build_array(num,clue) order by num) from intel where sid=s.id and p.n=any(owners)),
    'debits',(select jsonb_agg(jsonb_build_array(i.num,case when h.state='won' then i.clue end,h.kind,h.state,case when h.state='won' then i.truth end) order by h.began)
      from debits d join rounds h on h.id=d.attempt join intel i on i.sid=h.sid and i.num=h.item where d.sid=s.id and d.n=p.n),
    'history',(select jsonb_agg(jsonb_build_array(kind,state) order by began) from rounds
      where sid=s.id and team is not null and began is not null and not demo and p.n=any(members)));
 else return '{"error":"操作无效"}';
 end if;
 return '{"ok":true}';
end $$;
revoke all on function public.pact_trial_admin(uuid,text,int,jsonb), public.pact_enter(uuid), public.pact_play(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.pact_trial_admin(uuid,text,int,jsonb) to authenticated;
grant execute on function public.pact_enter(uuid), public.pact_play(uuid,text,jsonb) to anon,authenticated;
revoke execute on all functions in schema pact_admin from public,anon,authenticated;
