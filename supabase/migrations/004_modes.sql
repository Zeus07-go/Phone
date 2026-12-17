begin;
create table public.mode_windows(
 user_id uuid primary key references public.profiles on delete cascade,
 mode text not null, starts timestamptz not null, ends timestamptz not null check(ends>starts),
 activated boolean not null default false);
alter table public.mode_windows enable row level security;
revoke all on public.mode_windows from anon,public,authenticated;
grant select,delete,insert on public.mode_windows to authenticated;
create policy own_window on public.mode_windows using(user_id=auth.uid()) with check(user_id=auth.uid() and not activated and
 (mode in ('class','deep','driving') or exists(select from public.custom_modes where id=mode and user_id=auth.uid())));
create function public.advance_modes() returns void language plpgsql security definer set search_path='' as $$
declare w public.mode_windows;
begin
 for w in select * from public.mode_windows where (not activated and starts<=now()) or ends<=now() for update skip locked loop
 if w.ends<=now() then
 if w.activated then update public.profiles set active_mode='open' where id=w.user_id and active_mode=w.mode; end if;
 delete from public.mode_windows where user_id=w.user_id;
 else
 update public.profiles set active_mode=w.mode where id=w.user_id;
 update public.mode_windows set activated=true where user_id=w.user_id;
 end if;
 end loop;
end $$;
revoke all on function public.advance_modes from public,anon,authenticated;
-- Existing phone profiles keep their chosen names. Avoid deriving new names from phone identifiers.
create function public.fix_mobile_profile() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.phone is not null and new.phone<>'' and coalesce(new.email,'')='' and coalesce(new.raw_user_meta_data->>'display_name','')='' then
 update public.profiles set display_name='Member '||left(new.id::text,6),handle='@oye_'||left(new.id::text,8) where id=new.id;
 end if;return new;
end $$;
create trigger phone_profile after insert on auth.users for each row execute function public.fix_mobile_profile();
-- Restrict clients to immutable server-issued session roles.
revoke update on public.profiles from public,anon,authenticated;
grant update(display_name,handle,avatar_color,prefs,active_mode,driving_rules) on public.profiles to authenticated;
create function public.safe_profile() returns trigger language plpgsql set search_path='' as $$
begin
 if new.avatar_color !~ '^#[a-fA-F0-9]{6}$' then new.avatar_color='#B85C32';end if;
 if length(new.display_name)>120 or length(new.handle)>90 or jsonb_typeof(new.prefs)<>'object' or jsonb_typeof(new.driving_rules)<>'object' then raise exception 'Invalid profile';end if;
 return new;
end $$;
create trigger validate_profile before insert or update on public.profiles for each row execute function public.safe_profile();
commit;
