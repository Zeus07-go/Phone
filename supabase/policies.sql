-- ============================================================================
-- OYE v1.0.3 Production — Hardened Row-Level Security (RLS) Policies
-- Strict boundaries:
--   - Public login & messaging work smoothly for authenticated members.
--   - Users cannot self-join private spaces, scrape finite room codes, spoof
--     sender IDs, delete others' active messages, or escalate their own role.
--   - Site Admins manage site_settings & roles ONLY; private messages stay
--     strictly member-only.
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.site_settings enable row level security;
alter table public.spaces enable row level security;
alter table public.space_members enable row level security;
alter table public.blur_ribbons enable row level security;
alter table public.messages enable row level security;
alter table public.message_threads enable row level security;
alter table public.parked_drops enable row level security;
alter table public.custom_modes enable row level security;
alter table public.device_tokens enable row level security;

create or replace function public.is_space_member(target_space_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.space_members
     where space_id = target_space_id
       and user_id = auth.uid()
  );
$$;

create or replace function public.current_user_role()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.profiles where id = auth.uid()), 'user');
$$;

-- Site Settings: readable by everyone; writable by site admins ONLY
drop policy if exists "site_settings_public_read" on public.site_settings;
drop policy if exists "site_settings_admin_update" on public.site_settings;
drop policy if exists "site_settings_admin_insert" on public.site_settings;

create policy "site_settings_public_read" on public.site_settings
  for select using (true);
create policy "site_settings_admin_update" on public.site_settings
  for update using (public.is_site_admin())
  with check (public.is_site_admin());
create policy "site_settings_admin_insert" on public.site_settings
  for insert with check (public.is_site_admin());

-- Profiles: authenticated users can read profiles and edit their own, NEVER escalate role
drop policy if exists "profiles_select_authenticated" on public.profiles;
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;

create policy "profiles_select_authenticated" on public.profiles
  for select using (auth.role() = 'authenticated');
create policy "profiles_insert_own" on public.profiles
  for insert with check (id = auth.uid() and role = 'user');
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid())
  with check (id = auth.uid() and role = public.current_user_role());

-- Spaces: strictly member-only (creation & invite joins go through RPCs)
drop policy if exists "spaces_select_member" on public.spaces;
drop policy if exists "spaces_insert_authenticated" on public.spaces;
drop policy if exists "spaces_update_member" on public.spaces;

create policy "spaces_select_member" on public.spaces
  for select using (public.is_space_member(id));
create policy "spaces_update_member" on public.spaces
  for update using (public.is_space_member(id));

-- Space Members: no direct INSERT (blocks self-joining private chats)
drop policy if exists "members_select_same_space" on public.space_members;
drop policy if exists "members_insert_self" on public.space_members;
drop policy if exists "members_update_self" on public.space_members;

create policy "members_select_same_space" on public.space_members
  for select using (user_id = auth.uid() or public.is_space_member(space_id));
create policy "members_update_self" on public.space_members
  for update using (user_id = auth.uid());

-- Messages: strictly member-only, no sender spoofing on insert, safe deletes
drop policy if exists "messages_select_member" on public.messages;
drop policy if exists "messages_insert_member" on public.messages;
drop policy if exists "messages_update_member" on public.messages;
drop policy if exists "messages_delete_member" on public.messages;

create policy "messages_select_member" on public.messages
  for select using (
    public.is_space_member(space_id)
    and (expires_at is null or expires_at > now())
  );
create policy "messages_insert_member" on public.messages
  for insert with check (
    public.is_space_member(space_id)
    and sender_id = auth.uid()::text
  );
create policy "messages_update_member" on public.messages
  for update using (public.is_space_member(space_id));
create policy "messages_delete_member" on public.messages
  for delete using (
    public.is_space_member(space_id)
    and (
      sender_id = auth.uid()::text
      or (expires_at is not null and expires_at <= now())
    )
  );

-- Blur Ribbons
drop policy if exists "ribbons_all_member" on public.blur_ribbons;
create policy "ribbons_all_member" on public.blur_ribbons
  for all using (public.is_space_member(space_id))
  with check (public.is_space_member(space_id));

-- Inline Fold-Threads (enforces sender_id = auth.uid()::text)
drop policy if exists "threads_all_member" on public.message_threads;
drop policy if exists "threads_select_member" on public.message_threads;
drop policy if exists "threads_insert_member" on public.message_threads;
drop policy if exists "threads_delete_own" on public.message_threads;

create policy "threads_select_member" on public.message_threads
  for select using (public.is_space_member(space_id));
create policy "threads_insert_member" on public.message_threads
  for insert with check (
    public.is_space_member(space_id)
    and sender_id = auth.uid()::text
  );
create policy "threads_delete_own" on public.message_threads
  for delete using (
    public.is_space_member(space_id)
    and sender_id = auth.uid()::text
  );

-- Parked Drops
drop policy if exists "parked_owner_only" on public.parked_drops;
create policy "parked_owner_only" on public.parked_drops
  for all using (sender_id = auth.uid())
  with check (sender_id = auth.uid());

-- Custom Modes
drop policy if exists "custom_modes_owner_only" on public.custom_modes;
create policy "custom_modes_owner_only" on public.custom_modes
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- Device Tokens
drop policy if exists "device_tokens_owner_only" on public.device_tokens;
create policy "device_tokens_owner_only" on public.device_tokens
  for all using (user_id = auth.uid())
  with check (user_id = auth.uid());

notify pgrst, 'reload schema';
