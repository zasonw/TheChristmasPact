create extension if not exists pg_cron;
select cron.schedule('pact-trial-expiry','5 seconds','select pact_admin.sweep()');
