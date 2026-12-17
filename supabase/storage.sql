-- ============================================================================
-- OYE v1.0 Production — Supabase Storage Buckets & Policies
-- ============================================================================

insert into storage.buckets (id, name, public)
values
  ('oye-media', 'oye-media', false),
  ('oye-voice', 'oye-voice', false),
  ('oye-receipts', 'oye-receipts', true)
on conflict (id) do nothing;

drop policy if exists "oye_storage_read_auth" on storage.objects;
drop policy if exists "oye_storage_insert_auth" on storage.objects;
drop policy if exists "oye_storage_delete_owner" on storage.objects;

create policy "oye_storage_read_auth" on storage.objects
  for select using (
    bucket_id in ('oye-media', 'oye-voice', 'oye-receipts')
    and (bucket_id = 'oye-receipts' or auth.role() = 'authenticated')
  );

create policy "oye_storage_insert_auth" on storage.objects
  for insert with check (
    bucket_id in ('oye-media', 'oye-voice', 'oye-receipts')
    and auth.role() = 'authenticated'
  );

create policy "oye_storage_delete_owner" on storage.objects
  for delete using (
    bucket_id in ('oye-media', 'oye-voice')
    and owner = auth.uid()
  );
