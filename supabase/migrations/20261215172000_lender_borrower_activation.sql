-- Activation is a distinct native command linked to an approved enrollment.
alter table private.lender_borrower_enrollment
 add column activation_of uuid references private.lender_borrower_enrollment(request_id);
create index on private.lender_borrower_enrollment(activation_of) where activation_of is not null;
create unique index lender_one_open_or_approved_activation
 on private.lender_borrower_enrollment(activation_of)
 where activation_of is not null and status not in ('failed','declined');

create or replace function private.lender_borrower_workflow(p_org uuid, p_action text, p_request uuid, p_hash text, p_native text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 a jsonb; actor uuid:=private.current_person(); entry private.lender_borrower_enrollment;
 ver uuid; assigned_office text; engine_user text; manager boolean; maker_allowed boolean;
 parent private.lender_borrower_enrollment; parent_id uuid;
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
   select r.request_id, r.command_id, r.status, r.borrower_id, r.body_hash, r.recorded_at, r.activation_of,
    manager and r.maker<>actor and r.native_maker<>engine_user and r.status='pending' as can_review,
    manager and r.activation_of is null and r.status='approved' and followup.status is null as can_activate,
    followup.status as activation_status
   from private.lender_borrower_enrollment r
   left join private.lender_borrower_enrollment followup
    on followup.activation_of=r.request_id and followup.status not in ('failed','declined')
   where r.organisation_id=p_org and r.connection_version=ver and r.office=assigned_office
    and (manager or r.maker=actor)
   order by (r.status in ('pending','submitting','reviewing','uncertain')) desc, r.recorded_at desc, r.request_id desc limit 50
  ) e),'[]'::jsonb);
 end if;
 if p_request is null or p_action is null then raise exception 'Invalid enrollment request' using errcode='22023'; end if;
 if p_action='activation_existing' then
  if not manager then raise exception 'Lender manager required' using errcode='42501'; end if;
  select * into entry from private.lender_borrower_enrollment where request_id=p_request;
  if not found then return jsonb_build_object('status','missing'); end if;
  if entry.organisation_id<>p_org or entry.connection_version<>ver or entry.office<>assigned_office
     or entry.maker<>actor or entry.native_maker<>engine_user then
   raise exception 'Activation unavailable' using errcode='42501';
  end if;
  if entry.activation_of is distinct from p_native::uuid or entry.body_hash is distinct from p_hash then
   raise exception 'Activation request changed' using errcode='23505';
  end if;
  return jsonb_build_object('id',entry.request_id,'status',entry.status,'borrower_id',entry.borrower_id);
 end if;
 if p_action in ('activation_target','submit_activation') then
  if not manager then raise exception 'Lender manager required' using errcode='42501'; end if;
  parent_id:=case when p_action='activation_target' then p_request else p_native::uuid end;
  select * into parent from private.lender_borrower_enrollment
   where request_id=parent_id and organisation_id=p_org and connection_version=ver
    and office=assigned_office and activation_of is null and status='approved' and borrower_id is not null
   for update;
  if not found then raise exception 'Approved branch enrollment required' using errcode='42501'; end if;
  if p_action='activation_target' then return jsonb_build_object('borrower_id',parent.borrower_id); end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
   raise exception 'Invalid activation fingerprint' using errcode='22023';
  end if;
  if exists(select 1 from private.lender_borrower_enrollment
    where activation_of=parent_id and request_id<>p_request and status not in ('failed','declined')) then
   raise exception 'Activation already exists' using errcode='23505';
  end if;
  insert into private.lender_borrower_enrollment(request_id,organisation_id,connection_version,office,maker,native_maker,body_hash,status,borrower_id,activation_of)
   values(p_request,p_org,ver,assigned_office,actor,engine_user,p_hash,'submitting',parent.borrower_id,parent_id)
   on conflict(request_id) do nothing returning * into entry;
  if found then return jsonb_build_object('status','claimed'); end if;
 end if;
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
 if p_action in ('submit_activation','submit','submitted','submit_failed','submit_uncertain') then
  if entry.maker<>actor or entry.native_maker<>engine_user then raise exception 'Enrollment maker required' using errcode='42501'; end if;
  if entry.body_hash is distinct from p_hash then raise exception 'Enrollment request changed' using errcode='23505'; end if;
  if (p_action='submit_activation' and entry.activation_of is distinct from parent_id) or
     (p_action='submit' and entry.activation_of is not null) then
   raise exception 'Enrollment operation changed' using errcode='23505';
  end if;
  if p_action in ('submitted','submit_failed','submit_uncertain') and entry.status='submitting' then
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
      (p_action='approved' and entry.activation_of is not null and p_native is distinct from entry.borrower_id) or
      (p_action='declined' and entry.decision<>'reject') then
    raise exception 'Enrollment reviewer changed' using errcode='42501';
   end if;
   update private.lender_borrower_enrollment set
    status=case p_action when 'approved' then 'approved' when 'declined' then 'declined' when 'review_failed' then 'pending' else 'uncertain' end,
    borrower_id=case when p_action='approved' then p_native else entry.borrower_id end, updated_at=now()
   where request_id=p_request returning * into entry;
  end if;
 else raise exception 'Invalid enrollment action' using errcode='22023';
 end if;
 return jsonb_build_object('id',entry.request_id,'status',entry.status,'borrower_id',entry.borrower_id);
end $$;
