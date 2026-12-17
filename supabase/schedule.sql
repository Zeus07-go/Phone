create extension if not exists pg_cron;
select cron.schedule('oye-minute','* * * * *','select public.advance_modes(); select public.room_reminders(); select public.oye_tick(); select public.expire_calls(); select public.housekeeping(); select public.close_idle_groups(); select public.purge_expired_inked_messages();');

select cron.schedule('oye-orphan-check','17 * * * *','select public.retire_uploads();');
