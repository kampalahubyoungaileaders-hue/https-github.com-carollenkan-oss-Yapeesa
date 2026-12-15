-- An organisational switch to managed native staff is permanent. Metadata only;
-- native application users/roles are maintained through the private operator API.
create table private.sacco_managed_staff (
 organisation_id uuid primary key references private.sacco_connection(organisation_id),
 recorded_at timestamptz not null default now()
);
create table private.sacco_staff_sync (
 id uuid primary key, organisation_id uuid not null references private.sacco_connection(organisation_id),
 person_id uuid not null references public.person(id), actor_id uuid not null references public.person(id),
 connection_version uuid not null, office_id text not null check(office_id ~ '^[1-9][0-9]{0,18}$'),
 staff_id text not null check(staff_id ~ '^[1-9][0-9]{0,18}$'), roles text[] not null,
 old_user text, reason text not null check(length(btrim(reason)) between 1 and 500),
 credential text check(length(credential) between 40 and 4000),
 lease uuid, lease_until timestamptz, completed_at timestamptz,
 native_user text, native_username text, recorded_at timestamptz not null default now(),
 check(roles <@ array['manager','accountant','loan_officer','teller','field_officer']::text[]),
 check(cardinality(roles)<=5)
);
create unique index sacco_one_pending_staff_sync on private.sacco_staff_sync(organisation_id,person_id) where completed_at is null;
create index on private.sacco_staff_sync(actor_id);
create index on private.sacco_staff_sync(person_id);
alter table private.sacco_managed_staff enable row level security;
alter table private.sacco_staff_sync enable row level security;
revoke all on private.sacco_managed_staff,private.sacco_staff_sync from public,anon,authenticated;
create trigger immutable_managed_staff before update or delete on private.sacco_managed_staff for each row execute function private.immutable_record();
create function private.sacco_staff_sync(p_action text,p_id uuid default null,p_org uuid default null,p_person uuid default null,p_office text default null,p_staff text default null,p_roles text[] default null,p_reason text default null,p_credential text default null,p_lease uuid default null,p_user text default null,p_username text default null,p_link text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare j private.sacco_staff_sync;c private.sacco_connection;own uuid:=private.current_person();key text;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified platform administrator required' using errcode='42501';end if;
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
 if p_lease is distinct from j.lease or j.lease_until<=now() then raise exception 'Lease expired' using errcode='23505';end if;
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
create function public.sacco_staff_sync(p_action text,p_id uuid default null,p_org uuid default null,p_person uuid default null,p_office text default null,p_staff text default null,p_roles text[] default null,p_reason text default null,p_credential text default null,p_lease uuid default null,p_user text default null,p_username text default null,p_link text default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_staff_sync(p_action,p_id,p_org,p_person,p_office,p_staff,p_roles,p_reason,p_credential,p_lease,p_user,p_username,p_link)$$;
revoke all on function private.sacco_staff_sync(text,uuid,uuid,uuid,text,text,text[],text,text,uuid,text,text,text),public.sacco_staff_sync(text,uuid,uuid,uuid,text,text,text[],text,text,uuid,text,text,text) from public,anon;
grant execute on function private.sacco_staff_sync(text,uuid,uuid,uuid,text,text,text[],text,text,uuid,text,text,text),public.sacco_staff_sync(text,uuid,uuid,uuid,text,text,text[],text,text,uuid,text,text,text) to authenticated;
grant select on private.sacco_managed_staff to yapesa_administrator;

create or replace function private.sacco_admin(p_request uuid,p_device uuid,p_action text,p_org uuid,p_name text,p_country text,p_currency text,p_zone text,p_instance text,p_tenant text,p_person uuid,p_role text,p_enabled boolean,p_reason text,p_endpoint_hash text) returns jsonb language plpgsql security definer set search_path='' as $$declare result jsonb;payload jsonb;target uuid:=p_org;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified administrator required' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'Reason required' using errcode='22023';end if;
 payload:=jsonb_build_object('action',p_action,'org',p_org,'name',p_name,'country',p_country,'currency',p_currency,'zone',p_zone,'instance',p_instance,'tenant',p_tenant,'person',p_person,'role',p_role,'enabled',p_enabled,'reason',p_reason,'endpoint_hash',p_endpoint_hash);
 result:=private.admin_begin(p_request,'sacco_setup',payload);if result is not null then return result;end if;
 if p_action='create' then
  if p_org is not null or length(btrim(p_name)) not between 1 and 200 or p_country !~ '^[A-Z]{2}$' or not exists(select 1 from pg_catalog.pg_timezone_names where name=p_zone) then raise exception 'Invalid SACCO settings' using errcode='22023';end if;
  insert into public.organisation(name,type,country_code,currency,time_zone) values(btrim(p_name),'sacco',p_country,p_currency,p_zone) returning id into target;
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

create or replace function private.sacco_assign_identity(p_request uuid,p_device uuid,p_org uuid,p_person uuid,p_user text,p_username text,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$declare payload jsonb;prior jsonb;old private.fineract_identity;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified administrator required' using errcode='42501';end if;
 if length(btrim(coalesce(p_reason,''))) not between 1 and 500 or not private.staff_ready(p_person) or not exists(select 1 from private.sacco_connection where organisation_id=p_org) then raise exception 'Verified staff and SACCO required' using errcode='22023';end if;
 if exists(select 1 from private.sacco_managed_staff where organisation_id=p_org) then raise exception 'Use managed staff synchronisation' using errcode='23505';end if;
 payload:=jsonb_build_object('org',p_org,'person',p_person,'fineract_user_id',p_user,'username',p_username,'reason',p_reason);
 prior:=private.admin_begin(p_request,'sacco_staff_identity',payload);if prior is not null then return prior;end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_person::text,42));
 select * into old from private.fineract_identity where organisation_id=p_org and person_id=p_person;
 if found and (old.fineract_user_id<>p_user or old.username<>p_username) and exists(select 1 from public.membership where organisation_id=p_org and person_id=p_person and role in ('manager','accountant','loan_officer','teller','field_officer') and starts_at<=now() and (ends_at is null or ends_at>now())) then raise exception 'Revoke staff access before changing the accounting identity' using errcode='22023';end if;
 insert into private.fineract_identity values(p_org,p_person,p_user,p_username) on conflict(organisation_id,person_id) do update set fineract_user_id=excluded.fineract_user_id,username=excluded.username;
 return private.admin_finish(p_request,'sacco_staff_identity',payload,jsonb_build_object('id',p_person),p_org,p_device,p_person);
end $$;
-- Plans and terminal outcomes cannot be edited or deleted, even accidentally.
create function private.sacco_staff_sync_immutable() returns trigger language plpgsql set search_path='' as $$begin
 if tg_op='DELETE' then raise exception 'Staff job history is immutable' using errcode='23505';end if;
 if old.completed_at is not null or (to_jsonb(old)-array['credential','lease','lease_until','completed_at','native_user','native_username']) is distinct from (to_jsonb(new)-array['credential','lease','lease_until','completed_at','native_user','native_username']) then raise exception 'Staff job plan is immutable' using errcode='23505';end if;
 return new;end $$;
create trigger immutable_staff_sync before update or delete on private.sacco_staff_sync for each row execute function private.sacco_staff_sync_immutable();
create policy managed_staff_admin on private.sacco_managed_staff for select to yapesa_administrator using(private.is_platform_admin());
