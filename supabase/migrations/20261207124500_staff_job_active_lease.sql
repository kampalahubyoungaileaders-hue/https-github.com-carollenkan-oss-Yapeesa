-- Released or missing leases cannot complete a staff grant. Reject unknown
-- actions explicitly rather than relying on SQL three-valued comparisons.
create or replace function private.sacco_staff_sync(p_action text,p_id uuid default null,p_org uuid default null,p_person uuid default null,p_office text default null,p_staff text default null,p_roles text[] default null,p_reason text default null,p_credential text default null,p_lease uuid default null,p_user text default null,p_username text default null,p_link text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.sacco_staff_sync;c private.sacco_connection;own uuid:=private.current_person();key text;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified platform administrator required' using errcode='42501';end if;
 if p_action is null or p_action not in ('list','queue','claim','release','finish') then raise exception 'Unsupported staff job action' using errcode='22023';end if;
 if p_action='list' then
  return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'organisation',s.organisation_id,'person',s.person_id,'office',s.office_id,'staff',s.staff_id,'roles',s.roles,'reason',s.reason,'recorded_at',s.recorded_at,'status',case when s.completed_at is not null then 'completed' when s.lease_until>now() then 'running' else 'pending' end,'completed_at',s.completed_at) order by s.recorded_at desc) from (select * from private.sacco_staff_sync order by recorded_at desc limit 100) s),'[]'::jsonb);
 end if;
 if p_id is null then raise exception 'Job reference required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,103));
 select * into j from private.sacco_staff_sync where id=p_id;
 if p_action='queue' then
  if p_org is null or p_person is null or p_office is null or p_staff is null or p_roles is null or p_reason is null or p_office !~ '^[1-9][0-9]{0,18}$' or p_staff !~ '^[1-9][0-9]{0,18}$' or length(btrim(p_reason)) not between 1 and 500 or cardinality(p_roles)>5 or not p_roles <@ array['manager','accountant','loan_officer','teller','field_officer']::text[] or cardinality(p_roles)<>(select count(distinct r) from unnest(p_roles) r) then raise exception 'Invalid staff access plan' using errcode='22023';end if;
  if j.id is not null then
   if j.organisation_id<>p_org or j.person_id<>p_person or j.office_id<>p_office or j.staff_id<>p_staff or j.roles<>p_roles or j.reason<>btrim(p_reason) then raise exception 'Job reference conflict' using errcode='23505';end if;
   return jsonb_build_object('id',j.id,'status',case when j.completed_at is null then 'pending' else 'completed' end);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_person::text,104));
  select * into c from private.sacco_connection where organisation_id=p_org;
  if c.organisation_id is null or not exists(select 1 from public.organisation where id=p_org and type in ('sacco','lender') and status='active') or (cardinality(p_roles)>0 and not private.staff_ready(p_person)) then raise exception 'Active organisation and verified staff required' using errcode='22023';end if;
  if exists(select 1 from private.sacco_staff_sync where organisation_id=p_org and person_id=p_person and completed_at is null) then raise exception 'Prior staff synchronisation unresolved' using errcode='23505';end if;
  insert into private.sacco_managed_staff(organisation_id) values(p_org) on conflict do nothing;
  insert into private.sacco_staff_sync(id,organisation_id,person_id,actor_id,connection_version,office_id,staff_id,roles,old_user,reason)
   values(p_id,p_org,p_person,own,c.version,p_office,p_staff,p_roles,(select fineract_user_id from private.fineract_identity where organisation_id=p_org and person_id=p_person),btrim(p_reason));
  -- Quarantine all financial access before any fallible network operation.
  update public.membership set ends_at=greatest(clock_timestamp(),starts_at+interval '1 microsecond') where organisation_id=p_org and person_id=p_person and role in ('manager','accountant','loan_officer','teller','field_officer') and (ends_at is null or ends_at>now());
  delete from private.fineract_link where organisation_id=p_org and person_id=p_person;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'sacco_staff_sync_queued',p_id,jsonb_build_object('person',p_person,'roles',p_roles,'reason',btrim(p_reason),'reference_kind','auth_session'));
  return jsonb_build_object('id',p_id,'status','pending');
 end if;
 if j.id is null then raise exception 'Job not found' using errcode='22023';end if;
 select * into c from private.sacco_connection where organisation_id=j.organisation_id;
 if c.version<>j.connection_version or not exists(select 1 from public.organisation where id=j.organisation_id and status='active') then raise exception 'Connection changed' using errcode='23505';end if;
 if j.completed_at is not null then return jsonb_build_object('id',j.id,'status','completed');end if;
 if p_action='claim' then
  if j.lease_until>now() or p_lease is null or p_credential is null or length(p_credential) not between 40 and 4000 then raise exception 'Job running or invalid claim' using errcode='23505';end if;
  update private.sacco_staff_sync set lease=p_lease,lease_until=now()+interval '10 minutes',credential=coalesce(credential,p_credential) where id=j.id returning * into j;
  return jsonb_build_object('id',j.id,'status','claimed','person',j.person_id,'organisation',j.organisation_id,'version',j.connection_version,'office',j.office_id,'staff',j.staff_id,'roles',j.roles,'old_user',j.old_user,'credential',j.credential,'instance',c.instance_key,'tenant',c.tenant_id,'endpoint_hash',c.endpoint_hash,'lease',j.lease);
 end if;
 if p_lease is distinct from j.lease or j.lease_until is null or j.lease_until<=now() then raise exception 'Lease expired' using errcode='23505';end if;
 if p_action='release' then
  update private.sacco_staff_sync set lease_until=null where id=j.id;
  return jsonb_build_object('id',j.id,'status','pending');
 end if;
 if p_action<>'finish' then raise exception 'Unsupported staff job action' using errcode='22023';end if;
 if cardinality(j.roles)>0 then
  if not private.staff_ready(j.person_id) or p_user is null or p_user !~ '^[1-9][0-9]{0,18}$' or p_username is distinct from 'yp_'||replace(j.id::text,'-','') or p_link is null or length(p_link) not between 40 and 4000 then raise exception 'Verified native identity required' using errcode='22023';end if;
  insert into private.fineract_identity(organisation_id,person_id,fineract_user_id,username) values(j.organisation_id,j.person_id,p_user,p_username) on conflict(organisation_id,person_id) do update set fineract_user_id=excluded.fineract_user_id,username=excluded.username;
  insert into private.fineract_link(organisation_id,person_id,fineract_user_id,username,credential,connection_version) values(j.organisation_id,j.person_id,p_user,p_username,p_link,j.connection_version);
  foreach key in array j.roles loop
   insert into public.membership(person_id,organisation_id,role) values(j.person_id,j.organisation_id,key) on conflict(person_id,organisation_id,role) do update set starts_at=now(),ends_at=null;
  end loop;
 elsif p_user is not null or p_username is not null or p_link is not null then raise exception 'Revocation cannot grant identity' using errcode='22023';end if;
 update private.sacco_staff_sync set completed_at=now(),native_user=p_user,native_username=p_username,lease_until=null,credential=null where id=j.id;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(j.organisation_id,own,private.sacco_session_ref(),'sacco_staff_sync_completed',j.id,jsonb_build_object('person',j.person_id,'roles',j.roles,'native_user',p_user,'reference_kind','auth_session'));
 return jsonb_build_object('id',j.id,'status','completed');
end $$;
