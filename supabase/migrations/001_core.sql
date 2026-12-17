begin;
-- Keep identity in Auth. Only the account owner can read private settings.
revoke select on public.profiles from public,anon,authenticated;
grant select(id,display_name,handle,avatar_color) on public.profiles to authenticated;
create function public.my_settings() returns jsonb language sql stable security definer set search_path='' as $$
 select to_jsonb(p) from public.profiles p where id=auth.uid()
$$;
alter table public.space_members add column muted boolean not null default false;
revoke update on public.space_members,public.spaces,public.messages from public,anon,authenticated;
grant update(pinned,muted) on public.space_members to authenticated;
drop policy members_update_self on public.space_members;
create policy member_preferences on public.space_members for update using(user_id=auth.uid()) with check(user_id=auth.uid());
drop policy messages_update_member on public.messages;
grant update(body) on public.messages to authenticated;
create policy edit_own on public.messages for update using(sender_id=auth.uid()::text and public.is_space_member(space_id) and not stamped and ribbon_id is null and (expires_at is null or expires_at>now()));
alter table public.messages add column acknowledged_by uuid[] not null default '{}', add column edited_at timestamptz;
create table public.acknowledgements(
 message_id text references public.messages on delete cascade,
 recipient uuid references public.profiles on delete cascade,
 at_time timestamptz default now(),primary key(message_id,recipient));
alter table public.acknowledgements enable row level security;
revoke all on public.acknowledgements from public,anon,authenticated;
create function public.stamp(mid text) returns public.messages language plpgsql security definer set search_path='' as $$
declare m public.messages;
begin
 select * into strict m from public.messages where id=mid and sender_id<>auth.uid()::text
 and public.is_space_member(space_id) and (expires_at is null or expires_at>now()) for update;
 insert into public.acknowledgements values(mid,auth.uid(),now()) on conflict do nothing;
 if found then
 update public.messages set stamped=true,stamped_at=coalesce(stamped_at,now()),acknowledged_by=array_append(acknowledged_by,auth.uid()),
 expires_at=case when ink_mode='after_stamp' then coalesce(expires_at,now()+coalesce(ink_duration_ms,12000)*interval '1 millisecond') else expires_at end
 where id=mid returning * into m;
 end if;
 return m;
end $$;

create table public.oye_limits(subject text,slot bigint,hits int,primary key(subject,slot));
alter table public.oye_limits enable row level security;
revoke all on public.oye_limits from public,anon,authenticated;
create function public.take_quota(k text,maximum int,seconds int) returns void language plpgsql security definer set search_path='' as $$
declare n int;
begin
 insert into public.oye_limits values(k,floor(extract(epoch from now())/seconds),1)
 on conflict(subject,slot) do update set hits=public.oye_limits.hits+1 returning hits into n;
 if n>maximum then raise exception 'Rate limit reached'; end if;
end $$;
revoke all on function public.take_quota from public,anon,authenticated;
create function public.find_contact(number_input text) returns table(id uuid,display_name text,handle text)
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or number_input !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Invalid request'; end if;
 perform public.take_quota('contact'||auth.uid(),20,3600);
 return query select p.id,p.display_name,p.handle from auth.users u join public.profiles p on p.id=u.id
 where u.phone_confirmed_at is not null and ltrim(u.phone,'+')=substr(number_input,2) and p.id<>auth.uid()
 and p.prefs->>'discoverable'='true' and exists(select from auth.users where auth.users.id=auth.uid() and phone_confirmed_at is not null);
end $$;
create function public.validate_post() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if length(new.body)>32000 then raise exception 'Message too long'; end if;
 if tg_op='UPDATE' then new.edited_at=now(); return new; end if;
 if not exists(select from public.spaces s join public.space_members sm on s.id=sm.space_id where s.id=new.space_id and sm.user_id::text=new.sender_id and not s.dissolved and (s.expires_at is null or s.expires_at>now())) then raise exception 'Closed or unavailable'; end if;
 select display_name into strict new.sender_name from public.profiles where id::text=new.sender_id;
 new.created_at=now();
 if tg_table_name='message_threads' then
 if not exists(select from public.messages m where m.id=new.message_id and m.space_id=new.space_id and m.ink_mode is null) then raise exception 'Invalid reply'; end if;
 return new;
 end if;
 if new.priority='oye' then perform public.take_quota('latch'||new.sender_id,3,900); end if;
 new.stamped=false; new.stamped_at=null; new.acknowledged_by='{}'; new.ribbon_id=null; new.edited_at=null; new.voice_url=null;
 if new.ink_mode is not null and coalesce(new.ink_duration_ms,0) not between 1000 and 31536000000 then raise exception 'Invalid duration'; end if;
 new.expires_at=case when new.ink_mode='duration' then now()+new.ink_duration_ms*interval '1 millisecond' end;
 if jsonb_typeof(new.attachments)<>'array' or jsonb_array_length(new.attachments)>32 or
 exists(select from jsonb_array_elements(new.attachments) a where coalesce(a->>'storageBucket','') not in ('oye-media','oye-voice') or split_part(coalesce(a->>'storagePath',''),'/',1)<>new.sender_id or a?'url')
 or (new.voice_storage_path is not null and split_part(new.voice_storage_path,'/',1)<>new.sender_id)
 then raise exception 'Invalid media reference'; end if;
 return new;
end $$;
create trigger validate_message before insert or update of body on public.messages for each row execute function public.validate_post();
create trigger validate_thread before insert on public.message_threads for each row execute function public.validate_post();

create function public.fold_messages(rid text, sid text, ids text[], heading text, summary jsonb) returns void language plpgsql security definer set search_path='' as $$
declare n int;
begin
 if not public.is_space_member(sid) or cardinality(ids)<2 or cardinality(ids)>500 then raise exception 'Invalid selection'; end if;
 insert into public.blur_ribbons(id,space_id,title,message_count,summary_json,created_by) values(rid,sid,heading,cardinality(ids),summary,auth.uid());
 update public.messages set ribbon_id=rid where space_id=sid and id=any(ids) and ribbon_id is null and not stamped and ink_mode is null;
 get diagnostics n=row_count;
 if n<>cardinality(ids) then raise exception 'Selection changed'; end if;
end $$;
revoke insert,update on public.blur_ribbons from public,anon,authenticated;
grant update(title,summary_json) on public.blur_ribbons to authenticated;

update storage.buckets set public=false,file_size_limit=26214400 where id in ('oye-media','oye-voice','oye-receipts');
drop policy oye_storage_read_auth on storage.objects;
drop policy oye_storage_insert_auth on storage.objects;
create policy upload_own on storage.objects for insert to authenticated with check(
 bucket_id in ('oye-media','oye-voice','oye-receipts') and split_part(name,'/',1)=auth.uid()::text);
create policy read_shared on storage.objects for select to authenticated using(
 bucket_id in ('oye-media','oye-voice','oye-receipts') and
 (owner=auth.uid() or exists(select from public.messages m where
 (objects.bucket_id='oye-voice' and m.voice_storage_path=objects.name) or
 m.attachments @> jsonb_build_array(jsonb_build_object('storagePath',objects.name,'storageBucket',objects.bucket_id)))));
commit;
