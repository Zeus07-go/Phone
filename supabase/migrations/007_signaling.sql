begin;
alter table public.calls add column generation int not null default 0;
create function public.renegotiate(cid uuid,seq int,sdp text,is_offer boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 if length(sdp) not between 10 and 100000 or sdp is null then raise exception 'Invalid session';end if;
 if is_offer then
 update public.calls set generation=seq,offer=sdp,answer=null where id=cid and state='accepted' and caller=auth.uid() and generation=seq-1 and public.is_space_member(space_id) and not public.forbidden(space_id,caller);
 else
 update public.calls set answer=sdp where id=cid and state='accepted' and callee=auth.uid() and generation=seq and answer is null and public.is_space_member(space_id) and not public.forbidden(space_id,caller);
 end if;
 if not found then raise exception 'Stale signaling';end if;
end $$;
create function public.guard_group() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if public.forbidden(new.space_id,new.host) then raise exception 'Unavailable';end if;
 perform public.take_quota('group'||new.host,6,600);
 return new;
end $$;
create trigger group_limit before insert on public.group_calls for each row execute function public.guard_group();
commit;
