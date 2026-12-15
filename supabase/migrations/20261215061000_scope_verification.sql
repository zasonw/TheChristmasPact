-- Legacy phone-only sessions allowed retries. Record the unique claim only for
-- station-managed games, in the same transaction as the original debit.
alter table pact_admin.debits add column claimed_item integer;
update pact_admin.debits d set claimed_item=r.item
from pact_admin.rounds r where r.id=d.attempt and exists (
  select from pact_admin.stations s where s.sid=d.sid and s.managed
);
alter table pact_admin.debits add constraint verification_claim unique(sid,n,claimed_item);

create function pact_admin.claim_verification() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists(select from pact_admin.stations where sid=new.sid and managed) then
    select item into strict new.claimed_item from pact_admin.rounds
      where id=new.attempt and sid=new.sid and leader=new.n and team is null
      and not demo and item is not null;
    if not pact_admin.issued_secret(new.sid,new.claimed_item) then
      raise exception 'Clue unavailable';
    end if;
  end if;
  return new;
end $$;
revoke all on function pact_admin.claim_verification() from public,anon,authenticated;
create trigger claim_verification before insert on pact_admin.debits
for each row execute function pact_admin.claim_verification();
drop index pact_admin.verification_once_per_player;
