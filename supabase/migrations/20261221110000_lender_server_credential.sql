-- Refresh the staff-visible response for installations that applied an earlier version.
create or replace function private.lender_context(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  linked record;
  assignment jsonb;
begin
  if not private.gateway_allowed() or not private.lender_staff(p_org) then
    raise exception 'Verified lender staff required' using errcode = '42501';
  end if;
  assignment := private.sacco_managed_assignment(p_org);
  if assignment is null then
    raise exception 'Managed lender identity required' using errcode = '42501';
  end if;
  select c.instance_key, c.tenant_id, c.version, c.endpoint_hash,
         o.currency, o.time_zone, l.fineract_user_id, l.username
    into strict linked
    from private.sacco_connection c
    join public.organisation o on o.id = c.organisation_id
    join private.fineract_link l on l.organisation_id = c.organisation_id
      and l.connection_version = c.version
      and l.person_id = private.current_person()
    where c.organisation_id = p_org;
  return to_jsonb(linked) || jsonb_build_object(
    'assignment', assignment,
    'auth_subject', (nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'sub',
    'auth_session', private.sacco_session_ref()
  );
end $$;

-- Called only by the application server after the user-scoped context request
-- has verified the real staff session. Recheck that same session and assignment
-- under the existing row policies before reading the sealed credential.
grant create on schema public to yapesa_sacco;
create function public.lender_staff_credential(
  p_org uuid, p_person uuid, p_subject uuid, p_session uuid, p_version uuid, p_user text
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  original_claims text := current_setting('request.jwt.claims', true);
  assignment jsonb;
  sealed text;
begin
  if (nullif(original_claims, '')::jsonb)->>'role' is distinct from 'service_role'
     or not private.gateway_allowed() then
    raise exception 'Server credential access required' using errcode = '42501';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', p_subject, 'session_id', p_session, 'aal', 'aal2'
  )::text, true);
  if private.current_person() is distinct from p_person
     or not private.lender_staff(p_org) then
    raise exception 'Verified lender staff required' using errcode = '42501';
  end if;
  assignment := private.sacco_managed_assignment(p_org);
  if assignment is null
     or assignment->>'person_id' is distinct from p_person::text
     or assignment->>'version' is distinct from p_version::text
     or assignment->>'user_id' is distinct from p_user then
    raise exception 'Current lender staff assignment required' using errcode = '42501';
  end if;
  select l.credential into sealed
    from private.fineract_link l
    where l.organisation_id = p_org and l.person_id = p_person
      and l.connection_version = p_version and l.fineract_user_id = p_user
      and l.username = assignment->>'username';
  perform set_config('request.jwt.claims', original_claims, true);
  if sealed is null then
    raise exception 'Current lender staff assignment required' using errcode = '42501';
  end if;
  return sealed;
end $$;
alter function public.lender_staff_credential(uuid,uuid,uuid,uuid,uuid,text) owner to yapesa_sacco;
revoke create on schema public from yapesa_sacco;
revoke all on function public.lender_staff_credential(uuid,uuid,uuid,uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.lender_staff_credential(uuid,uuid,uuid,uuid,uuid,text)
  to service_role;
