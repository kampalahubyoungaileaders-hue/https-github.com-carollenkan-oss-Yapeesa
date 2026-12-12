-- Auth may store the same verified E.164 number without its leading plus.
-- Compare only those two exact representations; never drop a country code.
-- Read-only member credentials are individual, client-bound and server sealed.
create table private.sacco_member_proposal (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),
 person_id uuid not null references public.person(id),client_id text not null check(client_id ~ '^[1-9][0-9]{0,18}$'),
 office_id text not null check(office_id ~ '^[1-9][0-9]{0,18}$'),connection_version uuid not null,
 actor_id uuid not null references public.person(id),engine_user text not null,
 evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),reason text not null check(length(btrim(reason)) between 1 and 500),
 review_hash text not null,recorded_at timestamptz not null default now()
);
create table private.sacco_member_decision (
 proposal_id uuid primary key references private.sacco_member_proposal(id),actor_id uuid not null references public.person(id),
 engine_user text not null,approved boolean not null,reason text not null check(length(btrim(reason)) between 1 and 500),recorded_at timestamptz not null default now()
);
create table private.sacco_member_job (
 proposal_id uuid primary key references private.sacco_member_proposal(id),credential text not null check(length(credential) between 40 and 4000),
 lease uuid,lease_until timestamptz
);
create table private.sacco_member_grant (
 proposal_id uuid primary key references private.sacco_member_proposal(id),native_user text not null check(native_user ~ '^[1-9][0-9]{0,18}$'),
 username text not null,credential text not null check(length(credential) between 40 and 4000),recorded_at timestamptz not null default now()
);
create table private.sacco_member_revocation (
 proposal_id uuid primary key references private.sacco_member_proposal(id),actor_id uuid not null references public.person(id),reason text not null check(length(btrim(reason)) between 1 and 500),recorded_at timestamptz not null default now()
);
create table private.sacco_member_native_revocation (
 proposal_id uuid primary key references private.sacco_member_proposal(id),actor_id uuid not null references public.person(id),native_user text,recorded_at timestamptz not null default now()
);
create index on private.sacco_member_native_revocation(actor_id);
create index on private.sacco_member_proposal(organisation_id,person_id,connection_version);
create index on private.sacco_member_proposal(organisation_id,client_id);
create index on private.sacco_member_proposal(actor_id);
create index on private.sacco_member_decision(actor_id);
create index on private.sacco_member_revocation(actor_id);
do $$declare name text;begin foreach name in array array['sacco_member_proposal','sacco_member_decision','sacco_member_grant','sacco_member_revocation','sacco_member_native_revocation','sacco_member_job'] loop
 execute format('alter table private.%I enable row level security',name);
 execute format('revoke all on private.%I from public,anon,authenticated',name);
 if name<>'sacco_member_job' then execute format('create trigger immutable_member_access before update or delete on private.%I for each row execute function private.immutable_record()',name);end if;
end loop;end $$;
create function private.sacco_member_access(p_org uuid,p_user text,p_action text,p_id uuid default null,p_person uuid default null,p_client text default null,p_office text default null,p_evidence text default null,p_reason text default null,p_hash text default null,p_approved boolean default null,p_credential text default null,p_lease uuid default null,p_native_user text default null,p_username text default null,p_link text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;own uuid:=private.current_person();p private.sacco_member_proposal;d private.sacco_member_decision;j private.sacco_member_job;h text;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or not private.sacco_staff(p_org) or not private.has_role(p_org,array['manager']) or not private.sacco_review_actor(p_org,own,p_user,v,true,private.sacco_session_ref()) then raise exception 'Current linked manager required' using errcode='42501';end if;
 if p_action='list' then return coalesce((select jsonb_agg(jsonb_build_object('id',q.id,'person',q.person_id,'name',a.display_name,'client',q.client_id,'office',q.office_id,'evidence_hash',q.evidence_hash,'reason',q.reason,'review_hash',q.review_hash,'actor',q.actor_id,'created',q.recorded_at,'decision_note',d0.reason,'reviewer',d0.actor_id,'status',case when r.proposal_id is not null then 'revoked' when g.proposal_id is not null then 'active' when d0.approved=false then 'rejected' when d0.approved then 'approved' else 'awaiting_review' end,'native_cleanup',exists(select 1 from private.sacco_member_native_revocation nr where nr.proposal_id=q.id),'can_review',d0.proposal_id is null and q.actor_id<>own and q.engine_user<>p_user) order by q.recorded_at desc) from (select * from private.sacco_member_proposal where organisation_id=p_org and connection_version=v order by recorded_at desc limit 100) q join public.person a on a.id=q.person_id left join private.sacco_member_decision d0 on d0.proposal_id=q.id left join private.sacco_member_grant g on g.proposal_id=q.id left join private.sacco_member_revocation r on r.proposal_id=q.id),'[]'::jsonb);end if;
 if p_id is null then raise exception 'Member access reference required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,108));
 select * into p from private.sacco_member_proposal where id=p_id and organisation_id=p_org and connection_version=v;
 if p_action='propose' then
  if p_person is null or p_client is null or p_client !~ '^[1-9][0-9]{0,18}$' or p_office is null or p_office !~ '^[1-9][0-9]{0,18}$' or p_evidence is null or p_evidence !~ '^[a-f0-9]{64}$' or p_reason is null or length(btrim(p_reason)) not between 1 and 500 or not exists(select 1 from public.person a join auth.users u on u.id=a.auth_user_id where a.id=p_person and (u.phone=a.phone or u.phone=substring(a.phone from 2)) and u.phone_confirmed_at is not null) then raise exception 'Verified member account and current client evidence required' using errcode='22023';end if;
  h:=encode(extensions.digest(jsonb_build_object('org',p_org,'version',v,'person',p_person,'client',p_client,'office',p_office,'evidence',p_evidence,'reason',btrim(p_reason),'actor',own,'engine_user',p_user)::text,'sha256'),'hex');
  if p.id is not null then if p.review_hash<>h then raise exception 'Member proposal reference conflict' using errcode='23505';end if;return jsonb_build_object('id',p.id,'status','awaiting_review','review_hash',h);end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_person::text,109));
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_client,110));
  if exists(select 1 from private.sacco_member_proposal q left join private.sacco_member_decision d0 on d0.proposal_id=q.id where q.organisation_id=p_org and q.connection_version=v and (q.person_id=p_person or q.client_id=p_client) and d0.approved is distinct from false and not exists(select 1 from private.sacco_member_revocation r where r.proposal_id=q.id)) then raise exception 'Existing member binding or unresolved proposal' using errcode='23505';end if;
  insert into private.sacco_member_proposal(id,organisation_id,person_id,client_id,office_id,connection_version,actor_id,engine_user,evidence_hash,reason,review_hash) values(p_id,p_org,p_person,p_client,p_office,v,own,p_user,p_evidence,btrim(p_reason),h);
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'member_access_proposed',p_id,jsonb_build_object('person',p_person,'client',p_client,'review_hash',h,'reference_kind','auth_session'));
  return jsonb_build_object('id',p_id,'status','awaiting_review','review_hash',h);
 end if;
 if p.id is null then raise exception 'Member proposal not found' using errcode='22023';end if;
 if p_action='get' then return jsonb_build_object('id',p.id,'person',p.person_id,'client',p.client_id,'office',p.office_id,'evidence_hash',p.evidence_hash,'review_hash',p.review_hash,'version',p.connection_version,'person_name',(select display_name from public.person where id=p.person_id),'person_phone',(select phone from public.person where id=p.person_id));end if;
 if p_action='cleanup_context' then
  if exists(select 1 from private.sacco_member_job where proposal_id=p.id and lease_until>now()) then raise exception 'Provisioning still in flight' using errcode='23505';end if;
  if not exists(select 1 from private.sacco_member_revocation where proposal_id=p.id) then raise exception 'Revoke online access first' using errcode='42501';end if;
  return jsonb_build_object('id',p.id,'person',p.person_id,'client',p.client_id,'version',v,'organisation',p_org,'office',p.office_id,'instance',(select instance_key from private.sacco_connection where organisation_id=p_org),'tenant',(select tenant_id from private.sacco_connection where organisation_id=p_org),'endpoint_hash',(select endpoint_hash from private.sacco_connection where organisation_id=p_org),'native_user',(select native_user from private.sacco_member_grant where proposal_id=p.id),'job_secret',(select credential from private.sacco_member_job where proposal_id=p.id));
 end if;
 if p_action='cleanup_finish' then
  if not exists(select 1 from private.sacco_member_revocation where proposal_id=p.id) or p_username is distinct from 'ym_'||replace(p.id::text,'-','') or exists(select 1 from private.sacco_member_grant where proposal_id=p.id and native_user is distinct from p_native_user) then raise exception 'Native revocation evidence changed' using errcode='23505';end if;
  insert into private.sacco_member_native_revocation values(p.id,own,p_native_user,now()) on conflict do nothing;
  delete from private.sacco_member_job where proposal_id=p.id;
  return jsonb_build_object('id',p.id,'status','revoked','native_cleanup',true);
 end if;
 if p_action='revoke' then
  if p_reason is null or length(btrim(p_reason)) not between 1 and 500 then raise exception 'Revocation reason required' using errcode='22023';end if;
  insert into private.sacco_member_revocation values(p.id,own,btrim(p_reason),now()) on conflict do nothing;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'member_access_revoked',p.id,jsonb_build_object('person',p.person_id,'reference_kind','auth_session'));
  return jsonb_build_object('id',p.id,'status','revoked');
 end if;
 if exists(select 1 from private.sacco_member_revocation where proposal_id=p.id) then raise exception 'Member access revoked' using errcode='42501';end if;
 if not private.sacco_review_actor(p_org,p.actor_id,p.engine_user,v,true) then raise exception 'Proposing manager no longer eligible' using errcode='42501';end if;
 select * into d from private.sacco_member_decision where proposal_id=p.id;
 if p_action='decide' then
  if p_reason is null or length(btrim(p_reason)) not between 1 and 500 then raise exception 'Review explanation required' using errcode='22023';end if;
  if p_approved is null or p.actor_id=own or p.engine_user=p_user or p_hash is distinct from p.review_hash or (p_approved and p_evidence is distinct from p.evidence_hash) then raise exception 'Independent current identity review required' using errcode='42501';end if;
  if d.proposal_id is not null then if d.actor_id<>own or d.engine_user<>p_user or d.approved<>p_approved or d.reason<>btrim(p_reason) then raise exception 'Member proposal already decided' using errcode='23505';end if;
  else insert into private.sacco_member_decision values(p.id,own,p_user,p_approved,btrim(p_reason),now());
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'member_access_reviewed',p.id,jsonb_build_object('approved',p_approved,'review_hash',p.review_hash,'reference_kind','auth_session'));end if;
  return jsonb_build_object('id',p.id,'status',case when p_approved then 'approved' else 'rejected' end);
 end if;
 if d.approved is distinct from true or not private.sacco_review_actor(p_org,d.actor_id,d.engine_user,v,true) then raise exception 'Current independent approval required' using errcode='42501';end if;
 if exists(select 1 from private.sacco_member_grant where proposal_id=p.id) then return jsonb_build_object('id',p.id,'status','active');end if;
 if p_action='claim' then
  select * into j from private.sacco_member_job where proposal_id=p.id;
  if p_lease is null or p_credential is null or length(p_credential) not between 40 and 4000 or j.lease_until>now() then raise exception 'Member provisioning running or invalid claim' using errcode='23505';end if;
  insert into private.sacco_member_job values(p.id,p_credential,p_lease,now()+interval '10 minutes') on conflict(proposal_id) do update set lease=excluded.lease,lease_until=excluded.lease_until returning * into j;
  return jsonb_build_object('id',p.id,'status','claimed','person',p.person_id,'organisation',p_org,'client',p.client_id,'office',p.office_id,'version',v,'evidence_hash',p.evidence_hash,'credential',j.credential,'instance',(select instance_key from private.sacco_connection where organisation_id=p_org),'tenant',(select tenant_id from private.sacco_connection where organisation_id=p_org),'endpoint_hash',(select endpoint_hash from private.sacco_connection where organisation_id=p_org));
 end if;
 select * into j from private.sacco_member_job where proposal_id=p.id;
 if p_lease is distinct from j.lease or j.lease_until is null or j.lease_until<=now() then raise exception 'Member provisioning lease expired' using errcode='23505';end if;
 if p_action='release' then update private.sacco_member_job set lease_until=null where proposal_id=p.id;return jsonb_build_object('id',p.id,'status','approved');end if;
 if p_action<>'finish' or p_evidence is distinct from p.evidence_hash or p_native_user is null or p_native_user !~ '^[1-9][0-9]{0,18}$' or p_username is distinct from 'ym_'||replace(p.id::text,'-','') or p_link is null or length(p_link) not between 40 and 4000 then raise exception 'Verified native self-service identity required' using errcode='22023';end if;
 if not exists(select 1 from public.person a join auth.users u on u.id=a.auth_user_id where a.id=p.person_id and (u.phone=a.phone or u.phone=substring(a.phone from 2)) and u.phone_confirmed_at is not null) then raise exception 'Member identity no longer verified' using errcode='42501';end if;
 insert into private.sacco_member_grant values(p.id,p_native_user,p_username,p_link,now());
 insert into public.membership(person_id,organisation_id,role) values(p.person_id,p_org,'member') on conflict(person_id,organisation_id,role) do update set starts_at=now(),ends_at=null;
 delete from private.sacco_member_job where proposal_id=p.id;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'member_access_activated',p.id,jsonb_build_object('person',p.person_id,'client',p.client_id,'reference_kind','auth_session'));
 return jsonb_build_object('id',p.id,'status','active');
end $$;
create function public.sacco_member_access(p_org uuid,p_user text,p_action text,p_id uuid default null,p_person uuid default null,p_client text default null,p_office text default null,p_evidence text default null,p_reason text default null,p_hash text default null,p_approved boolean default null,p_credential text default null,p_lease uuid default null,p_native_user text default null,p_username text default null,p_link text default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_member_access(p_org,p_user,p_action,p_id,p_person,p_client,p_office,p_evidence,p_reason,p_hash,p_approved,p_credential,p_lease,p_native_user,p_username,p_link)$$;
revoke all on function private.sacco_member_access(uuid,text,text,uuid,uuid,text,text,text,text,text,boolean,text,uuid,text,text,text),public.sacco_member_access(uuid,text,text,uuid,uuid,text,text,text,text,text,boolean,text,uuid,text,text,text) from public,anon;
grant execute on function private.sacco_member_access(uuid,text,text,uuid,uuid,text,text,text,text,text,boolean,text,uuid,text,text,text),public.sacco_member_access(uuid,text,text,uuid,uuid,text,text,text,text,text,boolean,text,uuid,text,text,text) to authenticated;
create function private.sacco_member_context(p_org uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$declare result jsonb;begin
 if not private.gateway_allowed() or not private.session_active(false) then raise exception 'Signed-in member required' using errcode='42501';end if;
 if p_org is null then return coalesce((select jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'currency',o.currency,'kind',o.type) order by o.name) from private.sacco_member_proposal p join private.sacco_member_grant g on g.proposal_id=p.id join private.sacco_connection c on c.organisation_id=p.organisation_id and c.version=p.connection_version join public.organisation o on o.id=p.organisation_id and o.status='active' where p.person_id=private.current_person() and private.has_role(p.organisation_id,array['member']) and not exists(select 1 from private.sacco_member_revocation r where r.proposal_id=p.id)),'[]'::jsonb);end if;
 select jsonb_build_object('organisation_name',o.name,'binding',p.id,'person',p.person_id,'client',p.client_id,'version',c.version,'instance',c.instance_key,'tenant',c.tenant_id,'endpoint_hash',c.endpoint_hash,'user',g.native_user,'username',g.username,'credential',g.credential) into result from private.sacco_member_proposal p join private.sacco_member_grant g on g.proposal_id=p.id join private.sacco_connection c on c.organisation_id=p.organisation_id and c.version=p.connection_version join public.organisation o on o.id=p.organisation_id and o.status='active' where p.person_id=private.current_person() and private.has_role(p.organisation_id,array['member']) and p.organisation_id=p_org and not exists(select 1 from private.sacco_member_revocation r where r.proposal_id=p.id);
 if result is null then raise exception 'No current member binding' using errcode='42501';end if;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),nullif(auth.jwt()->>'session_id','')::uuid,'member_account_access',(result->>'binding')::uuid,jsonb_build_object('reference_kind','auth_session'));
 return result;
end $$;
create function public.sacco_member_context(p_org uuid default null) returns jsonb language sql security invoker set search_path='' as $$select private.sacco_member_context(p_org)$$;
revoke all on function private.sacco_member_context(uuid),public.sacco_member_context(uuid) from public,anon;
grant execute on function private.sacco_member_context(uuid),public.sacco_member_context(uuid) to authenticated;
create function private.sacco_member_candidate(p_org uuid,p_user text,p_phone text) returns jsonb language plpgsql security definer set search_path='' as $$declare v uuid;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or not private.sacco_staff(p_org) or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,true,private.sacco_session_ref()) then raise exception 'Current linked manager required' using errcode='42501';end if;
 if p_phone is null or p_phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'Exact verified phone required' using errcode='22023';end if;
 return (select jsonb_build_object('id',p.id,'name',p.display_name,'phone',p.phone) from public.person p join auth.users u on u.id=p.auth_user_id where p.phone=p_phone and (u.phone=p.phone or u.phone=substring(p.phone from 2)) and u.phone_confirmed_at is not null);
end $$;
create function public.sacco_member_candidate(p_org uuid,p_user text,p_phone text) returns jsonb language sql security invoker set search_path='' as $$select private.sacco_member_candidate(p_org,p_user,p_phone)$$;
revoke all on function private.sacco_member_candidate(uuid,text,text),public.sacco_member_candidate(uuid,text,text) from public,anon;
grant execute on function private.sacco_member_candidate(uuid,text,text),public.sacco_member_candidate(uuid,text,text) to authenticated;
