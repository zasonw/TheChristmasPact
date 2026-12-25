-- Reuse issued clues only for teams with at least one new recipient.
do $migration$
declare
  src text := pg_get_functiondef('pact_admin.pact_play(uuid,text,jsonb)'::regprocedure);
  old_draw text := $draw$            select array_agg(num) into batch from (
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

$draw$;
  new_draw text := $draw$            select array_agg(num) into batch from (
              select i.num
              from intel i
              where i.sid = s.id and i.tier = 'secret' and not (i.owners @> group_ids)
                and not exists (
                  select from rounds q where q.sid = s.id and q.team is not null and q.state = 'playing'
                    and (q.item = i.num or i.num = any(q.clue_batch))
                )
              order by (cardinality(i.owners) = 0) desc,
                         (select count(*) from unnest(group_ids) member_no where member_no = any(i.owners)),
                         random() limit batch_size
            ) available;

            if cardinality(batch) = batch_size and remaining = 1 then
              select ag.true_issued, ag.fulfilled into ag_true_issued, ag_fulfilled
              from alliance_guarantees ag
              where ag.sid = s.id and ag.members = group_ids;

              if coalesce(ag_true_issued, 0) = 0 and not coalesce(ag_fulfilled, false)
                and not exists(select from intel i where i.sid = s.id and i.num = any(batch) and i.truth) then
                select i.num into swap_true
                from intel i
                where i.sid = s.id and i.tier = 'secret' and i.truth and not (i.owners @> group_ids)
                  and not (i.num = any(batch))
                  and not exists (
                    select from rounds q where q.sid = s.id and q.team is not null and q.state = 'playing'
                      and (q.item = i.num or i.num = any(q.clue_batch))
                  )
                order by (cardinality(i.owners) = 0) desc,
                         (select count(*) from unnest(group_ids) member_no where member_no = any(i.owners)),
                         random() limit 1;
                if swap_true is not null then
                  swap_pos := 1 + floor(random() * batch_size)::int;
                  batch[swap_pos] := swap_true;
                end if;
              end if;
            end if;

$draw$;
  award text := 'update intel set owners = r.members where sid = s.id';
begin
  perform set_config('lock_timeout','1s',true);
  if strpos(src,old_draw)=0 or strpos(src,award)=0 then
    raise exception 'Unexpected pact_play definition';
  end if;
  src := replace(src,old_draw,new_draw);
  src := replace(src,award,
    'update intel set owners = array(select distinct recipient from unnest(owners || r.members) recipient order by recipient) where sid = s.id');
  src := replace(src,'本局联盟情报已发完','当前联盟可领取的新情报不足，请稍后重试或更换成员');
  execute src;
end
$migration$;
