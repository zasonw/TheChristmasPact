alter table pact_admin.sessions alter column timers set default
 '{"split":15,"order":15,"relay":25,"common":15,"spotWatch":15,"spotAnswer":10,"cardsWatch":10,"cardsAnswer":10}';
CREATE OR REPLACE FUNCTION pact_admin.prepare(r pact_admin.rounds)
 RETURNS pact_admin.rounds
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin'
AS $function$
declare cards text[]; digits text; marks int[]; scene int[]; i int; symbols text[]; shared text;
begin
 if r.kind='common' then
   select array_agg(mark order by random()) into symbols
   from unnest(array['🎁','🔔','🍭','⭐','🎄','🧦','☃️','🦌','🕯️','🍪','🎀','🧤','🛷','❄️','🎅','🍬','🧣','🌟','🏠','🍫','🧸']) mark;
   shared:=symbols[21];
   select jsonb_object_agg(member,board) into r.puzzle
   from (
     select member,(select jsonb_agg(mark order by random())
       from unnest(array_prepend(shared,symbols[(pos::int-1)*4+1:pos::int*4])) mark) board
     from unnest(r.members) with ordinality as m(member,pos)
   ) boards;
   r.solution:=to_jsonb(shared);
   return r;
 end if;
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
 req requests; new_team uuid; start_time timestamptz; duration interval; cfg jsonb; cap int; remaining int; batch_size int; batch int[]; need_true boolean;
begin
 select * into s from sessions where id=(select sid from identities where credential=key_id) for update;
 select * into p from identities where credential=key_id and sid=s.id;
 if p.n is null then return '{"error":"凭证已失效，请重新入场"}'; end if;
 cfg:=s.trial_rules; if s.content_version='2.7' then cfg:=cfg||'{"common":15}'::jsonb||s.timers; end if;
 if s.paused_at is not null and op<>'status' then return '{"error":"全场暂停中"}';end if;
 if s.content_version='2.7' then
   cfg:=cfg||jsonb_build_object('watch',s.timers->(k||'Watch'),'answer',s.timers->(k||'Answer'));
 end if;
 t:=moment(s); stop_at:=coalesce(s.ended_early_at, s.started_at + s.duration_minutes * interval '1 minute');
 active:=coalesce(t>=coalesce(s.briefing_ended_at, s.started_at + interval '5 minutes') and t<stop_at,false);
 update rounds set state='expired',ended=t where sid=s.id and state=any(busy_states) and least(deadline,stop_at)<=t;
 if not active and op<>'status' then return '{"error":"当前不在游戏时段"}'; end if;
 select array_agg(n order by n) into group_ids from identities where sid=s.id and team=p.team;
 if s.pact29_roster is not null then
   if not p.n=any(s.pact29_roster) then return '{"error":"本场名单已锁定"}'; end if;
   cap:=case when cardinality(s.pact29_roster)=40 then 5
     when cardinality(s.pact29_roster)>=30 then 4 else 3 end;
   remaining:=pact_admin.pact29_remaining(s.id,group_ids);
   batch_size:=greatest(1,cardinality(group_ids)-1);
 end if;


 update requests set status='expired' where sid=s.id and status in ('pending','voting') and expires<=t;
 if op='draw' then
   if s.content_version is distinct from '2.7' or cardinality(group_ids)<2 or exists(select from rounds where sid=s.id and team=p.team and state in ('playing','waiting')) then return '{"error":"当前无法选择礼盒"}';end if;
   if (data->>'epoch') is distinct from (select count(*)::text from rounds where sid=s.id and team=p.team and not demo and began is not null) then return '{"error":"请刷新礼盒"}';end if;
   insert into team_draws(sid,team,kind) select s.id,p.team,v from jsonb_array_elements_text(cfg->'games') v
     where v in ('split','order','relay','common') and (v<>'common' or cardinality(group_ids)<=5) order by random() limit 1 on conflict do nothing;
 elsif op='invite' then
   target:=(data->>'n')::int;
   if cap is not null and (cardinality(group_ids)>=cap or not coalesce(target=any(s.pact29_roster),false))
     then return '{"error":"联盟已满或该玩家不在本场名单"}'; end if;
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
     if cap is not null and (select count(*) from identities where sid=s.id and team=req.team)>=cap
       then return '{"error":"联盟已达到人数上限"}'; end if;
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
   if s.content_version='2.7' and k in ('split','order','relay','common') and not exists(select from team_draws where sid=s.id and team=p.team and kind=k) then return '{"error":"请先打开联盟礼盒"}';end if;
   start_time:=t+interval '3 seconds';
   if not (cfg->'games' ? k) then return '{"error":"本场未开放该游戏"}'; end if;
   duration:=make_interval(secs=>case when k in ('split','order','relay','common') then (cfg->>k)::int
     else (cfg->>'watch')::int+(cfg->>'answer')::int end);
   if start_time+duration>stop_at then return '{"error":"剩余时间不足"}'; end if;
   if k is null or k not in ('split','order','relay','common','spot','cards') then return '{"error":"游戏无效"}'; end if;
   r.id:=gen_random_uuid(); r.sid:=s.id; r.leader:=p.n; r.demo:=practice; r.kind:=k;
   if k in ('split','order','relay','common') then
     if k='common' and cardinality(group_ids)>5 then return '{"error":"共同图案支持 2–5 人"}'; end if;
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
         if cap is null and exists(select from rounds cross join lateral unnest(members) m where sid=s.id and team is not null
            and not demo and began is not null and not m=any(returned) and m=any(group_ids) group by m
            having count(*)>=(cfg->>'starts')::int or count(*) filter(where state='won')>=(cfg->>'wins')::int) then
           update rounds set state='limit',ended=t where id=r.id;
           return '{"error":"成员已达到挑战上限"}';
         end if;
         if cap is not null then
           if remaining=0 then
             update rounds set state='limit',ended=t where id=r.id;
             return '{"error":"当前成员组合没有剩余情报机会"}';
           end if;
           need_true:=remaining=1 and not exists (
             select from rounds w where w.sid=s.id and w.state='won' and w.team is not null
               and not w.demo and w.members=group_ids and cardinality(w.clue_batch)>0
               and not exists(select from intel i where i.sid=s.id and i.num=any(w.clue_batch) and i.truth is distinct from true)
           );
           select array_agg(num) into batch from (
             select i.num from intel i where i.sid=s.id and cardinality(i.owners)=0
               and (not need_true or i.truth)
               and not exists (select from rounds q where q.sid=s.id and q.team is not null and q.state='playing'
                 and (q.item=i.num or i.num=any(q.clue_batch)))
             order by random() limit batch_size
           ) available;
           if cardinality(batch)=batch_size then r.item:=batch[1]; end if;
         else
         select num into r.item from intel i where i.sid=s.id and cardinality(owners)=0 and not exists
           (select from rounds where sid=s.id and item=i.num and team is not null and state='playing')
           order by random() limit 1;
         end if;
         if r.item is null then
           update rounds set ready='{}' where id=r.id;
           if exists(select from intel where sid=s.id and cardinality(owners)=0) then return '{"error":"情报暂时被预留，可稍后再试"}'; end if;
           return '{"error":"本局联盟情报已发完"}';
         end if;
       end if;
       r:=prepare(r);
       update rounds set state='playing',began=start_time,deadline=start_time+duration,
         item=r.item,clue_batch=batch,puzzle=r.puzzle,solution=r.solution where id=r.id;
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
     elsif r.kind='common' then
       if jsonb_typeof(a) is distinct from 'string' or not (r.puzzle->p.n::text) @> jsonb_build_array(a)
         then return '{"error":"请选择你看到的图案"}'; end if;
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
     if r.kind in ('relay','order','common') or (r.kind='split' and s.content_version='2.7') then
       if (select count(*) from jsonb_each(r.answers))<cardinality(r.members) then return '{"ok":true}'; end if;
       valid:=(select count(distinct value)=1 from jsonb_each(r.answers)) and (r.kind not in ('split','common') or a=r.solution);
     end if;
     update rounds set state=case when valid then 'won' else 'lost' end,ended=t where id=r.id;
     if valid and not r.demo and r.team is not null then
       update intel set owners=r.members where sid=s.id and (num=r.item or num=any(r.clue_batch));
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
       'item',case when r.team is null or r.state='won' then r.item end,
       'items',case when r.state='won' then r.clue_batch end);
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
       elsif r.kind in ('order','common') then view_data:=view_data||jsonb_build_object('board',r.puzzle->p.n::text);
       else
         idx:=(t>=r.began+make_interval(secs=>coalesce((r.timing->>'watch')::int,(cfg->>'watch')::int)))::int;
         view_data:=view_data||jsonb_build_object('watch',idx=0,'switchAt',r.began+make_interval(secs=>coalesce((r.timing->>'watch')::int,(cfg->>'watch')::int)),
           'target',case when r.kind='cards' and idx=1 and s.content_version='2.7' then r.puzzle->((r.solution->>0)::int-1) end,
           'board',case when r.kind='spot' then r.puzzle->idx when idx=0 then r.puzzle end);
       end if;
     elsif r.demo and r.ended is not null and r.began is not null then
       view_data:=view_data||jsonb_build_object('solution',r.solution,'answers',r.answers,'board',
         case when r.kind='spot' then r.puzzle->1 when r.kind='order' then null when r.kind='common' then r.puzzle->p.n::text else r.puzzle end);
     end if;
   end if;
   return jsonb_build_object('n',p.n,'session',s.id,'modern',coalesce(s.content_version='2.7',false),'paused',s.paused_at,
    'gift',(select kind from team_draws where sid=s.id and team=p.team),
    'epoch',(select count(*) from rounds where sid=s.id and team=p.team and not demo and began is not null),
    'rules',cfg,'title',s.title,'now',t,'active',active,'stop',stop_at,
    'resource',p.resource,'members',group_ids,
    'allianceLimit',cap,'allianceRemaining',remaining,'allianceReward',batch_size,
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

CREATE OR REPLACE FUNCTION pact_admin.pact_play_v27(key_id uuid, op text DEFAULT 'status'::text, data jsonb DEFAULT '{}'::jsonb)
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
      result:=result||jsonb_build_object('giftCount',(select count(*) from jsonb_array_elements_text(game.trial_rules->'games') v where v in ('split','relay','order','common')),
        'rules',jsonb_build_object('starts',game.trial_rules->'starts','wins',game.trial_rules->'wins','checks',game.trial_rules->'checks',
          'games',case when result->>'gift' is null then '[]'::jsonb else jsonb_build_array(result->'gift') end)
          ||case when result->>'gift' is null then '{}'::jsonb else jsonb_build_object(result->>'gift',coalesce(game.timers->(result->>'gift'), '15'::jsonb)) end);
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
create or replace function pact_admin.control(p jsonb) returns jsonb language plpgsql set search_path=pg_catalog,pact_admin,pg_temp as $$
declare
 g sessions; op text:=coalesce(p->>'op','status'); requested uuid:=(p->>'sessionId')::uuid;
 aid uuid:=coalesce((p->>'actionId')::uuid,gen_random_uuid()); actor_id uuid:=current_setting('pact.verified_device',true)::uuid;
 t timestamptz; elapsed interval; cfg jsonb:=p->'timers'; result jsonb; x jsonb; event host_events;
 slot int:=(p->>'n')::int; rid uuid:=(p->>'round')::uuid; desk stations; r rounds; who int; k uuid; team_id uuid;
 why text:=left(btrim(p->>'reason'),150); diff text; before_score numeric; delta int:=(p->>'delta')::int; lane_id text:=p->>'lane';
 card_count int; new_count int; attendance int;
begin
 select * into strict g from sessions order by created_at desc,id desc limit 1 for update;
 t:=moment(g);
 select count(*) into attendance
 from identities i join cards c using(n)
 where i.sid=g.id and i.n<=coalesce(g.roster_limit,g.player_count)
   and c.enabled and (i.admitted or i.credential is not null);
 if op='status' then
   if g.paused_at is null then
     update rounds set state='expired',ended=clock_timestamp() where sid=g.id and state in ('waiting','playing') and least(deadline,stop(g))<=t;
   end if;
   result:=legacy_control(p);
   result:=jsonb_set(result,'{monitor,cost}',to_jsonb((select count(*) from debits where sid=g.id and not reversed)));
   result:=jsonb_set(result,'{monitor,rounds}',coalesce((select jsonb_agg(v||jsonb_build_object('timing',r1.timing,'left',greatest(0,ceil(extract(epoch from r1.deadline-coalesce(r1.ended,t)))),'returned',r1.returned))
     from jsonb_array_elements(nullif(result#>'{monitor,rounds}','null')) v join rounds r1 on r1.id=(v->>'id')::uuid),'[]'));
   return result||jsonb_build_object('now',t,'paused',g.paused_at,'stop',stop(g),'timers','{"common":15}'::jsonb||g.timers,'version',g.revision,'attendance',attendance,'formalRoster',cardinality(g.pact29_roster),'mode',g.edition,'extended',g.extended,
    'people',coalesce((select jsonb_agg(v||jsonb_build_object('checks',(select count(*) from debits where sid=g.id and n=(v->>'n')::int and not reversed),'net',coalesce(sc.verification,0)) order by (v->>'n')::int)
     from jsonb_array_elements(nullif(result->'people','null')) v left join scores27(g.id) sc on sc.player=(v->>'n')::int),'[]'),
    'desks',(select jsonb_agg(v||jsonb_build_object('n',case when s.valid_until>t then (select n from identities where sid=g.id and credential=s.player_key) end,'round',s.attempt,'kind',a.kind,'state',a.state)) from jsonb_array_elements(nullif(result->'desks','null')) v
      join stations s on s.sid=g.id and s.lane=v->>'lane' left join rounds a on a.id=s.attempt),
    'results',(select jsonb_agg(to_jsonb(sc) order by rank_no,player) from scores27(g.id) sc),
    'intel',(select jsonb_agg(jsonb_build_object('id','I-'||lpad(i.num::text,3,'0'),'text',clue,'truth',truth,'owners',owners,
      'held',exists(select from rounds where sid=g.id and team is not null and (item=i.num or i.num=any(clue_batch)) and state='playing'),
      'verify',coalesce((select jsonb_agg(jsonb_build_array(leader,state)) from rounds where sid=g.id and team is null and item=i.num and not demo and not leader=any(returned)),'[]')) order by i.num)
      from intel i where sid=g.id and num<=48),
    'logs',(select jsonb_agg(v) from (select sid,host_events.op,n,lane,round,at,reason,change,ok,left(actor::text,8) actor from host_events order by at desc limit 500) v));
 end if;
 select * into event from host_events where action_id=aid;
 if found then
   if event.sid=requested and event.op=op and event.actor=actor_id and (g.id=requested or op in ('reset','cancelSession')) then return event.response; end if;
   return access_error('STALE');
 end if;
 if requested is distinct from g.id then
   if op='reset' and exists(select from sessions where id=requested and successor=g.id) then return jsonb_build_object('id',g.id); end if;
   return access_error('SESSION_CHANGED');
 end if;
 begin
   if op in ('cancelRound','score','dissolve','refund','clear','time') and coalesce(why,'')='' then raise exception 'Reason required'; end if;
   if op in ('timers','rules') and (p->>'version')::int is distinct from g.revision then raise exception 'Stale settings'; end if;
   if op in ('pause','resume','time','dissolve','cancelRound','endBriefing') and (g.started_at is null or t>=stop(g)) then raise exception 'Not running'; end if;
   if op in ('time','endBriefing') and g.paused_at is not null then raise exception 'Paused'; end if;
   if op='timers' then
     if not cfg ? 'common' then cfg:=jsonb_build_object('common',coalesce(g.timers->'common','15'::jsonb))||cfg; end if;
     if cfg is null or jsonb_typeof(cfg)<>'object' or not cfg ?& array['split','order','relay','common','spotWatch','spotAnswer','cardsWatch','cardsAnswer']
       or (select count(*) from jsonb_each(cfg))<>8 or exists(select from jsonb_each(cfg) where jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]{0,2}$' or value::int>600) then raise exception 'Timers'; end if;
     diff:=g.timers::text||' → '||cfg::text;
     update sessions set timers=cfg,revision=revision+1 where id=g.id;
   elsif op='rules' then
     if g.started_at is not null or jsonb_typeof(p->'games')<>'array' or jsonb_typeof(p->'extended')<>'boolean' or coalesce((p->>'duration')::int,0) not between 10 and 180 or not p ?& array['games','starts','wins','checks','mode','extended','duration']
       or not p->'games' <@ '["order","split","relay","common","spot","cards"]' or not (p->'games' ?| array['split','order','relay','common']) or not (p->'games' ?| array['spot','cards'])
       or exists(select from jsonb_each(p) where key in ('wins','starts','checks') and (jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]?$')) or (p->>'wins')::int>(p->>'starts')::int then raise exception 'Invalid configuration'; end if;
     perform apply_edition(g.id,p->>'mode');
     update sessions set trial_rules=trial_rules||jsonb_build_object('games',p->'games','starts',p->'starts','wins',p->'wins','checks',p->'checks'),
       duration_minutes=(p->>'duration')::int,extended=(p->>'extended')::boolean,revision=revision+1 where id=g.id;
     diff:=concat_ws(' / ',g.edition,g.duration_minutes,g.trial_rules->'games',g.trial_rules->'starts',g.trial_rules->'wins',g.trial_rules->'checks',g.extended)||' → '||concat_ws(' / ',p->>'mode',p->>'duration',p->'games',p->>'starts',p->>'wins',p->>'checks',p->>'extended');
   elsif op='pause' then
     if g.paused_at is not null then raise exception 'Already paused'; end if;
     update sessions set paused_at=t where id=g.id;
     diff:='进行中 → 暂停';
   elsif op in ('resume','finish') then
     if g.paused_at is not null then
       elapsed:=clock_timestamp()-t;
       update sessions set paused_at=null, started_at=started_at+elapsed,briefing_ended_at=briefing_ended_at+elapsed where id=g.id;
       update rounds set began=began+elapsed,deadline=deadline+elapsed where sid=g.id and state in ('playing','waiting') and deadline>t;
       update requests set expires=expires+elapsed where sid=g.id and expires>t and status in ('pending','voting');
       update identities set pair_until=pair_until+elapsed where sid=g.id and pair_until>t;
       update stations set valid_until=valid_until+elapsed where sid=g.id and valid_until>t;
     elsif op='resume' then raise exception 'Not paused'; end if;
     if op='finish' then result:=legacy_control(p); end if;
     diff:=case when op='finish' then '进行中 → 已锁定' else '暂停 → 进行中' end;
   elsif op='time' then
     if delta is null or delta=0 or abs(delta)>120 or (p->>'expected')::timestamptz is distinct from stop(g) or stop(g)+delta*interval '1 minute'<=t then raise exception 'Invalid change'; end if;
     update sessions set duration_minutes=duration_minutes+delta where id=g.id;
     diff:=stop(g)::text||' → '||(stop(g)+delta*interval '1 minute')::text;
   elsif op='score' then
     select total into strict before_score from scores27(g.id) where player=slot;
     if delta is null or delta=0 or abs(delta)>999 or before_score is distinct from (p->>'expected')::numeric then raise exception 'Score changed'; end if;
     insert into adjustments values(aid,g.id,slot,delta);
     diff:=before_score::text||' → '||(before_score+delta)::text;
   elsif op='refund' then
     perform reverse_attempt(g.id,rid,slot);diff:='已用 → 已返还';
   elsif op='dissolve' then
     select team into strict team_id from identities where sid=g.id and n=slot;
     if (select jsonb_agg(n order by n) from identities where sid=g.id and team=team_id) is distinct from p->'members' then raise exception 'Roster changed'; end if;
     update rounds set state='changed',ended=t where sid=g.id and team=team_id and state in ('waiting','playing');
     delete from team_draws where sid=g.id and team=team_id;
     update requests set status='changed' where sid=g.id and team=team_id and status in ('pending','voting');
     update identities set team=gen_random_uuid() where sid=g.id and team=team_id;
     diff:=(p->'members')::text||' → 已解散';
   elsif op in ('clear','unbind','cancelRound') then
     if op<>'cancelRound' then
       select * into strict desk from stations where sid=g.id and lane=lane_id;
       if desk.attempt is distinct from rid or desk.valid_until is distinct from (p->>'pair')::timestamptz then raise exception 'Station changed';end if;
     end if;
     select * into r from rounds where sid=g.id and id=rid;
     if found and r.state in ('waiting','playing') then
       if r.deadline<=t or stop(g)<=t then raise exception 'Expired'; end if;
       update rounds set state='cancelled',ended=t where id=r.id;
       if (p->>'fault')::boolean and not r.demo and r.began is not null then
         foreach who in array r.members loop perform reverse_attempt(g.id,rid,who); end loop;
       end if;
       diff:=r.members::text||case when (p->>'fault')::boolean then ' → 故障撤销' else ' → 正常终止' end;
     elsif op='cancelRound' then raise exception 'No active round'; end if;
     if op<>'cancelRound' then
       update stations set player_key=null,valid_until=null,attempt=null,item=null where sid=g.id and lane=lane_id;
       if op='unbind' then result:=legacy_control(p);end if;
     end if;
   elsif op in ('reset','cancelSession') then
     if op='cancelSession' and g.started_at is not null then raise exception 'Already started';end if;
     result:=legacy_control(p||'{"op":"reset"}'::jsonb);
     k:=(result->>'id')::uuid;
     if k is not null then
       update sessions set paused_at=null where id=g.id;
       update sessions set timers=g.timers,extended=g.extended,duration_minutes=case when exists(select from event_content where version='2.7') then 35 else g.duration_minutes end where id=k;
       if exists(select from event_content where version='2.7') then
         perform apply_edition(k,g.edition);
         for who in select n from identities where sid=k loop perform deal(k,who);end loop;
       end if;
       diff:=left(g.id::text,6)||' → '||left(k::text,6);
     end if;
   elsif op='expandCards' then
     select count(*) into card_count from cards;
     if g.started_at is not null or g.admission or card_count not between 24 and 39
       or (p->>'expected')::int is distinct from card_count or jsonb_typeof(p->'cards') is distinct from 'array'
       then raise exception 'Card inventory changed'; end if;
     new_count:=card_count+jsonb_array_length(p->'cards');
     if new_count<=card_count or new_count>40 or g.content_version is distinct from '2.7'
       then raise exception 'Invalid card count'; end if;
     if not exists(select from event_content where version='2.7'
       and jsonb_array_length(data->'starting29'->'clues')>=new_count
       and data->'starting29'->>'basis'=(data->'pools')::text)
       then raise exception 'Starting clues unavailable'; end if;
     who:=card_count;
     for x in select value from jsonb_array_elements(p->'cards') loop
       who:=who+1;
       if coalesce(x->>'qr','') !~ '^[a-f0-9]{64}$' or coalesce(x->>'pin','') !~ '^[0-9]{6}$'
         then raise exception 'Invalid card'; end if;
       insert into cards(n,qr,pin) values(who,card_hash(x->>'qr'),card_hash(x->>'pin'));
       insert into players(session_id,player_number) values(g.id,who) on conflict do nothing;
       insert into identities(sid,n) values(g.id,who) on conflict do nothing;
       perform deal(g.id,who);
     end loop;
     update sessions set player_count=greatest(player_count,new_count),roster_limit=new_count where id=g.id;
     diff:=card_count::text||' → '||new_count::text;
   else
     if op='setRoster' and slot>40 then raise exception 'Too many';end if;
     if op='init' and jsonb_array_length(p->'cards')>24 then raise exception 'Use expansion';end if;
     if op='start' and p->>'mode'='formal' and attendance not between 20 and 40
       then return access_error('FORMAL_ATTENDANCE',409); end if;
     if op='configure' and g.content_version='2.7' then raise exception 'Use rules'; end if;
     if op='start' and g.started_at is null and exists(select from event_content where version='2.7') then perform apply_edition(g.id,g.edition);end if;
     result:=legacy_control(p);
     diff:=case op when 'note' then '私人备注已更新' when 'setRoster' then coalesce(g.roster_limit,g.player_count)::text||' → '||slot when 'toggle' then case when (p->>'enabled')::boolean then '停用 → 启用' else '启用 → 停用' end else '已执行' end;
   end if;
 exception when raise_exception or data_exception or integrity_constraint_violation or no_data_found then
   result:=access_error('INVALID_REQUEST',409);
 end;
 result:=coalesce(result,'{"ok":true}');
 insert into host_events(action_id,sid,actor,op,n,lane,round,reason,change,ok,response)
 values(aid,g.id,actor_id,op,slot,lane_id,rid,why,diff,not result ? 'error',result);
 return result;
end $$;
revoke all on function pact_admin.reverse_attempt(uuid,uuid,int),pact_admin.control(jsonb) from public,anon,authenticated;
