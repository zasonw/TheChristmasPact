CREATE OR REPLACE FUNCTION pact_admin.deal(g uuid, player_no integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pact_admin', 'pg_temp'
AS $function$
declare
 c jsonb; card jsonb; res text; target text; clue_code text; clue_text text; old_num integer;
begin
 select data into c from sessions s join event_content e on e.version=s.content_version where s.id=g;
 if c is null then return; end if;
 card:=c->'players'->(case when c->'players' ? player_no::text then player_no else (player_no-1)%20+1 end)::text;
 select case when profile is null then card->>0 else resource end, first_clue into res,old_num from identities where sid=g and n=player_no;
 select key into clue_code from jsonb_each(c->'initial') where value->>0=res order by (key=card->>1) desc,key limit 1;
 if clue_code is null then raise exception 'Resource not in this edition'; end if;
 clue_text:=case when player_no between 1 and 40 and c->'starting29'->>'basis'=(c->'pools')::text
   then c->'starting29'->'clues'->>(player_no-1) end;
 target:=card->>2;
 if target=res then target:=card->>0; end if;
 insert into intel(sid,num,owners,truth,clue) values(g,100+player_no,array[player_no],true,coalesce(clue_text,clue_code||' · '||(c->'initial'->clue_code->>1)))
 on conflict(sid,num) do update set clue=excluded.clue,truth=true,owners=excluded.owners;
 update identities set first_clue=100+player_no,resource=res,wish_target=target,wish='最终有效联盟中有持有「'||target||'」的队友' where sid=g and n=player_no;
 if old_num is not null and old_num<>100+player_no then raise exception 'Unexpected clue number'; end if;
end $function$;
