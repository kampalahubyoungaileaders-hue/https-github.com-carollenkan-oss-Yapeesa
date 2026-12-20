-- Only the trusted gateway may admit or finish a native borrower command.
create table private.lender_borrower_enrollment (
 request_id uuid primary key,
 organisation_id uuid not null references public.organisation(id),
 connection_version uuid not null,
 office text not null,
 maker uuid not null references public.person(id),
 native_maker text not null,
 body_hash text not null check(body_hash ~ '^[0-9a-f]{64}$'),
 status text not null check(status in ('submitting','pending','failed','uncertain','reviewing','approved','declined')),
 command_id text,
 borrower_id text,
 reviewer uuid references public.person(id),
 native_reviewer text,
 decision text check(decision in ('approve','reject')),
 recorded_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique (organisation_id, connection_version, command_id)
);
create index on private.lender_borrower_enrollment(organisation_id, connection_version, office, recorded_at desc);
alter table private.lender_borrower_enrollment enable row level security;
revoke all on private.lender_borrower_enrollment from public, anon, authenticated;

create function private.lender_borrower_workflow(p_org uuid, p_action text, p_request uuid, p_hash text, p_native text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 a jsonb; actor uuid:=private.current_person(); entry private.lender_borrower_enrollment;
 ver uuid; assigned_office text; engine_user text; manager boolean; maker_allowed boolean;
begin
 if not private.gateway_allowed() or not private.lender_staff(p_org) then
  raise exception 'Verified lender staff required' using errcode='42501';
 end if;
 a:=private.sacco_managed_assignment(p_org);
 if a is null then raise exception 'Managed lender staff required' using errcode='42501'; end if;
 ver:=(a->>'version')::uuid; assigned_office:=a->>'office'; engine_user:=a->>'user_id';
 manager:=(a->'roles') ? 'manager';
 maker_allowed:=manager or (a->'roles') ? 'loan_officer';
 if p_action='list' then
  return coalesce((select jsonb_agg(to_jsonb(e) order by e.recorded_at desc) from (
   select request_id, command_id, status, borrower_id, body_hash, recorded_at,
    manager and maker<>actor and native_maker<>engine_user and status='pending' as can_review,
    maker=actor as own
   from private.lender_borrower_enrollment
   where organisation_id=p_org and connection_version=ver and lender_borrower_enrollment.office=assigned_office
    and (manager or maker=actor)
   order by recorded_at desc,request_id desc limit 50
  ) e),'[]'::jsonb);
 end if;
 if p_request is null or p_action is null then raise exception 'Invalid enrollment request' using errcode='22023'; end if;
 if p_action='submit' then
  if not maker_allowed then raise exception 'Lending role required' using errcode='42501'; end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid enrollment fingerprint' using errcode='22023'; end if;
  insert into private.lender_borrower_enrollment(request_id,organisation_id,connection_version,office,maker,native_maker,body_hash,status)
  values(p_request,p_org,ver,assigned_office,actor,engine_user,p_hash,'submitting')
  on conflict(request_id) do nothing returning * into entry;
  if found then return jsonb_build_object('status','claimed'); end if;
 end if;
 select * into entry from private.lender_borrower_enrollment where request_id=p_request for update;
 if not found or entry.organisation_id<>p_org or entry.connection_version<>ver or entry.office<>assigned_office then
  raise exception 'Enrollment unavailable' using errcode='42501';
 end if;
 if p_action in ('submit','submitted','submit_failed','submit_uncertain') then
  if entry.maker<>actor or entry.native_maker<>engine_user then raise exception 'Enrollment maker required' using errcode='42501'; end if;
  if entry.body_hash is distinct from p_hash then raise exception 'Enrollment request changed' using errcode='23505'; end if;
  if p_action<>'submit' and entry.status='submitting' then
   if p_action='submitted' and (p_native is null or p_native !~ '^[1-9][0-9]{0,18}$') then
    raise exception 'Invalid command reference' using errcode='22023';
   end if;
   update private.lender_borrower_enrollment set
    status=case p_action when 'submitted' then 'pending' when 'submit_failed' then 'failed' else 'uncertain' end,
    command_id=case when p_action='submitted' then p_native end, updated_at=now()
   where request_id=p_request returning * into entry;
  end if;
 elsif p_action in ('approve','reject','approved','declined','review_failed','review_uncertain') then
  if not manager or entry.maker=actor or entry.native_maker=engine_user then
   raise exception 'Independent lender manager required' using errcode='42501';
  end if;
  if entry.body_hash is distinct from p_hash then raise exception 'Enrollment review changed' using errcode='23505'; end if;
  if p_action in ('approve','reject') and entry.status='pending' then
   update private.lender_borrower_enrollment set status='reviewing', reviewer=actor,
    native_reviewer=engine_user, decision=p_action, updated_at=now() where request_id=p_request;
   return jsonb_build_object('status','claimed');
  elsif p_action not in ('approve','reject') and entry.status='reviewing' then
   if entry.reviewer<>actor or entry.native_reviewer<>engine_user or
      (p_action='approved' and (entry.decision<>'approve' or p_native is null or p_native !~ '^[1-9][0-9]{0,18}$')) or
      (p_action='declined' and entry.decision<>'reject') then
    raise exception 'Enrollment reviewer changed' using errcode='42501';
   end if;
   update private.lender_borrower_enrollment set
    status=case p_action when 'approved' then 'approved' when 'declined' then 'declined' when 'review_failed' then 'pending' else 'uncertain' end,
    borrower_id=case when p_action='approved' then p_native end, updated_at=now()
   where request_id=p_request returning * into entry;
  end if;
 else raise exception 'Invalid enrollment action' using errcode='22023';
 end if;
 return jsonb_build_object('id',entry.request_id,'status',entry.status,'borrower_id',entry.borrower_id);
end $$;
create function public.lender_borrower_workflow(p_org uuid, p_action text, p_request uuid, p_hash text, p_native text)
returns jsonb language sql security invoker set search_path='' as $$
 select private.lender_borrower_workflow(p_org,p_action,p_request,p_hash,p_native)
$$;
revoke all on function private.lender_borrower_workflow(uuid,text,uuid,text,text), public.lender_borrower_workflow(uuid,text,uuid,text,text) from public,anon,authenticated;
grant execute on function private.lender_borrower_workflow(uuid,text,uuid,text,text), public.lender_borrower_workflow(uuid,text,uuid,text,text) to authenticated;
