CREATE OR REPLACE FUNCTION pact_admin.deal(g uuid, player_no integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
 c jsonb; card jsonb; res text; target text; clue_code text; old_num integer;
begin
 select data into c from sessions s join event_content e on e.version=s.content_version where s.id=g;
 if c is null then return; end if;
 card:=c->'players'->(case when c->'players' ? player_no::text then player_no else (player_no-1)%20+1 end)::text;
 select case when profile is null then card->>0 else resource end, first_clue into res,old_num from identities where sid=g and n=player_no;
 select key into clue_code from jsonb_each(c->'initial') where value->>0=res order by (key=card->>1) desc,key limit 1;
 if clue_code is null then raise exception 'Resource not in this edition'; end if;
 target:=card->>2;
 if target=res then target:=card->>0; end if;
 insert into intel(sid,num,owners,truth,clue) values(g,100+player_no,array[player_no],true,clue_code||' · '||(c->'initial'->clue_code->>1))
 on conflict(sid,num) do update set clue=excluded.clue,truth=true,owners=excluded.owners;
 update identities set first_clue=100+player_no,resource=res,wish_target=target,wish='最终有效联盟中有持有「'||target||'」的队友' where sid=g and n=player_no;
 if old_num is not null and old_num<>100+player_no then raise exception 'Unexpected clue number'; end if;
end $function$;
CREATE OR REPLACE FUNCTION pact_admin.prepare(r pact_admin.rounds)
 RETURNS pact_admin.rounds
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin'
AS $function$
declare cards text[]; digits text; marks int[]; scene int[]; i int;
begin
 if exists(select from sessions where id=r.sid and content_version='2.7') then
   if r.kind='cards' then
     select array(select rank||suit from unnest(array['A','2','3','4','5','6','7','8','9','10','J','Q','K']) rank
       cross join unnest(array['♠','♥','♦','♣']) suit order by random() limit 6) into cards;
     r.puzzle:=to_jsonb(cards);
     r.solution:=jsonb_build_array(1+floor(random()*6)::int);
     return r;
   elsif r.kind='spot' then
     select array_agg(floor(random()*2)::int order by j) into scene from generate_series(1,9) j;
     select array(select j from generate_series(1,9) j order by random() limit 3) into marks;
     r.solution:=to_jsonb(marks);
     r.puzzle:=jsonb_build_array(scene);
     foreach i in array marks loop scene[i]:=1-scene[i]; end loop;
     r.puzzle:=r.puzzle||jsonb_build_array(scene);
     return r;
   elsif r.kind='relay' then
     select array(select j from generate_series(1,99) j order by random() limit cardinality(r.members)) into marks;
     if r.demo then marks:=array[3,8]; end if;
     r.puzzle:=to_jsonb(marks);
     return r;
   end if;
 end if;
 if r.kind='split' then
   select string_agg(case when r.demo then (j%10)::text else floor(random()*10)::int::text end,'' order by j)
   into digits from generate_series(1,case when cardinality(r.members)<=3 or (cardinality(r.members)<=5 and exists(select from sessions where id=r.sid and extended)) then 2 else 1 end * cardinality(r.members)) j;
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
end $function$;
CREATE OR REPLACE FUNCTION pact_admin.pact_play(key_id uuid, op text DEFAULT 'status'::text, data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pact_admin'
AS $function$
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
 cfg:=s.trial_rules; if s.content_version='2.7' then cfg:=cfg||s.timers; end if;
 if s.paused_at is not null and op<>'status' then return '{"error":"全场暂停中"}';end if;
 if s.content_version='2.7' then
   cfg:=cfg||jsonb_build_object('watch',s.timers->(k||'Watch'),'answer',s.timers->(k||'Answer'));
 end if;
 t:=moment(s); stop_at:=coalesce(s.ended_early_at, s.started_at + s.duration_minutes * interval '1 minute');
 active:=coalesce(t>=coalesce(s.briefing_ended_at, s.started_at + interval '5 minutes') and t<stop_at,false);
 update rounds set state='expired',ended=t where sid=s.id and state=any(busy_states) and least(deadline,stop_at)<=t;
 if not active and op<>'status' then return '{"error":"当前不在游戏时段"}'; end if;
 select array_agg(n order by n) into group_ids from identities where sid=s.id and team=p.team;

 update requests set status='expired' where sid=s.id and status in ('pending','voting') and expires<=t;
 if op='draw' then
   if s.content_version is distinct from '2.7' or cardinality(group_ids)<2 or exists(select from rounds where sid=s.id and team=p.team and state in ('playing','waiting')) then return '{"error":"当前无法选择礼盒"}';end if;
   if (data->>'epoch') is distinct from (select count(*)::text from rounds where sid=s.id and team=p.team and not demo and began is not null) then return '{"error":"请刷新礼盒"}';end if;
   insert into team_draws(sid,team,kind) select s.id,p.team,v from jsonb_array_elements_text(cfg->'games') v
     where v in ('split','order','relay') order by random() limit 1 on conflict do nothing;
 elsif op='invite' then
   target:=(data->>'n')::int;
   if not exists(select from identities where sid=s.id and n=target and team<>p.team and (s.content_version is distinct from '2.7' or admitted))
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
   if s.content_version='2.7' and k in ('split','order','relay') and not exists(select from team_draws where sid=s.id and team=p.team and kind=k) then return '{"error":"请先打开联盟礼盒"}';end if;
   start_time:=t+interval '3 seconds';
   if not (cfg->'games' ? k) then return '{"error":"本场未开放该游戏"}'; end if;
   duration:=make_interval(secs=>case when k in ('split','order','relay') then (cfg->>k)::int
     else (cfg->>'watch')::int+(cfg->>'answer')::int end);
   if start_time+duration>stop_at then return '{"error":"剩余时间不足"}'; end if;
   if k is null or k not in ('split','order','relay','spot','cards') then return '{"error":"游戏无效"}'; end if;
   r.id:=gen_random_uuid(); r.sid:=s.id; r.leader:=p.n; r.demo:=practice; r.kind:=k;
   if k in ('split','order','relay') then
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
       if exists(select from debits where not reversed and sid=s.id and n=p.n and nonce=(data->>'nonce')::uuid)
         then return '{"ok":true}'; end if;
       if data->>'nonce' is null or (select count(*) from debits where not reversed and sid=s.id and n=p.n)>=(cfg->>'checks')::int
         then return '{"error":"验证次数已用完或缺少请求编号"}'; end if;
       if exists(select from rounds where sid=s.id and leader=p.n and team is null and not demo and item=target and not leader=any(returned) and state='won')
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
            and not demo and began is not null and not m=any(returned) and m=any(group_ids) group by m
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
       if s.content_version is distinct from '2.7' and p.n<>r.leader then return '{"error":"由发起人提交"}'; end if;
       valid:=a=r.solution;
     elsif r.kind='relay' then
       if (r.puzzle->>(array_position(r.members,p.n)-1))::int is distinct from (
         select min(v::int) from jsonb_array_elements_text(r.puzzle) with ordinality y(v,j)
         where not r.answers ? (r.members[j])::text) then return '{"error":"先等队友"}';end if;
       a:='true';valid:=true;
     elsif r.kind='order' then
       if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>4 or not a @> '[1,2,3,4]' then return '{"error":"请选择四个图案"}'; end if;
     else
       if t<r.began+make_interval(secs=>coalesce((r.timing->>'watch')::int,(cfg->>'watch')::int)) then return '{"error":"尚在看题"}'; end if;
       if r.kind='spot' then
         valid:=jsonb_array_length(a)=3 and a @> r.solution;
       elsif s.content_version='2.7' then
         valid:=a=r.solution;
       else
         valid:=jsonb_array_length(a)=5 and a <@ '[1,2,3,4,5,6]' and
           (select count(distinct v) from jsonb_array_elements(a) v)=5 and
           exists(select from generate_series(1,6) j where not a @> jsonb_build_array(j) and r.solution @> jsonb_build_array(j));
       end if;
     end if;
     r.answers:=r.answers||jsonb_build_object(p.n,a);
     update rounds set answers=r.answers where id=r.id;
     if r.kind in ('relay','order') or (r.kind='split' and s.content_version='2.7') then
       if (select count(*) from jsonb_each(r.answers))<cardinality(r.members) then return '{"ok":true}'; end if;
       valid:=(select count(distinct value)=1 from jsonb_each(r.answers)) and (r.kind<>'split' or a=r.solution);
     end if;
     update rounds set state=case when valid then 'won' else 'lost' end,ended=t where id=r.id;
     if valid and not r.demo and r.team is not null then
       update intel set owners=r.members where sid=s.id and num=r.item;
     end if;
   else return '{"error":"阶段已变化"}';
   end if;
 elsif op='status' then
   if p.seen is null or p.seen<clock_timestamp()-interval '5 seconds' then
     update identities set seen=clock_timestamp() where sid=s.id and n=p.n;
   end if;
   select * into r from rounds where sid=s.id and p.n=any(members)
     order by (state=any(busy_states)) desc,ended desc limit 1;
   if r.id is not null then
     view_data:=jsonb_build_object('id',r.id,'kind',r.kind,'demo',r.demo,'state',r.state,'ready',r.ready,
       'leader',r.leader,'until',least(r.deadline,stop_at),'submitted',r.answers ? p.n::text,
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
       elsif r.kind='relay' then view_data:=view_data||jsonb_build_object('number',r.puzzle->(array_position(r.members,p.n)-1));
       elsif r.kind='order' then view_data:=view_data||jsonb_build_object('board',r.puzzle->p.n::text);
       else
         idx:=(t>=r.began+make_interval(secs=>coalesce((r.timing->>'watch')::int,(cfg->>'watch')::int)))::int;
         view_data:=view_data||jsonb_build_object('watch',idx=0,'switchAt',r.began+make_interval(secs=>coalesce((r.timing->>'watch')::int,(cfg->>'watch')::int)),
           'target',case when r.kind='cards' and idx=1 and s.content_version='2.7' then r.puzzle->((r.solution->>0)::int-1) end,
           'board',case when r.kind='spot' then r.puzzle->idx when idx=0 then r.puzzle end);
       end if;
     elsif r.demo and r.ended is not null and r.began is not null then
       view_data:=view_data||jsonb_build_object('solution',r.solution,'answers',r.answers,'board',
         case when r.kind='spot' then r.puzzle->1 when r.kind='order' then null else r.puzzle end);
     end if;
   end if;
   return jsonb_build_object('n',p.n,'session',s.id,'modern',coalesce(s.content_version='2.7',false),'paused',s.paused_at,
    'gift',(select kind from team_draws where sid=s.id and team=p.team),
    'epoch',(select count(*) from rounds where sid=s.id and team=p.team and not demo and began is not null),
    'rules',cfg,'title',s.title,'now',t,'active',active,'stop',stop_at,
    'resource',p.resource,'members',group_ids,
    'teamInfo',(select jsonb_agg(jsonb_build_array(n,resource,
      exists(select from rounds where sid=s.id and n=any(members) and state='playing'),
      (select count(*) from rounds where sid=s.id and n=any(members) and not n=any(returned) and team is not null and not demo and began is not null),
      (select count(*) from rounds where sid=s.id and n=any(members) and not n=any(returned) and team is not null and not demo and state='won')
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
      from debits d join rounds h on h.id=d.attempt join intel i on i.sid=h.sid and i.num=h.item where d.sid=s.id and d.n=p.n and not d.reversed),
    'history',(select jsonb_agg(jsonb_build_array(kind,state) order by began) from rounds
      where sid=s.id and team is not null and began is not null and not demo and p.n=any(members) and not p.n=any(returned)));
 else return '{"error":"操作无效"}';
 end if;
 return '{"ok":true}';
end $function$;
CREATE OR REPLACE FUNCTION public.pact_play(key_id uuid, op text DEFAULT 'status'::text, data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
  game sessions;
  player identities;
  result jsonb;
  target int;
  station stations;
begin
  select * into game from sessions where id=(select sid from identities where credential=key_id) for update;
  select * into player from identities where sid=game.id and credential=key_id;
  if player.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
  select * into station from stations where sid=game.id order by (player_key is not distinct from key_id and valid_until>moment(game)) desc nulls last,closed_at nulls first limit 1;
  if game.paused_at is not null and op<>'status' then return '{"error":"全场暂停中"}';end if;
  if station.sid is null then return pact_admin.directory_play(key_id,op,data); end if;
  if op in ('lookup','pair') then
    if not pact_admin.consume_access_limit('player-'||op,game.id::text||':'||player.n,6) then
      return '{"error":"请求过多，请稍后再试"}';
    end if;
    if coalesce(data->>'item','') !~ '^[1-9][0-9]{0,2}$' then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    target:=(data->>'item')::int;
    if (station.managed or op='lookup') and not pact_admin.issued_secret(game.id,target) then
      return '{"error":"这个编号目前无法验证"}';
    end if;
    if game.started_at is null or moment(game)<coalesce(game.briefing_ended_at, game.started_at + interval '5 minutes')
       or moment(game)>=coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute')
       or not exists(select from intel where sid=game.id and num=target and cardinality(owners)>0)
    then return '{"error":"这个编号目前无法验证"}'; end if;
    if op='lookup' then return '{"ok":true}'; end if;
    if station.closed_at is not null then return '{"error":"验证台已关闭，请联系主持人"}'; end if;
    if exists(select from rounds where sid=game.id and leader=player.n and team is null
          and item=target and not demo and not leader=any(returned)) then return '{"error":"本条已尝试"}'; end if;
    if station.managed and (select count(*) from debits where not reversed and sid=game.id and n=player.n)
        >=(game.trial_rules->>'checks')::int then return '{"error":"验证次数已用完"}'; end if;
    if station.player_key=key_id and station.valid_until>moment(game) then
      return '{"error":"已配对，请在验证台继续"}';
    end if;
    update identities set pair_code=lpad((('x'||left(gen_random_uuid()::text,8))::bit(32)::bigint%100000000)::text,8,'0'), pair_item=target,
      pair_until=least(moment(game)+interval '2 minutes',coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'))
      where credential=key_id;
    return '{"ok":true}';
  elsif op='unpair' then
    update identities set pair_code=null where credential=key_id;
    update stations set player_key=null, item=null, attempt=null,valid_until=null
      where sid=game.id and player_key=key_id and attempt is null;
    return '{"ok":true}';
  elsif op='open' and data->>'kind' in ('spot','cards') then
    return '{"error":"请前往主持人的验证台"}';
  elsif op in ('answer','quit') and exists(select from rounds where sid=game.id
      and id=(data->>'id')::uuid and team is null and state='playing') then
    return '{"error":"请在验证台完成本轮"}';
  end if;
  result:=pact_admin.directory_play(key_id,op,data);
  if op='status' then
    if game.content_version='2.7' then
      result:=result||jsonb_build_object('giftCount',(select count(*) from jsonb_array_elements_text(game.trial_rules->'games') v where v in ('split','relay','order')),
        'rules',jsonb_build_object('starts',game.trial_rules->'starts','wins',game.trial_rules->'wins','checks',game.trial_rules->'checks',
          'games',case when result->>'gift' is null then '[]'::jsonb else jsonb_build_array(result->'gift') end)
          ||case when result->>'gift' is null then '{}'::jsonb else jsonb_build_object(result->>'gift',game.timers->(result->>'gift')) end);
    end if;
    if game.content_version is not null and coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute')<=moment(game) then
      result:=result||jsonb_build_object('final',(select to_jsonb(scores)-'rank_no'-'wish_points' from final_scores(game.id) scores where scores.player=player.n));
    end if;
    result:=result||jsonb_build_object('station',true,'managed',station.managed,
      'pair',case when player.pair_code is not null and player.pair_until>moment(game)
        then jsonb_build_object('code',player.pair_code,'item',player.pair_item,'until',player.pair_until) end,
      'paired',case when station.player_key=key_id and station.valid_until>moment(game)
        and station.attempt is null then station.item end);
    if result#>>'{round,state}'='playing' and result#>>'{round,kind}' in ('spot','cards') then
      result:=jsonb_set(result,'{round}',((result->'round') - 'board' - 'target' - 'watch' - 'switchAt')||'{"station":true}'::jsonb);
    end if;
  end if;
  return result;
end $function$;
CREATE OR REPLACE FUNCTION public.pact_station(station_key uuid, op text DEFAULT 'status'::text, data jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
  game sessions;
  desk stations;
  player identities;
  snapshot jsonb;
  current_round jsonb;
  response jsonb;
  now_at timestamptz;
begin
  select * into game from sessions where id=(select sid from stations where token=station_key) for update;
  select * into desk from stations where sid=game.id and token=station_key;
  if not found then return '{"error":"验证台已关闭，请主持人重新开启"}'; end if;
  now_at:=moment(game);
  if game.paused_at is not null and op<>'status' then return '{"error":"全场暂停中"}';end if;
  if desk.valid_until<=now_at or not exists(select from identities where credential=desk.player_key) then
    desk.player_key:=null;
  end if;
  if game.paused_at is not null and op<>'status' then return '{"error":"全场暂停中"}'; end if;
  if op='pair' and desk.player_key is null then
    if game.started_at is null or now_at<coalesce(game.briefing_ended_at, game.started_at + interval '5 minutes')
      or now_at>=coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute') then return '{"error":"当前不在游戏时段"}'; end if;
    update identities set pair_code=null where sid=game.id and pair_code=upper(data->>'code')
      and pair_until>now_at and credential is not null returning * into player;
    if not found then return '{"error":"配对码无效或已过期"}'; end if;
    update stations set player_key=player.credential,item=player.pair_item,attempt=null,
      valid_until=least(now_at+interval '5 minutes',coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'))
      where token=station_key returning * into desk;
  end if;
  if desk.player_key is null then return '{"idle":true}'; end if;
  select * into player from identities where credential=desk.player_key;
  if op not in ('pair','status') and data->>'pair' is distinct from desk.valid_until::text then
    return '{"error":"配对已更换，请刷新"}';
  end if;
  if op='start' and desk.attempt is null then
    if data->>'kind' not in ('spot','cards') or data->>'kind' is null then
      return '{"error":"请选择个人验证游戏"}';
    end if;
    response:=pact_admin.directory_play(desk.player_key,'open',
      jsonb_build_object('kind',data->>'kind','nonce',gen_random_uuid(),'item',desk.item));
    if response ? 'error' then return response; end if;
    select id into desk.attempt from rounds where sid=game.id and team is null
      and leader=player.n and state='playing';
    update stations set attempt=desk.attempt,
      valid_until=(select deadline+interval '30 seconds' from rounds where id=desk.attempt)
      where token=station_key returning * into desk;
  elsif op='answer' and desk.attempt is not null then
    response:=pact_admin.directory_play(desk.player_key,'answer',
      jsonb_build_object('id',desk.attempt,'answer',data->'answer'));
  end if;
  snapshot:=pact_admin.directory_play(desk.player_key,'status','{}');
  if desk.attempt is not null then
    current_round:=snapshot->'round';
    if current_round->>'id' is distinct from desk.attempt::text then
      select jsonb_build_object('id',id,'state',state,'kind',kind) into current_round
        from rounds where id=desk.attempt;
    end if;
  end if;
  if op='clear' and coalesce(current_round->>'state','')<>'playing' then
    update stations set player_key=null,item=null,attempt=null,valid_until=null where token=station_key;
    return '{"idle":true}';
  end if;
  return jsonb_build_object('n',player.n,'item',desk.item,'rules',game.trial_rules,
    'pair',desk.valid_until::text,'now',snapshot->'now','round',current_round);
end $function$;
CREATE OR REPLACE FUNCTION pact_admin.station_worker_action(operation text, payload jsonb, game pact_admin.sessions)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  desk pact_admin.stations%rowtype;
  person int;
  chosen text;
  moment timestamptz := pact_admin.moment(game);
  response jsonb;
begin
  if game.started_at is null or moment < coalesce(game.briefing_ended_at, game.started_at + interval '5 minutes') then
    if operation = 'status' then return '{"idle":true,"waiting":true}'; end if;
    return pact_admin.access_error('NOT_ACTIVE');
  end if;
  select * into desk from pact_admin.stations where sid = game.id and lane=payload->>'lane' and closed_at is null;
  if not found then return pact_admin.access_error('INVALID_LINK',403); end if;
  if game.paused_at is not null and operation<>'status' then return '{"error":"全场暂停中"}'; end if;
  if operation='start' and game.content_version='2.7' and payload->>'version' is distinct from game.revision::text then return '{"error":"计时已更新，请重新确认","stale":true}'; end if;
  if operation = 'pair' then
    if not pact_admin.consume_access_limit('station-pair', game.id::text, 12) then
      return pact_admin.access_error('RATE_LIMIT',429);
    end if;
    if coalesce(payload->>'code','') !~ '^[a-fA-F0-9]{8}$' then
      return '{"error":"请检查 8 位配对码"}';
    end if;
    if desk.valid_until > moment and exists (select 1 from pact_admin.identities where credential = desk.player_key) then
      return '{"error":"已有玩家配对，请先清场"}';
    end if;
  end if;
  select n into person from pact_admin.identities where credential=desk.player_key and sid=game.id;
  if operation in ('pick','start') then
    if person is null or desk.valid_until<=moment or payload->>'pair' is distinct from desk.valid_until::text or desk.attempt is not null then return '{"error":"请重新配对"}'; end if;
    if operation='pick' then
      insert into pact_admin.gifts(sid,n,item,kind)
      select game.id,person,desk.item,k from jsonb_array_elements_text(game.trial_rules->'games') k
        where k in ('spot','cards') order by random() limit 1 on conflict do nothing;
      operation:='status';
    else
      select kind into chosen from pact_admin.gifts where sid=game.id and n=person and item=desk.item;
      if chosen is null or chosen is distinct from payload->>'kind' then return '{"error":"请先选择礼盒"}'; end if;
      if not pact_admin.issued_secret(game.id,desk.item)
        or exists(select from pact_admin.rounds where sid=game.id and team is null and not demo and leader=person and item=desk.item and not leader=any(returned))
        or (select count(*) from pact_admin.debits where sid=game.id and n=person and not reversed)>=(game.trial_rules->>'checks')::int then return '{"error":"本条情报不可验证或次数已用完"}'; end if;
    end if;
  end if;
  response := public.pact_station(desk.token, operation, payload);
  if response ? 'round' and jsonb_typeof(response->'round') = 'object' then
    response := jsonb_set(response, '{round}', (response->'round') - 'truth' - 'solution' - 'answers');
  end if;
  if response ? 'n' then
    select kind into chosen from pact_admin.gifts where sid=game.id and n=(response->>'n')::int and item=(response->>'item')::int;
    response:=response||jsonb_build_object('lane',desk.lane,'gift',chosen,'stop',coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'));
  end if;
  if response ? 'n' then
    response:=response||jsonb_build_object('version',game.revision,'modern',game.content_version='2.7',
      'remaining',(game.trial_rules->>'checks')::int-(select count(*) from pact_admin.debits where sid=game.id and n=(response->>'n')::int and not reversed),
      'rules',case when game.content_version='2.7' then coalesce((select timing from pact_admin.rounds where id=(response#>>'{round,id}')::uuid),
        jsonb_build_object('watch',game.timers->(chosen||'Watch'),'answer',game.timers->(chosen||'Answer'))) else game.trial_rules end);
  end if;
  return response;
end;
$function$;
CREATE OR REPLACE FUNCTION public.pact_worker(bridge_key text, caller_role text, operation text, device_key text, payload jsonb, issued_key text, request_address text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  link pact_admin.access_links%rowtype;
  device pact_admin.access_devices%rowtype;
  game pact_admin.sessions%rowtype;
  result jsonb;
  now_at timestamptz;
begin
  if coalesce(bridge_key,'') !~ '^[a-f0-9]{64}$' or not exists (
    select 1 from pact_admin.worker_credentials where token_hash = sha256(convert_to(bridge_key,'UTF8'))
  ) then return pact_admin.access_error('UNAVAILABLE',403); end if;
  if caller_role='player' and operation='redeem' then
    perform pg_advisory_xact_lock(72766372180);
    return pact_admin.redeem(payload,request_address,device_key);
  end if;
  if coalesce(caller_role,'') not in ('admin','station') or operation is null then
    return pact_admin.access_error('INVALID_REQUEST',400);
  end if;
  perform pg_advisory_xact_lock(72766372180);
  now_at := clock_timestamp();

  if operation = 'exchange' then
    if not pact_admin.consume_access_limit('exchange-' || caller_role, coalesce(request_address,'none'), 20) then
      return pact_admin.access_error('RATE_LIMIT',429);
    end if;
    if coalesce(payload->>'key','') !~ '^[a-f0-9]{64}$' or coalesce(issued_key,'') !~ '^[a-f0-9]{64}$' then
      return pact_admin.access_error('INVALID_LINK',403);
    end if;
    select * into link from pact_admin.access_links where role = caller_role
      and token_hash = sha256(convert_to(payload->>'key','UTF8'));
  elsif coalesce(device_key,'') ~ '^[a-f0-9]{64}$' then
    select * into device from pact_admin.access_devices
      where token_hash = sha256(convert_to(device_key,'UTF8')) and expires_at > now_at;
    if found then select * into link from pact_admin.access_links where id = device.link_id and role = caller_role; end if;
  end if;

  if link.id is null or link.revoked_at is not null or link.expires_at <= now_at then
    if operation = 'exchange' then
      insert into pact_admin.access_audit(operation, session_id, credential_id, result)
        values (operation, link.session_id, link.id, 'INVALID_LINK');
    end if;
    return pact_admin.access_error('INVALID_LINK',403);
  end if;
  if caller_role = 'station' then
    select * into game from pact_admin.sessions order by created_at desc, id desc limit 1 for update;
    now_at := clock_timestamp();
    if game.id is distinct from link.session_id then
      return pact_admin.access_error('INVALID_LINK',403);
    end if;
  end if;

  if operation = 'exchange' then
    if caller_role = 'station' then
      delete from pact_admin.access_devices where link_id=link.id and expires_at<=now_at;
      select * into device from pact_admin.access_devices where link_id = link.id;
      if found then
        if device.token_hash = sha256(convert_to(device_key,'UTF8')) and device.expires_at > now_at then
          update pact_admin.access_devices set last_seen = now_at where id = device.id;
          return '{"reuse":true}';
        end if;
        insert into pact_admin.access_audit(operation, session_id, credential_id, result)
          values (operation, link.session_id, link.id, 'ALREADY_BOUND');
        return pact_admin.access_error('ALREADY_BOUND');
      end if;
    end if;
    insert into pact_admin.access_devices(link_id, token_hash, expires_at, last_seen)
      values (link.id, sha256(convert_to(issued_key,'UTF8')), least(link.expires_at,
        now_at + case when caller_role = 'admin' then interval '12 hours' else interval '24 hours' end), now_at);
    result := '{"reuse":false}';
  elsif caller_role = 'admin' then
    if operation = 'logout' then
      delete from pact_admin.access_devices where id = device.id;
      result := '{}'::jsonb;
    elsif operation in ('control','session','roster','trial','directory','station-status','station-issue','station-close') then
      perform set_config('pact.verified_device', device.id::text, true);
      begin
        if operation='control' then
          result:=pact_admin.control(payload);
        elsif operation not in ('station-issue','station-close','station-status') and exists(select from pact_admin.cards) then
          return pact_admin.access_error('INVALID_REQUEST',400);
        else
          result := pact_admin.admin_worker_action(operation, payload, link.id, issued_key);
          if operation='station-issue' and not result ? 'error' then
            update pact_admin.access_links set expires_at='infinity' where role='station' and token_hash=sha256(convert_to(issued_key,'UTF8'));
          end if;
        end if;
      exception when sqlstate 'PT409' then result := pact_admin.access_error('SCORE_CHANGED');
        when raise_exception or data_exception or integrity_constraint_violation then
          result := pact_admin.access_error('INVALID_REQUEST',400);
      end;
      perform set_config('pact.verified_device', '', true);
    else return pact_admin.access_error('INVALID_REQUEST',400);
    end if;
  elsif operation in ('status','pair','pick','start','answer','clear') then
    update pact_admin.access_devices set last_seen = now_at
      where id = device.id and last_seen < now_at - interval '4 seconds';
    if operation<>'status' and exists(select from pact_admin.cards) and (payload->>'sessionId') is distinct from game.id::text then
      return '{"error":"场次已更换，请重新配对"}';
    end if;
    if coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute')<=pact_admin.moment(game) then
      result:='{"idle":true,"waiting":true,"ended":true}';
    else
      result := pact_admin.station_worker_action(operation, payload || jsonb_build_object('lane',link.lane), game);
    end if;
    result:=result||jsonb_build_object('lane',link.lane,'sessionId',game.id,'title',game.title,'paused',game.paused_at,'now',pact_admin.moment(game),'stop',coalesce(game.ended_early_at, game.started_at + game.duration_minutes * interval '1 minute'));
  else return pact_admin.access_error('INVALID_REQUEST',400);
  end if;

  if operation not in ('status','station-status')
    and not (operation='control' and payload->>'op'='status' or operation = 'session' and coalesce(payload->>'action','status') = 'status'
      or operation = 'roster' and coalesce(payload->>'operation','status') = 'status'
      or operation = 'trial' and coalesce(payload->>'op','status') in ('status','audit','monitor')
      or operation = 'directory' and coalesce(payload->>'action','list') in ('list','details')) then
    insert into pact_admin.access_audit(operation, session_id, credential_id, result)
      values (case when operation='control' then 'control-'||left(payload->>'op',16) else operation end, coalesce(link.session_id,
        (select id from pact_admin.sessions order by created_at desc,id desc limit 1)),
        link.id, case when result ? 'error' then 'REJECTED' else 'OK' end);
  end if;
  return result;
end;
$function$;
CREATE OR REPLACE FUNCTION pact_admin.redeem(p jsonb, address text, old_device text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare g sessions; i identities; k text:=p->>'key'; fresh uuid; proof text;
 denied jsonb:='{"error":"暂时无法入场，请核对卡片或联系主持人"}';
begin
 if not consume_access_limit('card-network',coalesce(address,'unknown'),90)
   or not consume_access_limit('card-client',coalesce(address,'unknown')||coalesce(p->>'client',''),10)
 then return '{"error":"请求过多，请稍后再试"}'; end if;
 select * into g from sessions order by created_at desc,id desc limit 1 for update;
 if g.paused_at is not null or not g.admission or g.retired_at is not null or coalesce(g.ended_early_at,g.started_at + g.duration_minutes * interval '1 minute')<=clock_timestamp()
    or coalesce(k,'') !~ '^([0-9]{6}|[a-f0-9]{64})$' then return denied; end if;
 select x.* into i from identities x join cards c using(n) where x.sid=g.id and c.enabled and x.n<=coalesce(g.roster_limit,g.player_count)
    and (case when length(k)=6 then c.pin else c.qr end)=card_hash(k);
 if not found then return denied; end if;
 if old_device=i.credential::text then return jsonb_build_object('token',i.credential); end if;
 proof:=encode(card_hash(g.id::text||':'||coalesce(i.credential::text,'')||':'||k),'hex');
 if p ? 'proof' and p->>'proof' is distinct from proof then return denied; end if;
 if i.credential is not null and not (p ? 'proof') then
   return jsonb_build_object('confirm',i.n,'proof',proof);
 end if;
 fresh:=gen_random_uuid();
 update identities set credential=fresh,admitted=true,code=null,seen=clock_timestamp() where sid=g.id and n=i.n;
 update stations set player_key=fresh where sid=g.id and player_key=i.credential;
 return jsonb_build_object('token',fresh);
end $function$;
