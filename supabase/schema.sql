-- ============================================================================
-- OYE v1.0.3 Production — Hardened Supabase PostgreSQL Schema
-- Separates Public Messenger data from Site Admin configuration.
-- Zero-surveillance design: no last_seen, no online_status, no typing tables.
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. User Profiles (with RBAC role: 'user' | 'admin')
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  handle text unique not null,
  avatar_color text not null default '#B85C32',
  role text not null default 'user' check (role in ('user', 'admin')),
  active_mode text not null default 'open',
  driving_rules jsonb not null default '{"scope":"all","autoBluetooth":true,"smartFilter":true,"voiceLoop":true}'::jsonb,
  prefs jsonb not null default '{"palette":"obsidian","scheme":"dark","grain":true,"tactileAudio":true}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists role text not null default 'user';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'profiles_role_check'
  ) then
    alter table public.profiles
      add constraint profiles_role_check check (role in ('user', 'admin'));
  end if;
end;
$$;

create index if not exists idx_profiles_handle_lower on public.profiles (lower(handle));
create index if not exists idx_profiles_name_lower on public.profiles (lower(display_name));

-- 2. Site Settings (Managed exclusively via /admin.html; read by public messenger)
create table if not exists public.site_settings (
  id text primary key default 'default' check (id = 'default'),
  site_name text not null default 'OYE',
  tagline text not null default 'Whispers by default. Speaks when it matters.',
  maintenance_mode boolean not null default false,
  maintenance_message text not null default 'OYE is undergoing brief scheduled maintenance. Please check back shortly.',
  allow_signups boolean not null default true,
  default_palette text not null default 'obsidian',
  default_scheme text not null default 'dark' check (default_scheme in ('dark', 'light')),
  default_auto_compress int not null default 14,
  max_upload_mb int not null default 25,
  summary_endpoint text not null default '',
  push_enabled boolean not null default false,
  mobile_app_id text not null default 'com.oye.messenger',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);

insert into public.site_settings (id)
values ('default')
on conflict (id) do nothing;

-- 3. Spaces (Direct 1-on-1, Permanent Circles, Finite Rooms)
create table if not exists public.spaces (
  id text primary key,
  kind text not null check (kind in ('direct', 'circle', 'finite')),
  name text not null,
  goal text,
  invite_code text unique,
  expires_at timestamptz,
  dissolved boolean not null default false,
  receipt_json jsonb,
  auto_compress_threshold int not null default 14,
  dormant_after_days int not null default 14,
  last_activity_at timestamptz not null default now(),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 4. Space Members
create table if not exists public.space_members (
  space_id text not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  pinned boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (space_id, user_id)
);

create index if not exists idx_space_members_user on public.space_members (user_id);

-- 5. Blur Ribbons (Adaptive-Length Persistent Summaries)
create table if not exists public.blur_ribbons (
  id text primary key,
  space_id text not null references public.spaces(id) on delete cascade,
  title text not null,
  message_count int not null default 0,
  summary_json jsonb not null default '{"overview":"","points":[],"participants":[],"provider":"on-device"}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 6. Messages (Intentional Two Ticks, Vanish Ink, OYE Priority, Media/Voice)
create table if not exists public.messages (
  id text primary key,
  space_id text not null references public.spaces(id) on delete cascade,
  sender_id text not null,
  sender_name text not null,
  body text not null default '',
  msg_type text not null default 'text' check (msg_type in ('text', 'voice', 'media')),
  voice_url text,
  voice_storage_path text,
  voice_duration_sec int,
  transcript text,
  attachments jsonb not null default '[]'::jsonb,
  stamped boolean not null default false,
  stamped_at timestamptz,
  priority text not null default 'normal' check (priority in ('normal', 'oye')),
  ribbon_id text references public.blur_ribbons(id) on delete set null,
  ink_mode text check (ink_mode in ('after_stamp', 'duration')),
  ink_label text,
  ink_duration_ms bigint,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_space_created on public.messages(space_id, created_at asc);
create index if not exists idx_messages_expires_at on public.messages(expires_at) where expires_at is not null;
create index if not exists idx_messages_ribbon on public.messages(ribbon_id) where ribbon_id is not null;

-- 7. Inline Fold-Threads
create table if not exists public.message_threads (
  id text primary key,
  space_id text not null references public.spaces(id) on delete cascade,
  message_id text not null references public.messages(id) on delete cascade,
  sender_id text not null,
  sender_name text not null,
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_threads_message on public.message_threads(message_id, created_at asc);

-- 8. Parked Quiet Drops
create table if not exists public.parked_drops (
  id text primary key,
  space_id text not null references public.spaces(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  trigger_type text not null check (trigger_type in ('when_free', 'scheduled', 'moment')),
  scheduled_at timestamptz,
  moment_label text,
  sealed_payload jsonb not null,
  released boolean not null default false,
  created_at timestamptz not null default now()
);

-- 9. Custom OYE Modes
create table if not exists public.custom_modes (
  id text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  glyph text not null,
  description text,
  auto_tts boolean not null default false,
  batch_digest boolean not null default true,
  desaturate boolean not null default false,
  allow_latch boolean not null default true,
  created_at timestamptz not null default now()
);

-- 10. Mobile & Web Push Device Tokens
create table if not exists public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  platform text not null check (platform in ('web', 'android', 'ios')),
  token text not null,
  updated_at timestamptz not null default now(),
  unique (user_id, token)
);

-- ============================================================================
-- TRIGGERS
-- ============================================================================

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_handle text;
  v_color text;
begin
  v_name := coalesce(
    nullif(trim(new.raw_user_meta_data->>'display_name'), ''),
    split_part(coalesce(new.email, 'user'), '@', 1)
  );
  v_handle := coalesce(
    nullif(trim(new.raw_user_meta_data->>'handle'), ''),
    '@' || regexp_replace(lower(split_part(coalesce(new.email, 'oye'), '@', 1)), '[^a-z0-9_]', '', 'g')
      || '_' || substr(replace(new.id::text, '-', ''), 1, 4)
  );
  if left(v_handle, 1) <> '@' then
    v_handle := '@' || v_handle;
  end if;
  v_color := coalesce(nullif(trim(new.raw_user_meta_data->>'avatar_color'), ''), '#B85C32');

  if exists (select 1 from public.profiles where lower(handle) = lower(v_handle)) then
    v_handle := v_handle || '_' || substr(replace(new.id::text, '-', ''), 1, 4);
  end if;

  insert into public.profiles (id, display_name, handle, avatar_color, role)
  values (new.id, v_name, v_handle, v_color, 'user')
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

create or replace function public.touch_space_activity()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.spaces
     set last_activity_at = greatest(last_activity_at, new.created_at)
   where id = new.space_id;
  return new;
end;
$$;

drop trigger if exists trg_messages_touch_space on public.messages;
create trigger trg_messages_touch_space
after insert on public.messages
for each row execute function public.touch_space_activity();

create or replace function public.purge_expired_inked_messages()
returns int language plpgsql security definer set search_path = public as $$
declare
  deleted_count int;
begin
  delete from public.messages
   where expires_at is not null
     and expires_at <= now();
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

-- ============================================================================
-- PUBLIC MESSENGER RPCS (AUTHENTICATED ONLY)
-- ============================================================================

create or replace function public.search_profiles(p_query text)
returns table (
  id uuid,
  display_name text,
  handle text,
  avatar_color text
) language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.handle, p.avatar_color
    from public.profiles p
   where auth.uid() is not null
     and p.id <> auth.uid()
     and (
       lower(p.handle) like '%' || lower(trim(coalesce(p_query, ''))) || '%'
       or lower(p.display_name) like '%' || lower(trim(coalesce(p_query, ''))) || '%'
     )
   order by p.display_name asc
   limit 20;
$$;

create or replace function public.create_direct_space(p_other_user_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_existing_id text;
  v_new_id text;
  v_other_name text;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  if p_other_user_id = v_me then raise exception 'Cannot create direct chat with yourself'; end if;

  select s.id into v_existing_id
    from public.spaces s
    join public.space_members m1 on m1.space_id = s.id and m1.user_id = v_me
    join public.space_members m2 on m2.space_id = s.id and m2.user_id = p_other_user_id
   where s.kind = 'direct'
   limit 1;

  if v_existing_id is not null then
    return v_existing_id;
  end if;

  select display_name into v_other_name from public.profiles where id = p_other_user_id;
  v_new_id := 'dm_' || replace(gen_random_uuid()::text, '-', '');

  insert into public.spaces (id, kind, name, created_by)
  values (v_new_id, 'direct', coalesce(v_other_name, 'Direct'), v_me);

  insert into public.space_members (space_id, user_id, role)
  values
    (v_new_id, v_me, 'owner'),
    (v_new_id, p_other_user_id, 'member')
  on conflict do nothing;

  return v_new_id;
end;
$$;

create or replace function public.create_group_space(
  p_kind text,
  p_name text,
  p_goal text default null,
  p_member_ids uuid[] default '{}',
  p_duration_hours int default 72
)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_new_id text;
  v_invite text;
  v_exp timestamptz;
  v_uid uuid;
  v_thresh int;
begin
  if v_me is null then raise exception 'Authentication required'; end if;
  if p_kind not in ('circle', 'finite') then raise exception 'Invalid group space kind'; end if;

  select coalesce(default_auto_compress, 14) into v_thresh from public.site_settings where id = 'default';
  v_new_id := p_kind || '_' || replace(gen_random_uuid()::text, '-', '');

  if p_kind = 'finite' then
    v_invite := regexp_replace(lower(trim(p_name)), '[^a-z0-9]+', '-', 'g');
    v_invite := left(trim(both '-' from v_invite), 18) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    v_exp := now() + make_interval(hours => greatest(1, coalesce(p_duration_hours, 72)));
  end if;

  insert into public.spaces (id, kind, name, goal, invite_code, expires_at, auto_compress_threshold, created_by)
  values (v_new_id, p_kind, trim(p_name), nullif(trim(coalesce(p_goal, '')), ''), v_invite, v_exp, coalesce(v_thresh, 14), v_me);

  insert into public.space_members (space_id, user_id, role)
  values (v_new_id, v_me, 'owner')
  on conflict do nothing;

  foreach v_uid in array coalesce(p_member_ids, '{}') loop
    if v_uid is not null and v_uid <> v_me then
      insert into public.space_members (space_id, user_id, role)
      values (v_new_id, v_uid, 'member')
      on conflict do nothing;
    end if;
  end loop;

  return v_new_id;
end;
$$;

create or replace function public.join_finite_room(p_invite_code text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_space_id text;
begin
  if v_me is null then raise exception 'Authentication required'; end if;

  select id into v_space_id
    from public.spaces
   where kind = 'finite'
     and invite_code = trim(p_invite_code)
   limit 1;

  if v_space_id is null then
    raise exception 'Finite Room not found for that invite code';
  end if;

  insert into public.space_members (space_id, user_id, role)
  values (v_space_id, v_me, 'member')
  on conflict do nothing;

  return v_space_id;
end;
$$;

-- ============================================================================
-- ADMIN-ONLY SITE MANAGEMENT RPCS (ZERO PRIVATE MESSAGE ACCESS)
-- Note: Initial admin is promoted directly in Supabase SQL Editor — never via
-- an exposed public API function.
-- ============================================================================

drop function if exists public.claim_initial_admin();

create or replace function public.is_site_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
     where id = auth.uid()
       and role = 'admin'
  );
$$;

create or replace function public.has_any_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where role = 'admin');
$$;

create or replace function public.admin_get_site_stats()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_site_admin() then
    raise exception 'Admin access required';
  end if;

  return jsonb_build_object(
    'total_users', (select count(*) from public.profiles),
    'total_admins', (select count(*) from public.profiles where role = 'admin'),
    'total_spaces', (select count(*) from public.spaces),
    'direct_spaces', (select count(*) from public.spaces where kind = 'direct'),
    'circle_spaces', (select count(*) from public.spaces where kind = 'circle'),
    'active_finite_rooms', (select count(*) from public.spaces where kind = 'finite' and dissolved = false),
    'dissolved_finite_rooms', (select count(*) from public.spaces where kind = 'finite' and dissolved = true),
    'total_ribbons', (select count(*) from public.blur_ribbons),
    'active_vanish_ink', (select count(*) from public.messages where expires_at is not null and expires_at > now()),
    'expired_vanish_ink', (select count(*) from public.messages where expires_at is not null and expires_at <= now()),
    'registered_devices', (select count(*) from public.device_tokens)
  );
end;
$$;

-- Account directory for Site Admins only (safely joins auth.users email without
-- ever storing emails or password hashes in public.profiles)
drop function if exists public.admin_list_accounts();
create or replace function public.admin_list_accounts()
returns table (
  id uuid,
  email text,
  display_name text,
  handle text,
  avatar_color text,
  role text,
  created_at timestamptz
) language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.is_site_admin() then
    raise exception 'Admin access required';
  end if;

  return query
    select p.id, u.email::text, p.display_name, p.handle, p.avatar_color, p.role, p.created_at
      from public.profiles p
      left join auth.users u on u.id = p.id
     order by (p.role = 'admin') desc, p.created_at desc
     limit 200;
end;
$$;

create or replace function public.admin_set_user_role(p_user_id uuid, p_role text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_admin_count int;
begin
  if not public.is_site_admin() then
    raise exception 'Admin access required';
  end if;
  if p_role not in ('user', 'admin') then
    raise exception 'Invalid role';
  end if;
  if p_role = 'user' then
    select count(*) into v_admin_count from public.profiles where role = 'admin';
    if v_admin_count <= 1 and exists (select 1 from public.profiles where id = p_user_id and role = 'admin') then
      raise exception 'Cannot demote the last remaining site admin';
    end if;
  end if;

  update public.profiles set role = p_role where id = p_user_id;
  return true;
end;
$$;

create or replace function public.admin_purge_expired_ink()
returns int language plpgsql security definer set search_path = public as $$
begin
  if not public.is_site_admin() then
    raise exception 'Admin access required';
  end if;
  return public.purge_expired_inked_messages();
end;
$$;

-- ============================================================================
-- EXPLICIT LEAST-PRIVILEGE FUNCTION GRANTS
-- ============================================================================
revoke all on function public.purge_expired_inked_messages() from public, anon, authenticated;
revoke all on function public.search_profiles(text) from public, anon;
revoke all on function public.create_direct_space(uuid) from public, anon;
revoke all on function public.create_group_space(text, text, text, uuid[], int) from public, anon;
revoke all on function public.join_finite_room(text) from public, anon;
revoke all on function public.admin_get_site_stats() from public, anon;
revoke all on function public.admin_list_accounts() from public, anon;
revoke all on function public.admin_set_user_role(uuid, text) from public, anon;
revoke all on function public.admin_purge_expired_ink() from public, anon;

grant execute on function public.has_any_admin() to anon, authenticated;
grant execute on function
  public.search_profiles(text),
  public.create_direct_space(uuid),
  public.create_group_space(text, text, text, uuid[], int),
  public.join_finite_room(text),
  public.admin_get_site_stats(),
  public.admin_list_accounts(),
  public.admin_set_user_role(uuid, text),
  public.admin_purge_expired_ink()
to authenticated;

-- ============================================================================
-- REALTIME REPLICATION & SCHEMA RELOAD
-- ============================================================================
alter table public.messages replica identity full;
alter table public.blur_ribbons replica identity full;
alter table public.message_threads replica identity full;
alter table public.spaces replica identity full;
alter table public.space_members replica identity full;
alter table public.site_settings replica identity full;

do $$
declare
  tbl text;
begin
  foreach tbl in array array['messages', 'blur_ribbons', 'message_threads', 'spaces', 'space_members', 'site_settings'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = tbl
    ) then
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
