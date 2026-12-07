-- Configured institutional retention only; no statutory period is invented.
-- Only encrypted payloads are removed. Metadata, hashes and decisions survive.
create table private.sacco_kyc_retention_policy (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),
 country_code text not null,minimum_days integer not null check(minimum_days between 0 and 36500),
 policy_reference text not null check(length(btrim(policy_reference)) between 1 and 500),reason text not null check(length(btrim(reason)) between 1 and 500),
 actor_id uuid not null references public.person(id),recorded_at timestamptz not null default now(),revision bigint generated always as identity unique
);
create index on private.sacco_kyc_retention_policy(organisation_id,recorded_at desc,id desc);
create index on private.sacco_kyc_retention_policy(actor_id);
create table private.sacco_kyc_hold (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),connection_version uuid not null,client_id text not null,
 actor_id uuid not null references public.person(id),engine_user text not null,reason text not null check(length(btrim(reason)) between 1 and 500),recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_hold(organisation_id,connection_version,client_id);
create index on private.sacco_kyc_hold(actor_id);
create table private.sacco_kyc_hold_release (
 hold_id uuid primary key references private.sacco_kyc_hold(id),actor_id uuid not null references public.person(id),engine_user text not null,
 reason text not null check(length(btrim(reason)) between 1 and 500),recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_hold_release(actor_id);
create table private.sacco_kyc_disposal (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),connection_version uuid not null,client_id text not null,
 policy_id uuid not null references private.sacco_kyc_retention_policy(id),actor_id uuid not null references public.person(id),engine_user text not null,
 closed_on date not null,evidence_hash text not null,eligible_on date not null,bundle jsonb not null,review_hash text not null,
 reason text not null check(length(btrim(reason)) between 1 and 500),recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_disposal(organisation_id,connection_version,client_id,recorded_at desc);
create index on private.sacco_kyc_disposal(policy_id);
create index on private.sacco_kyc_disposal(actor_id);
create table private.sacco_kyc_disposal_decision (
 proposal_id uuid primary key references private.sacco_kyc_disposal(id),actor_id uuid not null references public.person(id),engine_user text not null,
 approved boolean not null,note text not null check(length(btrim(note)) between 1 and 500),documents_removed integer not null,profiles_removed integer not null,
 recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_disposal_decision(actor_id);
do $$declare name text;begin foreach name in array array['sacco_kyc_retention_policy','sacco_kyc_hold','sacco_kyc_hold_release','sacco_kyc_disposal','sacco_kyc_disposal_decision'] loop
 execute format('alter table private.%I enable row level security',name);execute format('revoke all on private.%I from public,anon,authenticated',name);
 execute format('create trigger immutable_kyc_retention before update or delete on private.%I for each row execute function private.immutable_record()',name);
end loop;end $$;

create function private.sacco_kyc_policy(p_org uuid,p_id uuid default null,p_days integer default null,p_reference text default null,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$declare policy private.sacco_kyc_retention_policy;country text;begin
 if not private.gateway_allowed() or not private.is_platform_admin() then raise exception 'Verified platform administrator required' using errcode='42501';end if;
 select o.country_code into country from public.organisation o join private.sacco_connection c on c.organisation_id=o.id where o.id=p_org and o.status='active' and o.type in ('sacco','lender');
 if country is null then raise exception 'Active institution required' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,115));
 if p_id is not null then
  if p_days is null or p_days not between 0 and 36500 or p_reference is null or p_reason is null or length(btrim(p_reference)) not between 1 and 500 or length(btrim(p_reason)) not between 1 and 500 then raise exception 'Approved policy reference, period and reason required' using errcode='22023';end if;
  select * into policy from private.sacco_kyc_retention_policy where id=p_id;
  if policy.id is not null then
   if policy.organisation_id<>p_org or policy.actor_id<>private.current_person() or policy.minimum_days<>p_days or policy.country_code<>country or policy.policy_reference<>btrim(p_reference) or policy.reason<>btrim(p_reason) then raise exception 'Policy reference conflict' using errcode='23505';end if;
   return to_jsonb(policy)-'organisation_id';
  end if;
  insert into private.sacco_kyc_retention_policy(id,organisation_id,country_code,minimum_days,policy_reference,reason,actor_id,recorded_at) values(p_id,p_org,country,p_days,btrim(p_reference),btrim(p_reason),private.current_person(),clock_timestamp()) returning * into policy;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'kyc_retention_policy',p_id,jsonb_build_object('minimum_days',p_days,'reference_hash',encode(extensions.digest(btrim(p_reference),'sha256'),'hex'),'reference_kind','auth_session'));
  return to_jsonb(policy)-'organisation_id';
 end if;
 select * into policy from private.sacco_kyc_retention_policy where organisation_id=p_org order by revision desc limit 1;
 return case when policy.id is null or policy.country_code is distinct from country then null else to_jsonb(policy)-'organisation_id' end;
end $$;
create function public.sacco_kyc_policy(p_org uuid,p_id uuid default null,p_days integer default null,p_reference text default null,p_reason text default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_kyc_policy(p_org,p_id,p_days,p_reference,p_reason)$$;
revoke all on function private.sacco_kyc_policy(uuid,uuid,integer,text,text),public.sacco_kyc_policy(uuid,uuid,integer,text,text) from public,anon;
grant execute on function private.sacco_kyc_policy(uuid,uuid,integer,text,text),public.sacco_kyc_policy(uuid,uuid,integer,text,text) to authenticated;

-- Callers hold the existing organisation lock (115). Do not also take the
-- submission lock (116): legacy submission creation takes it before this lock.
create function private.sacco_kyc_bundle(p_org uuid,p_version uuid,p_client text) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
 'documents',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'hash',d.file_hash,'metadata',d.metadata_hash,'recorded_at',d.recorded_at) order by d.id) from private.sacco_kyc_document d join private.sacco_kyc_document_content c on c.document_id=d.id where d.organisation_id=p_org and d.connection_version=p_version and d.client_id=p_client),'[]'::jsonb),
 'profiles',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'hash',s.profile_hash,'metadata',s.metadata_hash,'recorded_at',s.recorded_at) order by s.id) from private.sacco_kyc_submission s join private.sacco_kyc_profile_content c on c.submission_id=s.id where s.organisation_id=p_org and s.connection_version=p_version and s.client_id=p_client),'[]'::jsonb),
 'last_activity',(select max(at_date) from (
 select recorded_at at_date from private.sacco_kyc_document where organisation_id=p_org and connection_version=p_version and client_id=p_client
 union all select recorded_at from private.sacco_kyc_submission where organisation_id=p_org and connection_version=p_version and client_id=p_client
 union all select r.recorded_at from private.sacco_kyc_review r join private.sacco_kyc_submission s on s.id=r.submission_id where s.organisation_id=p_org and s.connection_version=p_version and s.client_id=p_client) activity))
$$;
revoke all on function private.sacco_kyc_bundle(uuid,uuid,text) from public,anon,authenticated;

create function private.sacco_kyc_retention(p_org uuid,p_client text,p_user text,p_action text,p_id uuid default null,p_reason text default null,p_evidence text default null,p_closed date default null,p_hash text default null,p_approved boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare own uuid:=private.current_person();v uuid;zone text;country text;today date;policy private.sacco_kyc_retention_policy;proposal private.sacco_kyc_disposal;decision private.sacco_kyc_disposal_decision;hold private.sacco_kyc_hold;released private.sacco_kyc_hold_release;bundle jsonb;eligible date;digest text;documents integer:=0;profiles integer:=0;held boolean;pending boolean;view_hash text;begin
 select c.version,o.time_zone,o.country_code into v,zone,country from private.sacco_connection c join public.organisation o on o.id=c.organisation_id and o.status='active' where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_staff(p_org) or not private.sacco_review_actor(p_org,own,p_user,v,true,private.sacco_session_ref()) then raise exception 'Current individually linked verified manager required' using errcode='42501';end if;
 if p_action is null or p_action not in ('list','get','hold','release_hold','propose','decide') or p_client is null or p_client !~ '^[1-9][0-9]{0,18}$' then raise exception 'Valid retention action and client required' using errcode='22023';end if;
 today:=(now() at time zone zone)::date;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,115));
 select * into policy from private.sacco_kyc_retention_policy where organisation_id=p_org order by revision desc limit 1;
 bundle:=private.sacco_kyc_bundle(p_org,v,p_client);
 if p_closed is not null and policy.id is not null then eligible:=greatest(p_closed,(nullif(bundle->>'last_activity','')::timestamptz at time zone zone)::date)+policy.minimum_days;end if;
 held:=exists(select 1 from private.sacco_kyc_hold h where h.organisation_id=p_org and h.connection_version=v and h.client_id=p_client and not exists(select 1 from private.sacco_kyc_hold_release r where r.hold_id=h.id));
 pending:=exists(select 1 from private.sacco_kyc_native_attempt a join private.sacco_kyc_submission s on s.id=a.submission_id where s.organisation_id=p_org and s.connection_version=v and s.client_id=p_client and not exists(select 1 from private.sacco_kyc_native_receipt r where r.submission_id=a.submission_id));
 view_hash:=encode(extensions.digest(jsonb_build_object('policy',policy.id,'closed_on',p_closed,'eligible_on',eligible,'evidence',p_evidence,'bundle',bundle)::text,'sha256'),'hex');
 if p_action='list' then
  return jsonb_build_object('view_hash',view_hash,'policy',case when policy.country_code=country then to_jsonb(policy)-'organisation_id' else null end,'closed_on',p_closed,'eligible_on',eligible,'today',today,'held',held,'native_pending',pending,'bundle',bundle,
   'can_propose',coalesce(policy.id is not null and policy.country_code=country and eligible<=today and p_closed<=today and not held and not pending and (jsonb_array_length(bundle->'documents')+jsonb_array_length(bundle->'profiles')>0),false),
   'holds',coalesce((select jsonb_agg(jsonb_build_object('id',h.id,'actor',h.actor_id,'reason',h.reason,'recorded_at',h.recorded_at,'released',r.hold_id is not null,'release_reason',r.reason,'can_release',r.hold_id is null and h.actor_id<>own and h.engine_user<>p_user) order by h.recorded_at desc) from private.sacco_kyc_hold h left join private.sacco_kyc_hold_release r on r.hold_id=h.id where h.organisation_id=p_org and h.connection_version=v and h.client_id=p_client),'[]'::jsonb),
   'proposals',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'actor',p.actor_id,'reason',p.reason,'closed_on',p.closed_on,'eligible_on',p.eligible_on,'recorded_at',p.recorded_at,'review_hash',p.review_hash,'policy_id',p.policy_id,'bundle',p.bundle,'status',case when d.approved then 'approved' when d.approved=false then 'rejected' else 'awaiting_review' end,'note',d.note,'documents_removed',d.documents_removed,'profiles_removed',d.profiles_removed,'can_review',d.proposal_id is null and p.actor_id<>own and p.engine_user<>p_user and not exists(select 1 from private.sacco_member_proposal m join private.sacco_member_grant g on g.proposal_id=m.id where m.organisation_id=p_org and m.connection_version=v and m.client_id=p_client and m.person_id=own)) order by p.recorded_at desc) from (select * from private.sacco_kyc_disposal where organisation_id=p_org and connection_version=v and client_id=p_client order by recorded_at desc limit 50) p left join private.sacco_kyc_disposal_decision d on d.proposal_id=p.id),'[]'::jsonb));
 end if;
 if p_id is null then raise exception 'Request reference required' using errcode='22023';end if;
 if p_action='hold' then
  if p_reason is null or length(btrim(p_reason)) not between 1 and 500 then raise exception 'Hold reason required' using errcode='22023';end if;
  select * into hold from private.sacco_kyc_hold where id=p_id;
  if hold.id is not null then
   if hold.organisation_id<>p_org or hold.connection_version<>v or hold.client_id<>p_client or hold.actor_id<>own or hold.engine_user<>p_user or hold.reason<>btrim(p_reason) then raise exception 'Hold reference conflict' using errcode='23505';end if;
  else
   insert into private.sacco_kyc_hold values(p_id,p_org,v,p_client,own,p_user,btrim(p_reason),now());
   insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_retention_hold',p_id,jsonb_build_object('client',p_client,'reason_hash',encode(extensions.digest(btrim(p_reason),'sha256'),'hex'),'reference_kind','auth_session'));
  end if;
  return jsonb_build_object('id',p_id,'status','held');
 end if;
 if p_action='release_hold' then
  select * into hold from private.sacco_kyc_hold where id=p_id and organisation_id=p_org and connection_version=v and client_id=p_client;
  if hold.id is null or hold.actor_id=own or hold.engine_user=p_user or p_reason is null or length(btrim(p_reason)) not between 1 and 500 then raise exception 'Different manager and release reason required' using errcode='42501';end if;
  select * into released from private.sacco_kyc_hold_release where hold_id=p_id;
  if released.hold_id is not null then
   if released.actor_id<>own or released.engine_user<>p_user or released.reason<>btrim(p_reason) then raise exception 'Hold already released' using errcode='23505';end if;
  else
   insert into private.sacco_kyc_hold_release values(p_id,own,p_user,btrim(p_reason),now());
   insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_hold_released',p_id,jsonb_build_object('reference_kind','auth_session'));
  end if;
  return jsonb_build_object('id',p_id,'status','released');
 end if;
 select * into proposal from private.sacco_kyc_disposal where id=p_id and organisation_id=p_org and connection_version=v and client_id=p_client;
 if p_action='get' then
  if proposal.id is null then raise exception 'Disposal proposal unavailable' using errcode='42501';end if;
  return (to_jsonb(proposal)-'organisation_id')||jsonb_build_object('policy',(select to_jsonb(x)-'organisation_id' from private.sacco_kyc_retention_policy x where x.id=proposal.policy_id),'can_approve',coalesce(proposal.actor_id<>own and proposal.engine_user<>p_user and policy.id=proposal.policy_id and policy.country_code=country and proposal.evidence_hash=p_evidence and proposal.closed_on=p_closed and bundle=proposal.bundle and eligible=proposal.eligible_on and eligible<=today and not held and not pending,false),'decided',exists(select 1 from private.sacco_kyc_disposal_decision where proposal_id=p_id));
 end if;
 if p_action='propose' then
  if proposal.id is not null then
   if proposal.actor_id<>own or proposal.engine_user<>p_user or proposal.reason is distinct from btrim(p_reason) then raise exception 'Disposal reference conflict' using errcode='23505';end if;
   return jsonb_build_object('id',p_id,'review_hash',proposal.review_hash);
  end if;
  if exists(select 1 from private.sacco_kyc_disposal where id=p_id) then raise exception 'Disposal reference conflict' using errcode='23505';end if;
  if p_hash is distinct from view_hash or policy.id is null or policy.country_code<>country or p_evidence is null or p_evidence !~ '^[a-f0-9]{64}$' or p_closed is null or p_closed>today or eligible>today or held or pending or p_reason is null or length(btrim(p_reason)) not between 1 and 500 or (jsonb_array_length(bundle->'documents')+jsonb_array_length(bundle->'profiles')=0) then raise exception 'Eligible closed client, current policy and unheld settled evidence required' using errcode='23505';end if;
  if (select count(*) from private.sacco_kyc_disposal p where p.organisation_id=p_org and p.connection_version=v and p.client_id=p_client and not exists(select 1 from private.sacco_kyc_disposal_decision d where d.proposal_id=p.id))>=5 then raise exception 'Resolve pending disposal reviews first' using errcode='23505';end if;
  digest:=encode(extensions.digest(jsonb_build_object('org',p_org,'version',v,'client',p_client,'policy',policy.id,'closed_on',p_closed,'eligible_on',eligible,'evidence',p_evidence,'bundle',bundle,'actor',own,'user',p_user,'reason',btrim(p_reason))::text,'sha256'),'hex');
  insert into private.sacco_kyc_disposal values(p_id,p_org,v,p_client,policy.id,own,p_user,p_closed,p_evidence,eligible,bundle,digest,btrim(p_reason),now());
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_disposal_proposed',p_id,jsonb_build_object('review_hash',digest,'reference_kind','auth_session'));
  return jsonb_build_object('id',p_id,'review_hash',digest);
 end if;
 if exists(select 1 from private.sacco_kyc_document where organisation_id=p_org and connection_version=v and client_id=p_client and subject_person=own) or exists(select 1 from private.sacco_kyc_submission where organisation_id=p_org and connection_version=v and client_id=p_client and subject_person=own) or proposal.id is null or proposal.actor_id=own or proposal.engine_user=p_user or proposal.review_hash is distinct from p_hash or p_approved is null or p_reason is null or length(btrim(p_reason)) not between 1 and 500 or exists(select 1 from private.sacco_member_proposal m join private.sacco_member_grant g on g.proposal_id=m.id where m.organisation_id=p_org and m.connection_version=v and m.client_id=p_client and m.person_id=own) then raise exception 'Independent manager, exact proposal and review note required' using errcode='42501';end if;
 select * into decision from private.sacco_kyc_disposal_decision where proposal_id=p_id;
 if decision.proposal_id is not null then
  if decision.actor_id<>own or decision.engine_user<>p_user or decision.approved<>p_approved or decision.note<>btrim(p_reason) then raise exception 'Disposal already decided' using errcode='23505';end if;
  return to_jsonb(decision)-'actor_id'-'engine_user';
 end if;
 if p_approved then
  if policy.id is distinct from proposal.policy_id or policy.country_code<>country or p_evidence is distinct from proposal.evidence_hash or p_closed is distinct from proposal.closed_on or eligible is distinct from proposal.eligible_on or eligible is null or eligible>today or p_closed>today or held or pending or bundle is distinct from proposal.bundle then raise exception 'Policy, identity, holds, settlement or evidence changed' using errcode='23505';end if;
  delete from private.sacco_kyc_profile_content c where exists(select 1 from jsonb_array_elements(proposal.bundle->'profiles') x where (x->>'id')::uuid=c.submission_id);get diagnostics profiles=row_count;
  delete from private.sacco_kyc_document_content c where exists(select 1 from jsonb_array_elements(proposal.bundle->'documents') x where (x->>'id')::uuid=c.document_id);get diagnostics documents=row_count;
 end if;
 insert into private.sacco_kyc_disposal_decision values(p_id,own,p_user,p_approved,btrim(p_reason),documents,profiles,now()) returning * into decision;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_disposal_decided',p_id,jsonb_build_object('review_hash',proposal.review_hash,'approved',p_approved,'documents_removed',documents,'profiles_removed',profiles,'reference_kind','auth_session'));
 return to_jsonb(decision)-'actor_id'-'engine_user';
end $$;
create function public.sacco_kyc_retention(p_org uuid,p_client text,p_user text,p_action text,p_id uuid default null,p_reason text default null,p_evidence text default null,p_closed date default null,p_hash text default null,p_approved boolean default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_kyc_retention(p_org,p_client,p_user,p_action,p_id,p_reason,p_evidence,p_closed,p_hash,p_approved)$$;
revoke all on function private.sacco_kyc_retention(uuid,text,text,text,uuid,text,text,date,text,boolean),public.sacco_kyc_retention(uuid,text,text,text,uuid,text,text,date,text,boolean) from public,anon;
grant execute on function private.sacco_kyc_retention(uuid,text,text,text,uuid,text,text,date,text,boolean),public.sacco_kyc_retention(uuid,text,text,text,uuid,text,text,date,text,boolean) to authenticated;

-- Serialize evidence creation/review/native admission with erasure. An earlier
-- submission may be waiting for this lock: recheck its documents after waiting.
create function private.kyc_payload_admission() returns trigger language plpgsql security definer set search_path='' as $$
declare s private.sacco_kyc_submission;d private.sacco_kyc_document;begin
 if tg_table_name='sacco_kyc_document_content' then
  select * into strict d from private.sacco_kyc_document where id=new.document_id;
  perform pg_advisory_xact_lock(hashtextextended(d.organisation_id::text,115));return new;
 end if;
 select * into strict s from private.sacco_kyc_submission where id=new.submission_id;
 perform pg_advisory_xact_lock(hashtextextended(s.organisation_id::text,115));
 if tg_table_name='sacco_kyc_review' then if not new.approved then return new;end if;end if;
 if exists(select 1 from unnest(s.document_ids) id where not exists(select 1 from private.sacco_kyc_document_content c where c.document_id=id)) or (tg_table_name<>'sacco_kyc_profile_content' and not exists(select 1 from private.sacco_kyc_profile_content c where c.submission_id=s.id)) then raise exception 'KYC payload removed before admission' using errcode='23505';end if;
 return new;
end $$;
revoke all on function private.kyc_payload_admission() from public,anon,authenticated;
create trigger kyc_document_admission before insert on private.sacco_kyc_document_content for each row execute function private.kyc_payload_admission();
create trigger kyc_profile_admission before insert on private.sacco_kyc_profile_content for each row execute function private.kyc_payload_admission();
create trigger kyc_review_admission before insert on private.sacco_kyc_review for each row execute function private.kyc_payload_admission();
create trigger kyc_native_admission before insert on private.sacco_kyc_native_attempt for each row execute function private.kyc_payload_admission();
