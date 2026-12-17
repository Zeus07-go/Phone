begin;
create table public.moments(sid text references public.spaces on delete cascade,actor uuid default auth.uid() references public.profiles on delete cascade,sent timestamptz default now());
alter table public.moments enable row level security;
revoke all on public.moments from public,anon,authenticated;
grant insert(sid) on public.moments to authenticated;
create policy approve on public.moments for insert with check(actor=auth.uid() and public.is_space_member(sid));
create or replace function public.manage_group(sid text, act text, value text default '') returns void language plpgsql security definer set search_path='' as $$
declare g public.spaces;
begin
 select * into strict g from public.spaces where id=sid and kind<>'direct' and not dissolved for update;
 if not exists(select from public.space_members where space_id=sid and user_id=auth.uid() and (role='owner' or (delegated and act in ('add','description','extend')))) then raise exception 'Owner required'; end if;
 if act in ('promote','demote') then update public.space_members set delegated=act='promote' where space_id=sid and user_id=value::uuid and role='member';
 elsif act='rotate' and g.kind='finite' then update public.spaces set invite_code=gen_random_uuid()::text where id=sid;
 elsif act='add' and (g.expires_at is null or g.expires_at>now()) then
 insert into public.space_members(space_id,user_id) values(sid,value::uuid) on conflict do nothing;
 elsif act='remove' then delete from public.space_members where space_id=sid and user_id=value::uuid and role='member';
 elsif act='description' then update public.spaces set goal=left(value,1000) where id=sid;
 elsif act='extend' and g.kind='finite' and value::int between 1 and 8760 then update public.spaces set expires_at=greatest(now(),expires_at)+value::int*interval '1 hour' where id=sid;
 elsif act='finish' and g.kind='finite' then update public.spaces set expires_at=now() where id=sid;
 else raise exception 'Invalid action'; end if;
end $$;

create or replace function public.close_rooms() returns void language sql security definer set search_path='' as $$
 update public.spaces s set dissolved=true, receipt_json=(
 select jsonb_build_object('roomName',s.name,'goal',s.goal,'dissolvedAt',extract(epoch from now())*1000,'totalMessages',count(*),
 'participants',(select jsonb_agg(p.display_name) from public.space_members sm join public.profiles p on p.id=sm.user_id where sm.space_id=s.id),
 'decisions','[]'::jsonb,'links','[]'::jsonb,
 'photos','[]'::jsonb,'files','[]'::jsonb)
 from public.messages where space_id=s.id and ink_mode is null)
 where s.kind='finite' and not s.dissolved and s.expires_at<=now()
$$;
revoke execute on function public.close_rooms from public,anon,authenticated;

create or replace function public.deliver_drop(did text) returns void language plpgsql security definer set search_path='' as $$
declare d public.parked_drops; p jsonb;
begin
 select * into strict d from public.parked_drops where id=did and not released for update;
 p=d.sealed_payload;
 insert into public.messages(id,space_id,sender_id,sender_name,body,attachments,msg_type,ink_mode,ink_label,ink_duration_ms)
 values(d.id,d.space_id,d.sender_id::text,'',coalesce(p->>'text',''),
 (select coalesce(jsonb_agg(a-'url'),'[]') from jsonb_array_elements(p->'attachments') a),
 case when jsonb_array_length(p->'attachments')>0 then 'media' else 'text' end,
 p#>>'{inked,mode}',p#>>'{inked,label}',(p#>>'{inked,durationMs}')::bigint);
 update public.parked_drops set released=true where id=did;
end $$;
revoke execute on function public.deliver_drop from public,anon,authenticated;
create or replace function public.send_now(did text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform from public.parked_drops where id=did and sender_id=auth.uid() and not released for update;
 if not found then raise exception 'Unavailable'; end if;
 perform public.deliver_drop(did);
end $$;
create or replace function public.oye_tick() returns void language plpgsql security definer set search_path='' as $$
declare d record;
begin
 perform public.close_rooms();
 for d in select p.id from public.parked_drops p join public.spaces s on s.id=p.space_id
 where not p.failed and not p.released and not s.dissolved and
 ((p.trigger_type='moment' and p.moment_label='recipient' and exists(select from public.moments t where t.sid=s.id and t.actor<>p.sender_id and t.sent>p.created_at and exists(select from public.space_members sm where sm.user_id=t.actor and sm.space_id=s.id))) or (p.trigger_type='scheduled' and p.scheduled_at<=now()) or
 (p.trigger_type='when_free' and exists(select from public.space_members m where m.space_id=s.id and m.user_id<>p.sender_id)
 and not exists(select from public.space_members m join public.profiles u on u.id=m.user_id
 where m.space_id=s.id and m.user_id<>p.sender_id and u.active_mode<>'open')))
 order by p.created_at limit 250 for update of p skip locked loop
 begin perform public.deliver_drop(d.id);
 exception when others then update public.parked_drops set failed=true where id=d.id;raise warning 'Park delivery failed [%]',sqlstate; end;
 end loop;
end $$;
revoke execute on function public.oye_tick from public,anon,authenticated;
create or replace function public.advance_modes() returns void language plpgsql security definer set search_path='' as $$
declare w public.mode_windows;
begin
 for w in select * from public.mode_windows where (not activated and starts<=now()) or ends<=now() for update skip locked loop
 if w.ends<=now() then
 if w.activated then update public.profiles set active_mode='open' where id=w.user_id and active_mode=w.mode; end if;
 if w.repeat_days is null then delete from public.mode_windows where user_id=w.user_id;
 else update public.mode_windows set activated=false,starts=starts+w.repeat_days*interval '1 day',ends=ends+w.repeat_days*interval '1 day' where user_id=w.user_id;end if;
 else
 update public.profiles set active_mode=w.mode where id=w.user_id;
 update public.mode_windows set activated=true where user_id=w.user_id;
 end if;
 end loop;
end $$;
revoke all on function public.advance_modes from public,anon,authenticated;
create table public.group_calls(id uuid default gen_random_uuid() primary key,space_id text not null references public.spaces on delete cascade,host uuid default auth.uid() references public.profiles on delete cascade,video boolean default true,created_at timestamptz default now(),ended_at timestamptz);
alter table public.group_calls enable row level security;
revoke all on public.group_calls from public,anon,authenticated;
grant select,insert(space_id,video),update(ended_at) on public.group_calls to authenticated;
create unique index one_room on public.group_calls(space_id) where ended_at is null;
create policy group_read on public.group_calls for select using(public.is_space_member(space_id));
create policy group_start on public.group_calls for insert with check(host=auth.uid() and exists(select from public.spaces s where s.id=space_id and kind<>'direct' and not dissolved and (expires_at is null or expires_at>now())));
create policy group_end on public.group_calls for update using(host=auth.uid() and public.is_space_member(space_id) and ended_at is null) with check(ended_at is not null);
alter publication supabase_realtime add table public.group_calls;
create function public.group_access(cid uuid) returns text language sql stable security definer set search_path='' as $$
 select c.id::text from public.group_calls c join public.spaces s on s.id=c.space_id where c.id=cid and c.ended_at is null and c.created_at>now()-interval '8 hours' and public.is_space_member(s.id) and not public.forbidden(s.id,auth.uid()) and not s.dissolved and (s.expires_at is null or s.expires_at>now())
$$;
create function public.housekeeping() returns void language plpgsql security definer set search_path='' as $$
begin
 update public.group_calls set ended_at=now() where ended_at is null and created_at<now()-interval '8 hours';
 delete from public.moments where sent<now()-interval '1 day';
end $$;
revoke all on function public.housekeeping from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
