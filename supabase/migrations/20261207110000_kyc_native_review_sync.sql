-- Native KYC review references: append-only dispatch and observed receipts.
-- The privileged operator may install the fixed schema, but only the actual
-- reviewing manager dispatches a client row using their individual native user.
create table private.sacco_kyc_native_attempt (
 submission_id uuid primary key references private.sacco_kyc_review(submission_id),
 dispatch_id uuid not null unique,actor_id uuid not null references public.person(id),engine_user text not null,
 row_data jsonb not null,row_hash text not null,recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_native_attempt(actor_id);
create table private.sacco_kyc_native_receipt (
 submission_id uuid primary key references private.sacco_kyc_native_attempt(submission_id),
 native_id text not null check(native_id ~ '^[1-9][0-9]{0,18}$'),row_hash text not null,
 observed_by uuid not null references public.person(id),engine_user text not null,recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_native_receipt(observed_by);
do $$declare name text;begin foreach name in array array['sacco_kyc_native_attempt','sacco_kyc_native_receipt'] loop
 execute format('alter table private.%I enable row level security',name);execute format('revoke all on private.%I from public,anon,authenticated',name);
 execute format('create trigger immutable_kyc_native before update or delete on private.%I for each row execute function private.immutable_record()',name);
end loop;end $$;
create function private.sacco_kyc_native(p_org uuid,p_client text,p_user text,p_id uuid,p_action text,p_evidence text default null,p_native_id text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare own uuid:=private.current_person();v uuid;s private.sacco_kyc_submission;d private.sacco_kyc_review;a private.sacco_kyc_native_attempt;r private.sacco_kyc_native_receipt;row_data jsonb;dispatch boolean:=false;begin
 select c.version into v from private.sacco_connection c join public.organisation o on o.id=c.organisation_id and o.status='active' where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_staff(p_org) or not private.has_role(p_org,array['manager']) or not private.sacco_review_actor(p_org,own,p_user,v,true,private.sacco_session_ref()) then raise exception 'Current individually linked verified manager required' using errcode='42501';end if;
 if p_action is null or p_action not in ('status','claim','finish') then raise exception 'Unsupported KYC synchronisation action' using errcode='22023';end if;
 select * into s from private.sacco_kyc_submission where id=p_id and organisation_id=p_org and connection_version=v and client_id=p_client;
 if s.id is null then raise exception 'KYC submission unavailable' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(s.id::text,117));
 select * into d from private.sacco_kyc_review where submission_id=s.id;
 select * into a from private.sacco_kyc_native_attempt where submission_id=s.id;
 select * into r from private.sacco_kyc_native_receipt where submission_id=s.id;
 if p_action='status' then return jsonb_build_object('status',case when r.submission_id is not null then 'confirmed' when a.submission_id is not null then 'unconfirmed' else 'not_sent' end,'native_id',r.native_id,'observed_at',r.recorded_at,'can_dispatch',a.submission_id is null and d.approved=true and d.actor_id=own and d.engine_user=p_user);end if;
 if d.approved is distinct from true then raise exception 'Approved identity review required' using errcode='42501';end if;
 if p_action='claim' then
  if a.submission_id is null then
   if d.actor_id<>own or d.engine_user<>p_user or s.evidence_hash is distinct from p_evidence or not exists(select 1 from private.sacco_kyc_profile_content where submission_id=s.id) or exists(select 1 from private.sacco_kyc_document doc where doc.id=any(s.document_ids) and (not exists(select 1 from private.sacco_kyc_document_content where document_id=doc.id) or doc.expires<(now() at time zone (select time_zone from public.organisation where id=p_org))::date)) or s.id is distinct from (select id from private.sacco_kyc_submission where organisation_id=p_org and connection_version=v and client_id=p_client order by recorded_at desc,id desc limit 1) then raise exception 'Original reviewer with current evidence required' using errcode='42501';end if;
   row_data:=jsonb_build_object('submission_ref',s.id::text,'review_hash',s.review_hash,'evidence_hash',s.evidence_hash,'profile_hash',s.profile_hash,'reviewer_user',d.engine_user,'reviewed_at',to_char(d.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'outcome','reviewed');
   insert into private.sacco_kyc_native_attempt values(s.id,gen_random_uuid(),own,p_user,row_data,encode(extensions.digest(row_data::text,'sha256'),'hex'),now()) returning * into a;dispatch:=true;
   insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_native_dispatch',s.id,jsonb_build_object('row_hash',a.row_hash,'dispatch',a.dispatch_id,'reference_kind','auth_session'));
  end if;
  return jsonb_build_object('client',s.client_id,'row',a.row_data,'dispatch_id',a.dispatch_id,'dispatch',dispatch);
 end if;
 if a.submission_id is null or p_native_id is null or p_native_id !~ '^[1-9][0-9]{0,18}$' then raise exception 'Observed native row required' using errcode='22023';end if;
 if r.submission_id is not null then
  if r.native_id<>p_native_id or r.row_hash<>a.row_hash then raise exception 'Native receipt conflict' using errcode='23505';end if;
  return jsonb_build_object('status','confirmed','native_id',r.native_id,'observed_at',r.recorded_at);
 end if;
 insert into private.sacco_kyc_native_receipt values(s.id,p_native_id,a.row_hash,own,p_user,now()) returning * into r;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_native_observed',s.id,jsonb_build_object('row_hash',a.row_hash,'native_id',r.native_id,'reference_kind','auth_session'));
 return jsonb_build_object('status','confirmed','native_id',r.native_id,'observed_at',r.recorded_at);
end $$;
create function public.sacco_kyc_native(p_org uuid,p_client text,p_user text,p_id uuid,p_action text,p_evidence text default null,p_native_id text default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_kyc_native(p_org,p_client,p_user,p_id,p_action,p_evidence,p_native_id)$$;
revoke all on function private.sacco_kyc_native(uuid,text,text,uuid,text,text,text),public.sacco_kyc_native(uuid,text,text,uuid,text,text,text) from public,anon;
grant execute on function private.sacco_kyc_native(uuid,text,text,uuid,text,text,text),public.sacco_kyc_native(uuid,text,text,uuid,text,text,text) to authenticated;
