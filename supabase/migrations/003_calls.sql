begin;
create table public.calls(
 id uuid primary key default gen_random_uuid(),space_id text references public.spaces on delete cascade not null,
 caller uuid references public.profiles on delete cascade not null,callee uuid references public.profiles on delete cascade not null,
 video boolean not null, state text not null default 'ringing' check(state in ('ringing','accepted','ended','declined','missed')),
 created_at timestamptz default now(), accepted_at timestamptz,ended_at timestamptz,
 offer text,answer text, check(caller<>callee)
);
create index incoming on public.calls(callee,created_at desc);
create index outgoing on public.calls(caller,created_at desc);
alter table public.calls enable row level security;
revoke all on public.calls from public,authenticated,anon;
grant select on public.calls to authenticated;
grant select on public.calls to service_role;
create policy parties on public.calls for select to authenticated using(auth.uid() in (caller,callee) and public.is_space_member(space_id));
alter publication supabase_realtime add table public.calls;
create function public.dial(sid text,cam boolean,sdp text) returns uuid language plpgsql security definer set search_path='' as $$
declare peer uuid; cid uuid;
begin
 if not public.is_space_member(sid) or sdp is null or length(sdp) not between 10 and 100000 then raise exception 'Unavailable';end if;
 perform public.take_quota('dial'||auth.uid(),10,600);
 select m.user_id into strict peer from public.space_members m join public.spaces s on s.id=m.space_id join public.profiles p on p.id=m.user_id
 where s.kind='direct' and s.id=sid and m.user_id<>auth.uid() and coalesce(p.prefs->>'noCalls','false')<>'true';
 perform pg_advisory_xact_lock(hashtextextended(sid,1));
 if exists(select from public.calls where space_id=sid and state in ('ringing','accepted') and created_at>now()-interval '60 seconds') then raise exception 'Busy';end if;
 insert into public.calls(space_id,caller,callee,video,offer) values(sid,auth.uid(),peer,cam,sdp) returning id into cid;
 return cid;
end $$;
create function public.call_action(cid uuid,action text,sdp text default null) returns void language plpgsql security definer set search_path='' as $$
declare c public.calls;
begin
 select * into strict c from public.calls where id=cid and auth.uid() in(caller,callee) and public.is_space_member(space_id) for update;
 if action='accept' and auth.uid()=c.callee and c.state='ringing' and c.created_at>now()-interval '60 seconds' and length(sdp) between 10 and 100000 then
 update public.calls set answer=sdp,accepted_at=now(),state='accepted' where id=cid;
 elsif (action='decline' and auth.uid()=c.callee and c.state='ringing') or (action='end' and c.state in('ringing','accepted')) then
 update public.calls set offer=null,answer=null,ended_at=now(),state=case when action='decline' then 'declined' when c.state='ringing' then 'missed' else 'ended' end where id=cid;
 else raise exception 'Call no longer available';end if;
end $$;
create function public.expire_calls() returns void language sql security definer set search_path='' as $$
 update public.calls set state=case when state='ringing' then 'missed' else 'ended' end,offer=null,answer=null,ended_at=now()
 where state='ringing' and created_at<now()-interval '60 seconds' or state='accepted' and accepted_at<now()-interval '8 hours'
$$;
revoke execute on function public.expire_calls from public,anon,authenticated;
create function public.ai_budget() returns void language plpgsql security definer set search_path='' as $$
begin
 if not exists(select from public.profiles where id=auth.uid() and prefs->>'cloudAI'='true') then raise exception 'Disabled'; end if;
 perform public.take_quota('summary'||auth.uid(),30,3600);
end $$;
notify pgrst,'reload schema';
commit;
