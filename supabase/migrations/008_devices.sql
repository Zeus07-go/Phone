begin;
revoke execute on function public.device_status from public,anon,authenticated;
create function public.signed_action(account uuid,actor text,target text,approve boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(account::text,2));
 if actor=target or not exists(select from public.devices where owner=account and fp=actor and status='active') then raise exception 'Device not authorized';end if;
 update public.devices set status=case when approve then 'active' else 'revoked' end where owner=account and fp=target and status<>'revoked' and (not approve or status='pending');
 if not found then raise exception 'Unavailable';end if;
end $$;
revoke all on function public.signed_action from public,anon,authenticated;
grant execute on function public.signed_action to service_role;
create table public.sent_ids(id text primary key,created_at timestamptz default now());
alter table public.sent_ids enable row level security;
revoke all on public.sent_ids from public,anon,authenticated;
create function public.reject_replay() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.sent_ids(id) values(new.id);
 return new;
end $$;
create trigger reject_replay before insert on public.messages for each row execute function public.reject_replay();
-- Privacy preserving catch-up and preferences. Roster can still see member roles.
create function public.my_spaces() returns setof public.space_members language sql stable security definer set search_path='' as $$
 select * from public.space_members where user_id=auth.uid()
$$;
revoke select on public.space_members from public,anon,authenticated;
grant select(user_id,space_id,role,delegated) on public.space_members to authenticated;
create function public.check_membership_change() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.space_members m join public.contacts c on (c.owner=new.user_id and c.peer=m.user_id or c.peer=new.user_id and c.owner=m.user_id) where m.space_id=new.space_id and c.blocked) then raise exception 'Member unavailable';end if;
 return new;
end $$;
create trigger block_invitations before insert on public.space_members for each row execute function public.check_membership_change();
commit;
