begin;
grant update(trigger_type) on public.parked_drops to authenticated;
create function public.cancelled_media() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if not old.released and jsonb_typeof(old.sealed_payload->'attachments')='array' then
 insert into public.media_cleanup(bucket,path)
 select item->>'storageBucket',item->>'storagePath' from jsonb_array_elements(old.sealed_payload->'attachments') item
 where item->>'storageBucket' in('oye-media','oye-voice') and split_part(item->>'storagePath','/',1)=old.sender_id::text and item->>'storagePath' ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
 on conflict do nothing;
 end if;
 return old;
end $$;
create trigger cancelled_media after delete on public.parked_drops for each row execute function public.cancelled_media();
alter table public.devices add column label text check(length(label)<=48),add column client text check(length(client)<=64),add column last_seen timestamptz;
create function public.device_seen(key_id text,agent text,nickname text default null) returns void language sql security definer set search_path='' as $$
 update public.devices set last_seen=now(),client=left(agent,64),label=coalesce(nullif(trim(nickname),''),label) where fp=key_id and owner=auth.uid() and status<>'revoked'
$$;
create table public.contact_requests(sender uuid references public.profiles on delete cascade,recipient uuid references public.profiles on delete cascade,created_at timestamptz default now(),primary key(sender,recipient),check(sender<>recipient));
alter table public.contact_requests enable row level security;
revoke all on public.contact_requests from public,anon,authenticated;
grant select on public.contact_requests to authenticated;
create policy request_parties on public.contact_requests for select using(auth.uid() in(sender,recipient));
create function public.contact_action(other_id uuid,act text) returns void language plpgsql security definer set search_path='' as $$
declare u uuid=auth.uid();
begin
 if u is null or u=other_id then raise exception 'Unavailable';end if;
 perform pg_advisory_xact_lock(hashtextextended(least(u,other_id)::text||greatest(u,other_id)::text,5));
 if act='cancel' then delete from public.contact_requests where sender=u and recipient=other_id;return;end if;
 if act='reject' then delete from public.contact_requests where sender=other_id and recipient=u;return;end if;
 if not exists(select from public.spaces s join public.space_members a on a.space_id=s.id join public.space_members b on b.space_id=s.id where s.kind='direct' and a.user_id=u and b.user_id=other_id)
 or exists(select from public.contacts where blocked and owner in(u,other_id) and peer in(u,other_id)) then raise exception 'Unavailable';end if;
 if act='send' then
 perform public.take_quota('requests'||u,12,3600);
 if exists(select from public.contact_requests where sender=other_id and recipient=u) then raise exception 'Check inbox';end if;
 insert into public.contact_requests(sender,recipient)values(u,other_id) on conflict do nothing;
 elsif act='accept' then
 delete from public.contact_requests where sender=other_id and recipient=u;
 if not found then raise exception 'No invitation';end if;
 insert into public.contacts(owner,peer)values(u,other_id),(other_id,u) on conflict do nothing;
 else raise exception 'Invalid action';end if;
end $$;
create function public.clear_blocked_requests() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.blocked then delete from public.contact_requests where sender in(new.owner,new.peer) and recipient in(new.owner,new.peer);end if;
 return new;
end $$;
create trigger clear_requests after insert or update of blocked on public.contacts for each row execute function public.clear_blocked_requests();
revoke all on function public.contact_action,public.device_seen from public,anon;
grant execute on function public.contact_action,public.device_seen to authenticated;
alter publication supabase_realtime add table public.contact_requests;
alter table public.message_flags add column private_topic text check(length(private_topic)<=65536);
alter publication supabase_realtime add table public.message_flags;
alter table public.group_calls add column host_seen timestamptz not null default now();
create function public.group_heartbeat(cid uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if public.group_access(cid) is null then return false;end if;
 update public.group_calls set host_seen=now() where id=cid and host=auth.uid() and ended_at is null;
 return true;
end $$;
revoke all on function public.group_heartbeat from public,anon;
grant execute on function public.group_heartbeat to authenticated;
create function public.reconcile_group(cid uuid) returns uuid[] language plpgsql security definer set search_path='' as $$
declare c public.group_calls;
begin
 select * into c from public.group_calls where id=cid for update;
 if not found or c.ended_at is not null then return '{}';end if;
 if c.host_seen<now()-interval '3 minutes' or c.created_at<now()-interval '8 hours' or not exists(select from public.spaces s join public.space_members m on m.space_id=s.id where s.id=c.space_id and m.user_id=c.host and not s.dissolved and (s.expires_at is null or s.expires_at>now())) then
 update public.group_calls set ended_at=now() where id=cid;
 return '{}';
 end if;
 return array(select m.user_id from public.space_members m where m.space_id=c.space_id and not public.forbidden(c.space_id,m.user_id));
end $$;
revoke all on function public.reconcile_group from public,anon,authenticated;
grant execute on function public.reconcile_group to service_role;
alter publication supabase_realtime add table public.devices;
grant select(id) on public.group_calls to service_role;
create function public.close_idle_groups() returns void language sql security definer set search_path='' as $$
 update public.group_calls set ended_at=now() where ended_at is null and host_seen<now()-interval '3 minutes'
$$;
revoke all on function public.close_idle_groups from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
