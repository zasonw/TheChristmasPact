-- Reset copies the host's saved rules. Upgrade the previous default only
-- before play begins. A manually selected 3 is indistinguishable from it.
alter table pact_admin.sessions alter column trial_rules set default
 '{"games":["split","order","spot","cards"],"starts":4,"wins":3,"checks":5,"split":30,"order":20,"watch":10,"answer":10}';

update pact_admin.sessions
set trial_rules = trial_rules || '{"checks":5}'::jsonb
where started_at is null and successor is null
  and coalesce(trial_rules ->> 'checks', '3') = '3';
