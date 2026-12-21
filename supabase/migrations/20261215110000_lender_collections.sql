-- This lender workspace only reads the verified staff member's native lending data.
create function private.lender_staff(p_org uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select private.session_active(true) and private.has_role(p_org,array['manager','accountant','loan_officer'])
 and exists(select 1 from public.organisation o where o.id=p_org and o.type='lender' and o.status='active')
$$;
revoke all on function private.lender_staff(uuid) from public,anon,authenticated;
grant execute on function private.lender_staff(uuid) to yapesa_sacco;
create policy lender_org_read on public.organisation for select to yapesa_sacco using(private.lender_staff(id));
create policy lender_connection_read on private.sacco_connection for select to yapesa_sacco using(private.lender_staff(organisation_id));
create policy lender_own_link_read on private.fineract_link for select to yapesa_sacco
 using(private.lender_staff(organisation_id) and person_id=private.current_person());
create policy lender_own_identity_read on private.fineract_identity for select to yapesa_sacco
 using(private.lender_staff(organisation_id) and person_id=private.current_person());

create or replace function private.sacco_managed_assignment(p_org uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare own uuid:=private.current_person();j private.sacco_staff_sync;l private.fineract_link;v uuid;current_roles text[];begin
 if not private.gateway_allowed() or not (private.sacco_staff(p_org) or private.lender_staff(p_org)) then raise exception 'Current verified staff required' using errcode='42501';end if;
 select * into j from private.sacco_staff_sync where organisation_id=p_org and person_id=own order by recorded_at desc,id desc limit 1;
 if j.id is null then return null;end if;
 select c.version into v from private.sacco_connection c where c.organisation_id=p_org;
 select a.* into l from private.fineract_link a join private.fineract_identity i on i.organisation_id=a.organisation_id and i.person_id=a.person_id and i.fineract_user_id=a.fineract_user_id and i.username=a.username where a.organisation_id=p_org and a.person_id=own and a.connection_version=v;
 if l.person_id is null then return null;end if;
 select array_agg(role order by role) into current_roles from public.membership where organisation_id=p_org and person_id=own and role in ('manager','accountant','loan_officer','teller','field_officer') and starts_at<=now() and (ends_at is null or ends_at>now());
 if j.completed_at is null or j.connection_version<>v or j.native_user is distinct from l.fineract_user_id or j.native_username is distinct from l.username or current_roles is distinct from (select array_agg(r order by r) from unnest(j.roles) r) then raise exception 'Managed staff assignment changed' using errcode='42501';end if;
 return jsonb_build_object('person_id',own,'user_id',l.fineract_user_id,'username',l.username,'version',v,'office',j.office_id,'staff',j.staff_id,'roles',j.roles);
end $$;

grant create on schema private to yapesa_sacco;
create function private.lender_list() returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
 if not private.gateway_allowed() or not private.session_active(true) then return '[]'::jsonb;end if;
 return coalesce((
  select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'currency',o.currency) order by o.name,o.id)
  from public.organisation o join private.sacco_connection c on c.organisation_id=o.id
  where private.lender_staff(o.id)
 ),'[]'::jsonb);
end $$;
create function private.lender_context(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare linked record; assignment jsonb;
begin
 if not private.gateway_allowed() or not private.lender_staff(p_org) then
  raise exception 'Verified lender staff required' using errcode='42501';
 end if;
 assignment:=private.sacco_managed_assignment(p_org);
 if assignment is null then raise exception 'Managed lender identity required' using errcode='42501';end if;
 select c.instance_key,c.tenant_id,c.version,c.endpoint_hash,o.currency,
        l.fineract_user_id,l.username
 into strict linked
 from private.sacco_connection c join public.organisation o on o.id=c.organisation_id
 join private.fineract_link l on l.organisation_id=c.organisation_id
  and l.connection_version=c.version and l.person_id=private.current_person()
 where c.organisation_id=p_org;
 return to_jsonb(linked) || jsonb_build_object('assignment',assignment,'auth_subject',(nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'sub','auth_session',private.sacco_session_ref());
end $$;
alter function private.lender_list() owner to yapesa_sacco;
alter function private.lender_context(uuid) owner to yapesa_sacco;
revoke create on schema private from yapesa_sacco;
create function public.lender_list() returns jsonb
language sql security invoker set search_path='' as $$select private.lender_list()$$;
create function public.lender_context(p_org uuid) returns jsonb
language sql security invoker set search_path='' as $$select private.lender_context(p_org)$$;
revoke all on function private.lender_list(),private.lender_context(uuid),public.lender_list(),public.lender_context(uuid) from public,anon,authenticated;
grant execute on function private.lender_list(),private.lender_context(uuid),public.lender_list(),public.lender_context(uuid) to authenticated;

-- Extend the existing verified administrator setup and staff sync entry point.
create or replace function private.sacco_list() returns jsonb language plpgsql stable security definer set search_path='' as $$begin
 if not private.session_active(false) then raise exception 'Sign in required' using errcode='42501';end if;
 if not private.session_active(true) then return '[]'::jsonb;end if;
 return coalesce((
   select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'currency',o.currency,
    'time_zone',o.time_zone,'instance_key',c.instance_key,'tenant_id',c.tenant_id,'kind',o.type,
    'can_work',private.sacco_staff(o.id)) order by o.name,o.id)
   from public.organisation o join private.sacco_connection c on c.organisation_id=o.id
   where (o.type='sacco' and private.sacco_staff(o.id))
      or (o.type in ('sacco','lender') and private.is_platform_admin())
 ),'[]'::jsonb);
end $$;

create or replace function private.sacco_admin(p_request uuid,p_device uuid,p_action text,p_org uuid,p_name text,p_country text,p_currency text,p_zone text,p_instance text,p_tenant text,p_person uuid,p_role text,p_enabled boolean,p_reason text,p_endpoint_hash text) returns jsonb language plpgsql security definer set search_path='' as $$declare result jsonb;payload jsonb;target uuid:=p_org;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified administrator required' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'Reason required' using errcode='22023';end if;
 payload:=jsonb_build_object('action',p_action,'org',p_org,'name',p_name,'country',p_country,'currency',p_currency,'zone',p_zone,'instance',p_instance,'tenant',p_tenant,'person',p_person,'role',p_role,'enabled',p_enabled,'reason',p_reason,'endpoint_hash',p_endpoint_hash);
 result:=private.admin_begin(p_request,'sacco_setup',payload);if result is not null then return result;end if;
 if p_action in ('create','create_lender') then
  if p_org is not null or length(btrim(p_name)) not between 1 and 200 or p_country !~ '^[A-Z]{2}$' or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_zone) then raise exception 'Invalid SACCO settings' using errcode='22023';end if;
  if p_action='create_lender' and (p_tenant is null or p_tenant='default' or p_currency is null or p_currency !~ '^[A-Z]{3}$') then
   raise exception 'A named lender tenant and its currency are required' using errcode='22023';
  end if;
  insert into public.organisation(name,type,country_code,currency,time_zone)
   values(btrim(p_name),case when p_action='create_lender' then 'lender' else 'sacco' end,p_country,p_currency,p_zone)
   returning id into target;
  insert into private.sacco_connection(organisation_id,instance_key,tenant_id,created_by,endpoint_hash) values(target,p_instance,p_tenant,private.current_person(),p_endpoint_hash);
 elsif p_action='role' then
  if exists(select 1 from private.sacco_managed_staff where organisation_id=p_org) then raise exception 'Use managed staff synchronisation' using errcode='23505';end if;
  if not exists(select 1 from public.organisation where id=p_org and type='sacco' and status='active') or p_role not in ('manager','accountant','loan_officer','teller','field_officer') or p_enabled is null then raise exception 'Invalid SACCO role' using errcode='22023';end if;
  if p_enabled then
   if not private.staff_ready(p_person) then raise exception 'Staff phone and authenticator must be verified' using errcode='22023';end if;
   insert into public.membership(person_id,organisation_id,role) values(p_person,p_org,p_role) on conflict(person_id,organisation_id,role) do update set starts_at=now(),ends_at=null;
  else update public.membership set ends_at=greatest(clock_timestamp(),starts_at+interval '1 microsecond') where person_id=p_person and organisation_id=p_org and role=p_role and (ends_at is null or ends_at>now());end if;
 else raise exception 'Invalid SACCO setup action' using errcode='22023';end if;
 return private.admin_finish(p_request,'sacco_setup',payload,jsonb_build_object('id',target),target,p_device,coalesce(p_person,target));
end $$;
