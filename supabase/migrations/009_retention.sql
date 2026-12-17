begin;
alter table public.messages drop constraint messages_ink_mode_check;
alter table public.messages add constraint messages_ink_mode_check check(ink_mode in ('after_stamp','duration','room'));
create function public.retention_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.ink_mode='room' and not exists(select from public.spaces where id=new.space_id and kind='finite') then raise exception 'Finite room required'; end if;
 if new.stamped and new.ink_mode='duration' then new.expires_at=null; end if;
 return new;
end $$;
create trigger zz_retention before insert or update of stamped on public.messages for each row execute function public.retention_guard();
create table public.media_cleanup(bucket text, path text, queued timestamptz default now(),primary key(bucket,path));
alter table public.media_cleanup enable row level security;
revoke all on public.media_cleanup from public,authenticated,anon;
grant select,delete on public.media_cleanup to service_role;
create function public.expired_resources() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.cipher_version=1 then
 delete from public.parked_drops where released and id=old.id and sender_id::text=old.sender_id and space_id=old.space_id;
 insert into public.media_cleanup(bucket,path)
 select t.b,t.p from (
 select a->>'storageBucket' b,a->>'storagePath' p from jsonb_array_elements(old.attachments) a
 union select 'oye-voice',old.voice_storage_path
 ) t where t.b in ('oye-voice','oye-media') and split_part(t.p,'/',1)=old.sender_id and t.p ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}$'
 on conflict do nothing;
 end if;
 return old;
end $$;
create trigger expired_resources after delete on public.messages for each row execute function public.expired_resources();
create function public.cleanup_batch() returns setof public.media_cleanup language sql security definer set search_path='' as $$
 select c.* from public.media_cleanup c where not exists(
 select from public.messages m where m.voice_storage_path=c.path or m.attachments @> jsonb_build_array(jsonb_build_object('storagePath',c.path)))
 and not exists(select from public.parked_drops d where not released and d.sealed_payload->'attachments' @> jsonb_build_array(jsonb_build_object('storagePath',c.path)))
 order by queued limit 50
$$;
revoke all on function public.cleanup_batch from public,anon,authenticated;
grant execute on function public.cleanup_batch to service_role;
create or replace function public.purge_expired_inked_messages() returns int language plpgsql security definer set search_path='' as $$
declare n int;
begin
 delete from public.messages m where (expires_at<=now() and not (stamped and ink_mode='duration'))
 or (ink_mode='room' and exists(select from public.spaces where id=m.space_id and dissolved));
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function public.purge_expired_inked_messages from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
