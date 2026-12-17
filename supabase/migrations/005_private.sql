begin;
create table public.devices(fp text primary key check(fp ~ '^[a-f0-9]{64}$'),owner uuid references public.profiles on delete cascade not null,armour text not null check(length(armour)<8192),status text check(status in ('pending','active','revoked')) not null,registered timestamptz default now());
alter table public.devices enable row level security;
revoke all on public.devices from public,anon,authenticated;
grant select on public.devices to authenticated;
create policy own_device on public.devices for select using(owner=auth.uid());
create function public.register_device(fp text,armour text) returns text language plpgsql security definer set search_path='' as $$
declare u uuid=auth.uid(); s text;
begin
 if u is null then raise exception 'Sign in required';end if;
 perform pg_advisory_xact_lock(hashtextextended(u::text,2));
 select status into s from public.devices d where d.fp=$1 and d.owner=u;
 if found then return s; end if;
 perform public.take_quota('register'||u,10,3600);
 s=case when exists(select from public.devices where owner=u) then 'pending' else 'active' end;
 insert into public.devices(fp,owner,armour,status)values($1,u,$2,s);
 return s;
end $$;
create function public.device_status(target text,approve boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,2));
 if not approve and (select count(*) from public.devices where owner=auth.uid() and status='active')<=1 and exists(select from public.devices where fp=target and status='active') then raise exception 'Approve a replacement first'; end if;
 update public.devices set status=case when approve then 'active' else 'revoked' end where owner=auth.uid() and fp=target and status<>'revoked' and (not approve or status='pending');
 if not found then raise exception 'Unavailable';end if;
end $$;
create function public.space_devices(sid text) returns table(owner uuid,fp text,armour text,status text) language sql stable security definer set search_path='' as $$
 select m.user_id,d.fp,d.armour,d.status from public.space_members m left join public.devices d on d.owner=m.user_id and d.status<>'pending'
 where m.space_id=sid and public.is_space_member(sid)
$$;
create table public.contacts(owner uuid references public.profiles on delete cascade default auth.uid(),peer uuid references public.profiles on delete cascade,blocked boolean not null default false,primary key(owner,peer),check(owner<>peer));
create table public.reports(id uuid default gen_random_uuid() primary key, reporter uuid default auth.uid() references public.profiles on delete set null,subject uuid not null,evidence text check(length(evidence) between 1 and 4096),created_at timestamptz default now());
create table public.message_flags(owner uuid default auth.uid() references public.profiles on delete cascade,mid text references public.messages on delete cascade,hidden boolean default false,reaction text check(reaction in ('👍','❤','🙏','😂')),primary key(owner,mid));
alter table public.contacts enable row level security;
alter table public.reports enable row level security;
alter table public.message_flags enable row level security;
revoke all on public.contacts,public.reports,public.message_flags from public,anon,authenticated;
grant select,insert,update,delete on public.contacts,public.message_flags to authenticated;
grant insert(subject,evidence) on public.reports to authenticated;
create policy mine on public.contacts for all using(owner=auth.uid()) with check(owner=auth.uid());
create policy abuse on public.reports for insert with check(reporter=auth.uid() and reporter<>subject);
create policy personal on public.message_flags for all using(owner=auth.uid()) with check(owner=auth.uid() and exists(select from public.messages where id=mid));
create function public.reactions(sid text) returns table(mid text,reaction text,amount bigint) language sql stable security definer set search_path='' as $$
 select f.mid,f.reaction,count(*) from public.message_flags f join public.messages m on m.id=f.mid where m.space_id=sid and public.is_space_member(sid) and f.reaction is not null group by 1,2
$$;
create function public.forbidden(sid text,sender uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.space_members m join public.contacts c on ((m.user_id=c.owner and c.peer=sender) or (m.user_id=c.peer and c.owner=sender)) where c.blocked and m.space_id=sid)
$$;
revoke execute on function public.forbidden from public,anon,authenticated;
create function public.guard_call() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(least(new.caller,new.callee)::text,3));
 perform pg_advisory_xact_lock(hashtextextended(greatest(new.caller,new.callee)::text,3));
 if public.forbidden(new.space_id,new.caller) or exists(select from public.calls c where (c.caller in(new.caller,new.callee) or c.callee in(new.caller,new.callee)) and (c.state='accepted' or c.state='ringing' and c.created_at>now()-interval '1 minute')) then raise exception 'Busy or unavailable';end if;
 return new;
end $$;
create trigger guard_dial before insert on public.calls for each row execute function public.guard_call();
create function public.check_box(sid text,sender uuid,body text) returns void language plpgsql security definer set search_path='' as $$
declare j jsonb=body::jsonb; expected jsonb;
begin
 if body is null or length(body)>262144 or j->>'v' is distinct from '1' or coalesce(j->>'box','') not like '-----BEGIN PGP MESSAGE-----%' or public.forbidden(sid,sender) then raise exception 'Encrypted send unavailable';end if;
 if not exists(select from public.devices where fp=j->>'fp' and owner=sender and status='active') then raise exception 'Device unavailable'; end if;
 select jsonb_agg(d.fp order by d.fp) into expected from public.space_members m left join public.devices d on d.owner=m.user_id and d.status='active' where m.space_id=sid;
 if expected is null or expected @> '[null]' or expected is distinct from j->'audience' then raise exception 'Refresh device identities';end if;
end $$;
revoke execute on function public.check_box from public,anon,authenticated;
alter table public.messages add column cipher_version int not null default 0;
alter table public.message_threads add column cipher_version int not null default 0;
alter table public.parked_drops add column failed boolean not null default false;
create function public.enforce_crypto() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='parked_drops' then
 perform public.check_box(new.space_id,new.sender_id,new.sealed_payload->>'text');
 new.failed=false;
 elsif tg_table_name='blur_ribbons' then
 perform public.check_box(new.space_id,auth.uid(),new.summary_json->>'cipher');
 new.title='Blur Ribbon';
 else
 perform public.check_box(new.space_id,new.sender_id::uuid,new.body);
 new.cipher_version=1;
 if tg_table_name='messages' then
 new.transcript=null;new.voice_url=null;new.voice_duration_sec=null;
 if exists(select from jsonb_array_elements(new.attachments) a where a-'storageBucket'-'storagePath'<>'{}'::jsonb) then raise exception 'Private metadata required';end if;
 end if;
 end if;
 return new;
end $$;
create trigger secure_post before insert or update of body on public.messages for each row execute function public.enforce_crypto();
create trigger secure_thread before insert on public.message_threads for each row execute function public.enforce_crypto();
create trigger secure_drop before insert or update of sealed_payload on public.parked_drops for each row execute function public.enforce_crypto();
create trigger secure_summary before insert or update on public.blur_ribbons for each row execute function public.enforce_crypto();
alter table public.mode_windows add column repeat_days int check(repeat_days in(1,7));
alter table public.space_members add column ai_consent boolean not null default false,add column caught_up timestamptz default now(),add column delegated boolean not null default false;
grant update(ai_consent,caught_up) on public.space_members to authenticated;
create function public.ai_allowed(sid text) returns boolean language sql stable security definer set search_path='' as $$
 select public.is_space_member(sid) and not exists(select from public.space_members where space_id=sid and not ai_consent)
$$;
create or replace function public.search_profiles(p_query text) returns table(id uuid,display_name text,handle text,avatar_color text) language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or length(trim(p_query))<2 then return;end if;
 perform public.take_quota('lookup'||auth.uid(),80,3600);
 return query select p.id,p.display_name,p.handle,p.avatar_color from public.profiles p where lower(p.handle)='@'||lower(ltrim(trim(p_query),'@')) and p.id<>auth.uid() and not exists(select from public.contacts where owner=p.id and peer=auth.uid() and blocked) limit 1;
end $$;
drop policy profiles_select_authenticated on public.profiles;
create policy known_profiles on public.profiles for select using(id=auth.uid() or exists(select from public.space_members m where m.user_id=profiles.id and public.is_space_member(m.space_id)) or exists(select from public.contacts where owner=auth.uid() and peer=profiles.id));
commit;
