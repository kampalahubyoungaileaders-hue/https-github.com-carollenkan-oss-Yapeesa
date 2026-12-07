-- Keep managed role/employee/office bounds live after provisioning, including
-- an already-linked replay of a reconnect request.
create index on private.sacco_staff_sync(organisation_id,person_id,recorded_at desc);
create function private.sacco_managed_assignment(p_org uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare own uuid:=private.current_person();j private.sacco_staff_sync;l private.fineract_link;v uuid;current_roles text[];begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'Current verified staff required' using errcode='42501';end if;
 select * into j from private.sacco_staff_sync where organisation_id=p_org and person_id=own order by recorded_at desc,id desc limit 1;
 if j.id is null then return null;end if;
 select c.version into v from private.sacco_connection c where c.organisation_id=p_org;
 select a.* into l from private.fineract_link a join private.fineract_identity i on i.organisation_id=a.organisation_id and i.person_id=a.person_id and i.fineract_user_id=a.fineract_user_id and i.username=a.username where a.organisation_id=p_org and a.person_id=own and a.connection_version=v;
 if l.person_id is null then return null;end if;
 select array_agg(role order by role) into current_roles from public.membership where organisation_id=p_org and person_id=own and role in ('manager','accountant','loan_officer','teller','field_officer') and starts_at<=now() and (ends_at is null or ends_at>now());
 if j.completed_at is null or j.connection_version<>v or j.native_user is distinct from l.fineract_user_id or j.native_username is distinct from l.username or current_roles is distinct from (select array_agg(r order by r) from unnest(j.roles) r) then raise exception 'Managed staff assignment changed' using errcode='42501';end if;
 return jsonb_build_object('person_id',own,'user_id',l.fineract_user_id,'username',l.username,'version',v,'office',j.office_id,'staff',j.staff_id,'roles',j.roles);
end $$;
revoke all on function private.sacco_managed_assignment(uuid) from public,anon,authenticated;
grant execute on function private.sacco_managed_assignment(uuid) to yapesa_sacco;

create or replace function private.sacco_context(p_org uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$declare c private.sacco_connection;l private.fineract_link;begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'SACCO staff required' using errcode='42501';end if;
 select * into strict c from private.sacco_connection where organisation_id=p_org;
 select lnk.* into l from private.fineract_link lnk where lnk.organisation_id=p_org and lnk.person_id=private.current_person() and lnk.connection_version=c.version and exists(select 1 from private.fineract_identity i where i.organisation_id=p_org and i.person_id=private.current_person() and i.fineract_user_id=lnk.fineract_user_id and i.username=lnk.username);
 return jsonb_build_object('person_id',private.current_person(),'instance_key',c.instance_key,'tenant_id',c.tenant_id,'version',c.version,'endpoint_hash',c.endpoint_hash,'expected_identity',(select jsonb_build_object('user_id',fineract_user_id,'username',username) from private.fineract_identity where organisation_id=p_org and person_id=private.current_person()),'managed_assignment',private.sacco_managed_assignment(p_org),'roles',(select jsonb_agg(role order by role) from public.membership where person_id=private.current_person() and organisation_id=p_org and starts_at<=now() and (ends_at is null or ends_at>now())),'link',case when l.person_id is null then null else jsonb_build_object('user_id',l.fineract_user_id,'username',l.username,'credential',l.credential) end);
end $$;
