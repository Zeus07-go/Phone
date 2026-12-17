begin;
alter table public.mode_windows add column zone text not null default 'UTC';
create function public.validate_zone() returns trigger language plpgsql set search_path='' as $$
begin
 if not exists(select from pg_timezone_names where name=new.zone) then raise exception 'Unknown time zone';end if;
 if new.repeat_days is not null and new.ends-new.starts>=new.repeat_days*interval '1 day' then raise exception 'Overlapping schedule';end if;
 return new;
end $$;
create trigger zone_check before insert on public.mode_windows for each row execute function public.validate_zone();
create or replace function public.advance_modes() returns void language plpgsql security definer set search_path='' as $$
declare w public.mode_windows; span int; a timestamptz; b timestamptz;
begin
 for w in select * from public.mode_windows where starts<=now() and (not activated or ends<=now()) for update skip locked loop
 if w.ends<=now() then
 if w.activated then update public.profiles set active_mode='open' where id=w.user_id and active_mode=w.mode;end if;
 if w.repeat_days is null then delete from public.mode_windows where user_id=w.user_id;continue;end if;
 span=greatest(1,((now() at time zone w.zone)::date-(w.ends at time zone w.zone)::date)/w.repeat_days)*w.repeat_days;
 loop
 a=((w.starts at time zone w.zone)+span*interval '1 day') at time zone w.zone;
 b=((w.ends at time zone w.zone)+span*interval '1 day') at time zone w.zone;
 exit when b>now() and b>a;
 span=span+w.repeat_days;
 end loop;
 update public.mode_windows set activated=a<=now(),starts=a,ends=b where user_id=w.user_id;
 if a<=now() then update public.profiles set active_mode=w.mode where id=w.user_id;end if;
 else
 update public.profiles set active_mode=w.mode where id=w.user_id;
 update public.mode_windows set activated=true where user_id=w.user_id;
 end if;
 end loop;
end $$;

create table public.upload_reservations(path text primary key,bucket text not null,owner uuid references public.profiles on delete cascade,created_at timestamptz default now());
alter table public.upload_reservations enable row level security;
revoke all on public.upload_reservations from public,anon,authenticated;
create function public.reserve_upload(path_input text,bucket_input text) returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or split_part(path_input,'/',1)<>auth.uid()::text or path_input!~'^[0-9a-f-]{36}/[0-9a-f-]{36}$' or bucket_input not in ('oye-media','oye-voice') then raise exception 'Bad reservation';end if;
 perform pg_advisory_xact_lock(hashtextextended(path_input,6));
 if exists(select from public.media_cleanup where path=path_input) then raise exception 'Object retired';end if;
 insert into public.upload_reservations(path,bucket,owner) values(path_input,bucket_input,auth.uid()) on conflict do nothing;
end $$;
create function public.drop_upload(path_input text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(path_input,6));
 with gone as (delete from public.upload_reservations where path=path_input and owner=auth.uid() returning bucket,path)
 insert into public.media_cleanup(bucket,path) select * from gone on conflict do nothing;
end $$;
create function public.commit_upload() returns trigger language plpgsql security definer set search_path='' as $$
declare a jsonb;p text;
begin
 if tg_table_name='messages' then a=new.attachments;
 else a=new.sealed_payload->'attachments';end if;
 for p in select value->>'storagePath' from jsonb_array_elements(a) order by 1 loop
 if split_part(p,'/',1)<>new.sender_id::text then raise exception 'Invalid file owner';end if;
 perform pg_advisory_xact_lock(hashtextextended(p,6));
 if exists(select from public.media_cleanup where path=p) then raise exception 'File pending deletion';end if;
 delete from public.upload_reservations where path=p and owner::text=new.sender_id::text;
 end loop;
 return new;
end $$;
create trigger commit_files after insert on public.messages for each row execute function public.commit_upload();
create trigger commit_park_files after insert or update of sealed_payload on public.parked_drops for each row execute function public.commit_upload();
create or replace function public.cleanup_batch() returns setof public.media_cleanup language sql security definer set search_path='' as $$
 select c.* from public.media_cleanup c where not exists(select from public.upload_reservations where path=c.path)
 and not exists(select from public.messages m where m.voice_storage_path=c.path or m.attachments @> jsonb_build_array(jsonb_build_object('storagePath',c.path)))
 and not exists(select from public.parked_drops d where not released and d.sealed_payload->'attachments' @> jsonb_build_array(jsonb_build_object('storagePath',c.path)))
 order by queued limit 50
$$;
create function public.my_uploads() returns table(object_path text,started timestamptz) language sql security definer set search_path='' as $$
 select path,created_at from public.upload_reservations where owner=auth.uid()
$$;

create table public.alerts(id uuid primary key default gen_random_uuid(),recipient uuid references public.profiles on delete cascade,kind text not null,space_id text references public.spaces on delete cascade,created_at timestamptz default now(),unique_key text unique);
alter table public.alerts enable row level security;
revoke all on public.alerts from public,anon,authenticated;
grant select(id,recipient,kind,space_id,created_at) on public.alerts to authenticated;
grant select on public.alerts to service_role;
create policy my_alerts on public.alerts for select using(recipient=auth.uid());
alter table public.space_members add column remind boolean not null default true;
grant update(remind) on public.space_members to authenticated;
create function public.alert_insert() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='devices' then
 if new.status='pending' then insert into public.alerts(recipient,kind)values(new.owner,'pending');end if;
 elsif tg_table_name='contact_requests' then insert into public.alerts(recipient,kind)values(new.recipient,'contact');
 end if;
 return new;
end $$;
create trigger pending_alert after insert on public.devices for each row execute function public.alert_insert();
create trigger request_alert after insert on public.contact_requests for each row execute function public.alert_insert();
create function public.room_reminders() returns void language plpgsql security definer set search_path='' as $$
begin
 insert into public.alerts(recipient,kind,space_id,unique_key)
 select m.user_id,'ending',s.id,s.id||'/'||m.user_id||'/'||extract(epoch from s.expires_at)
 from public.spaces s join public.space_members m on m.space_id=s.id
 where s.kind='finite' and not s.dissolved and m.remind and not m.muted and s.expires_at>now() and s.expires_at<=now()+interval '1 hour'
 on conflict do nothing;
 delete from public.alerts where created_at<now()-interval '30 days';
end $$;
revoke all on function public.room_reminders from public,anon,authenticated;
create function public.session_inventory() returns table(sid uuid,started timestamptz,agent text,is_current boolean) language plpgsql security definer set search_path='' as $$
declare u uuid=auth.uid(); claim uuid=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
begin
 if u is null or claim is null or to_regclass('auth.sessions') is null then return;end if;
 return query execute 'select s.id,s.created_at,left(to_jsonb(s)->>''user_agent'',160),s.id=$2 from auth.sessions s where user_id=$1 and (to_jsonb(s)->>''not_after'' is null or (to_jsonb(s)->>''not_after'')::timestamptz>now()) order by created_at desc' using u,claim;
end $$;
create function public.observe_login() returns void language sql security definer set search_path='' as $$
 insert into public.alerts(recipient,kind,unique_key)
 select auth.uid(),'login','login/'||sid from public.session_inventory() where is_current and started>now()-interval '10 minutes' on conflict do nothing
$$;
create table public.group_responses(cid uuid references public.group_calls on delete cascade,member uuid default auth.uid() references public.profiles on delete cascade,decision text check(decision in('declined','joined','left')),primary key(cid,member));
alter table public.group_responses enable row level security;
revoke all on public.group_responses from public,anon,authenticated;
grant select,insert,update(decision) on public.group_responses to authenticated;
create policy personal_response on public.group_responses using(member=auth.uid()) with check(member=auth.uid() and public.group_access(cid) is not null);
create table public.group_events(id uuid primary key default gen_random_uuid(),cid uuid references public.group_calls on delete cascade,member uuid,created_at timestamptz default now());
alter table public.group_events enable row level security;
revoke all on public.group_events from public,anon,authenticated;
grant select,delete on public.group_events to service_role;
create function public.group_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='space_members' then
 insert into public.group_events(cid,member) select id,old.user_id from public.group_calls where space_id=old.space_id and ended_at is null;
 else
 insert into public.group_events(cid,member) select id,null from public.group_calls where space_id=new.id and ended_at is null;
 end if;
 return null;
end $$;
create trigger kick_member after delete on public.space_members for each row execute function public.group_event();
create trigger end_group after update of dissolved on public.spaces for each row when (new.dissolved and not old.dissolved) execute function public.group_event();
revoke execute on function public.session_inventory,public.observe_login,public.reserve_upload,public.my_uploads,public.drop_upload from public,anon;
grant execute on function public.session_inventory,public.observe_login,public.reserve_upload,public.my_uploads,public.drop_upload to authenticated;
-- Invalidate derived ciphertext when its original is withdrawn. Remaining messages unfold.
create function public.withdraw_source() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.ribbon_id is not null then delete from public.blur_ribbons where id=old.ribbon_id and space_id=old.space_id;end if;
 return old;
end $$;
create trigger withdraw_source after delete on public.messages for each row execute function public.withdraw_source();
create table public.web_release(installed timestamptz default now());
insert into public.web_release default values;
alter table public.web_release enable row level security;
revoke all on public.web_release from public,anon,authenticated;
create function public.retire_uploads() returns void language sql security definer set search_path='' as $$
 insert into public.media_cleanup(bucket,path)
 select o.bucket_id,o.name from storage.objects o where o.bucket_id in ('oye-media','oye-voice')
 and o.name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
 and (to_jsonb(o)->>'created_at')::timestamptz>=(select installed from public.web_release)
 and (to_jsonb(o)->>'created_at')::timestamptz<now()-interval '7 days'
 and not exists(select from public.upload_reservations r where r.path=o.name)
 and not exists(select from public.messages m where m.voice_storage_path=o.name or m.attachments @> jsonb_build_array(jsonb_build_object('storagePath',o.name)))
 and not exists(select from public.parked_drops d where not d.released and d.sealed_payload->'attachments' @> jsonb_build_array(jsonb_build_object('storagePath',o.name)))
 limit 100 on conflict do nothing
$$;
revoke all on function public.retire_uploads from public,anon,authenticated;
create function public.my_account_files() returns table(bucket text,path text) language sql security definer set search_path='' as $$
 select o.bucket_id,o.name from storage.objects o where o.bucket_id in ('oye-media','oye-voice','oye-receipts')
 and split_part(o.name,'/',1)=auth.uid()::text and coalesce(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=auth.uid()::text
 order by o.bucket_id,o.name limit 100
$$;
revoke all on function public.my_account_files from public,anon;
grant execute on function public.my_account_files to authenticated;
alter table public.moments add column kind text not null default 'recipient' check(kind in('recipient','arrival'));
grant insert(kind) on public.moments to authenticated;
alter table public.message_flags add column dismissed boolean not null default false;
create function public.catch_up_to(sid text default null) returns timestamptz language plpgsql security definer set search_path='' as $$
declare cutoff timestamptz=now();
begin
 update public.space_members set caught_up=greatest(caught_up,cutoff) where user_id=auth.uid() and (sid is null or space_id=sid);
 return cutoff;
end $$;
revoke execute on function public.catch_up_to from public,anon;
grant execute on function public.catch_up_to to authenticated;
create or replace function public.oye_tick() returns void language plpgsql security definer set search_path='' as $$
declare d record;
begin
 perform public.close_rooms();
 for d in select p.id from public.parked_drops p join public.spaces s on s.id=p.space_id
 where not p.failed and not p.released and not s.dissolved and
 ((p.trigger_type='moment' and p.moment_label in ('recipient','arrival') and exists(select from public.moments t where t.sid=s.id and t.kind=p.moment_label and t.actor<>p.sender_id and t.sent>p.created_at and exists(select from public.space_members sm where sm.user_id=t.actor and sm.space_id=s.id))) or (p.trigger_type='scheduled' and p.scheduled_at<=now()) or
 (p.trigger_type='when_free' and exists(select from public.space_members m where m.space_id=s.id and m.user_id<>p.sender_id)
 and not exists(select from public.space_members m join public.profiles u on u.id=m.user_id
 where m.space_id=s.id and m.user_id<>p.sender_id and u.active_mode<>'open')))
 order by p.created_at limit 250 for update of p skip locked loop
 begin perform public.deliver_drop(d.id);
 exception when others then update public.parked_drops set failed=true where id=d.id;raise warning 'Park delivery failed [%]',sqlstate; end;
 end loop;
end $$;
revoke execute on function public.oye_tick from public,anon,authenticated;
alter table public.message_flags add column private_analysis text check(length(private_analysis)<=65536);
create function public.forget_analysis() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.message_flags set private_analysis=null where mid=new.id and private_analysis is not null;
 return new;
end $$;
create trigger edit_forget_analysis after update of body on public.messages for each row execute function public.forget_analysis();
notify pgrst,'reload schema';
commit;
