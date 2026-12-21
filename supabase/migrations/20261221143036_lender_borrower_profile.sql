create function private.lender_borrower_profile_reference(p_org uuid, p_enrollment uuid)
returns text language plpgsql stable security definer set search_path='' as $$
declare
 assignment jsonb;
 borrower text;
begin
 if not private.gateway_allowed() or not private.lender_staff(p_org) then
  raise exception 'Verified lender staff required' using errcode='42501';
 end if;
 assignment:=private.sacco_managed_assignment(p_org);
 if assignment is null then
  raise exception 'Managed lender staff required' using errcode='42501';
 end if;
 select enrollment.borrower_id into borrower
 from private.lender_borrower_enrollment enrollment
 where enrollment.request_id=p_enrollment
  and enrollment.organisation_id=p_org
  and enrollment.connection_version=(assignment->>'version')::uuid
  and enrollment.office=assignment->>'office'
  and enrollment.activation_of is null
  and enrollment.status='approved'
  and ((assignment->'roles') ? 'manager' or enrollment.maker=private.current_person())
  and exists (
   select 1 from private.lender_borrower_enrollment activation
   where activation.activation_of=enrollment.request_id
    and activation.organisation_id=enrollment.organisation_id
    and activation.connection_version=enrollment.connection_version
    and activation.office=enrollment.office
    and activation.borrower_id=enrollment.borrower_id
    and activation.status='approved'
  );
 if borrower is null then
  raise exception 'Borrower profile unavailable' using errcode='42501';
 end if;
 return borrower;
end $$;

create function public.lender_borrower_profile_reference(p_org uuid, p_enrollment uuid)
returns text language sql stable security invoker set search_path='' as $$
 select private.lender_borrower_profile_reference(p_org,p_enrollment)
$$;
revoke all on function private.lender_borrower_profile_reference(uuid,uuid), public.lender_borrower_profile_reference(uuid,uuid) from public,anon,authenticated;
grant execute on function private.lender_borrower_profile_reference(uuid,uuid), public.lender_borrower_profile_reference(uuid,uuid) to authenticated;
