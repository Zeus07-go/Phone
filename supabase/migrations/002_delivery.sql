begin;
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

  perform pg_advisory_xact_lock(hashtextextended(least(v_me,p_other_user_id)::text||greatest(v_me,p_other_user_id)::text,0));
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
    v_invite := left(trim(both '-' from v_invite), 18) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 32);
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
     and not dissolved and expires_at>now() and invite_code = trim(p_invite_code)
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
create function public.manage_group(sid text, act text, value text default '') returns void language plpgsql security definer set search_path='' as $$
declare g public.spaces;
begin
 select * into strict g from public.spaces where id=sid and kind<>'direct' and not dissolved for update;
 if not exists(select from public.space_members where space_id=sid and user_id=auth.uid() and role='owner') then raise exception 'Owner required'; end if;
 if act='add' and (g.expires_at is null or g.expires_at>now()) then
 insert into public.space_members(space_id,user_id) values(sid,value::uuid) on conflict do nothing;
 elsif act='remove' then delete from public.space_members where space_id=sid and user_id=value::uuid and role='member';
 elsif act='description' then update public.spaces set goal=left(value,1000) where id=sid;
 elsif act='extend' and g.kind='finite' and value::int between 1 and 8760 then update public.spaces set expires_at=greatest(now(),expires_at)+value::int*interval '1 hour' where id=sid;
 elsif act='finish' and g.kind='finite' then update public.spaces set expires_at=now() where id=sid;
 else raise exception 'Invalid action'; end if;
end $$;

create function public.close_rooms() returns void language sql security definer set search_path='' as $$
 update public.spaces s set dissolved=true, receipt_json=(
 select jsonb_build_object('roomName',s.name,'goal',s.goal,'dissolvedAt',extract(epoch from now())*1000,'totalMessages',count(*),
 'participants',(select jsonb_agg(p.display_name) from public.space_members sm join public.profiles p on p.id=sm.user_id where sm.space_id=s.id),
 'decisions',coalesce(jsonb_agg(jsonb_build_object('sender',sender_name,'text',body) order by created_at) filter(where stamped),'[]'),
 'links',coalesce((select jsonb_agg(distinct x[1]) from public.messages mm cross join lateral regexp_matches(mm.body,'https?://[^[:space:]]+','g') x where mm.space_id=s.id and mm.ink_mode is null),'[]'),
 'photos','[]'::jsonb,'files','[]'::jsonb)
 from public.messages where space_id=s.id and ink_mode is null)
 where s.kind='finite' and not s.dissolved and s.expires_at<=now()
$$;
revoke execute on function public.close_rooms from public,anon,authenticated;

revoke update on public.parked_drops from public,anon,authenticated;
grant update(sealed_payload,scheduled_at,moment_label) on public.parked_drops to authenticated;
drop policy parked_owner_only on public.parked_drops;
create policy own_pending on public.parked_drops for all using(sender_id=auth.uid() and not released)
 with check(sender_id=auth.uid() and not released and public.is_space_member(space_id));
create function public.deliver_drop(did text) returns void language plpgsql security definer set search_path='' as $$
declare d public.parked_drops; p jsonb;
begin
 select * into strict d from public.parked_drops where id=did and not released for update;
 p=d.sealed_payload;
 insert into public.messages(id,space_id,sender_id,sender_name,body,attachments,msg_type,ink_mode,ink_label,ink_duration_ms)
 values(gen_random_uuid()::text,d.space_id,d.sender_id::text,'',coalesce(p->>'text',''),
 (select coalesce(jsonb_agg(a-'url'),'[]') from jsonb_array_elements(p->'attachments') a),
 case when jsonb_array_length(p->'attachments')>0 then 'media' else 'text' end,
 p#>>'{inked,mode}',p#>>'{inked,label}',(p#>>'{inked,durationMs}')::bigint);
 update public.parked_drops set released=true where id=did;
end $$;
revoke execute on function public.deliver_drop from public,anon,authenticated;
create function public.send_now(did text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform from public.parked_drops where id=did and sender_id=auth.uid() and not released for update;
 if not found then raise exception 'Unavailable'; end if;
 perform public.deliver_drop(did);
end $$;
create function public.oye_tick() returns void language plpgsql security definer set search_path='' as $$
declare d record;
begin
 perform public.close_rooms();
 for d in select p.id from public.parked_drops p join public.spaces s on s.id=p.space_id
 where not p.released and not s.dissolved and
 ((p.trigger_type='scheduled' and p.scheduled_at<=now()) or
 (p.trigger_type='when_free' and exists(select from public.space_members m where m.space_id=s.id and m.user_id<>p.sender_id)
 and not exists(select from public.space_members m join public.profiles u on u.id=m.user_id
 where m.space_id=s.id and m.user_id<>p.sender_id and u.active_mode<>'open')))
 order by p.created_at limit 250 for update of p skip locked loop
 begin perform public.deliver_drop(d.id);
 exception when others then raise warning 'Park delivery failed [%]',sqlstate; end;
 end loop;
end $$;
revoke execute on function public.oye_tick from public,anon,authenticated;
alter publication supabase_realtime add table public.parked_drops;
commit;
