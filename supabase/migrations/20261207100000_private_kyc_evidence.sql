-- Private encrypted identity evidence. No documents, identity numbers, addresses
-- or next-of-kin values enter a public table, audit payload or financial journal.
create table private.sacco_kyc_document (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),connection_version uuid not null,
 client_id text not null check(client_id ~ '^[1-9][0-9]{0,18}$'),uploaded_by uuid not null references public.person(id),
 engine_user text,member_capture boolean not null,subject_person uuid references public.person(id),evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
 category text not null check(category in ('identity_front','identity_back','address','supporting')),
 mime text not null check(mime in ('application/pdf','image/png','image/jpeg')),size integer not null check(size between 1 and 524288),
 file_hash text not null check(file_hash ~ '^[a-f0-9]{64}$'),expires date,metadata_hash text not null check(metadata_hash ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz not null default now(),
 check(member_capture=(engine_user is null)),
 check(not member_capture or (subject_person is not null and subject_person=uploaded_by))
);
create index on private.sacco_kyc_document(organisation_id,connection_version,client_id);
create index on private.sacco_kyc_document(uploaded_by);
create index on private.sacco_kyc_document(subject_person);
create table private.sacco_kyc_submission (
 id uuid primary key,organisation_id uuid not null references private.sacco_connection(organisation_id),connection_version uuid not null,
 client_id text not null check(client_id ~ '^[1-9][0-9]{0,18}$'),submitted_by uuid not null references public.person(id),
 engine_user text,member_capture boolean not null,subject_person uuid references public.person(id),evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
 document_ids uuid[] not null check(cardinality(document_ids) between 1 and 5),
 profile_hash text not null check(profile_hash ~ '^[a-f0-9]{64}$'),metadata_hash text not null check(metadata_hash ~ '^[a-f0-9]{64}$'),
 review_hash text not null,recorded_at timestamptz not null default now(),
 check(member_capture=(engine_user is null)),
 check(not member_capture or (subject_person is not null and subject_person=submitted_by))
);
create index on private.sacco_kyc_submission(organisation_id,connection_version,client_id,recorded_at desc);
create index on private.sacco_kyc_submission(submitted_by);
create index on private.sacco_kyc_submission(subject_person);
create table private.sacco_kyc_document_content (
 document_id uuid primary key references private.sacco_kyc_document(id),ciphertext text not null check(length(ciphertext) between 39 and 700000 and ciphertext ~ '^[A-Za-z0-9_-]+$')
);
create table private.sacco_kyc_profile_content (
 submission_id uuid primary key references private.sacco_kyc_submission(id),ciphertext text not null check(length(ciphertext) between 39 and 16000 and ciphertext ~ '^[A-Za-z0-9_-]+$')
);
create table private.sacco_kyc_review (
 submission_id uuid primary key references private.sacco_kyc_submission(id),actor_id uuid not null references public.person(id),
 engine_user text not null,approved boolean not null,note text not null check(length(btrim(note)) between 1 and 500),recorded_at timestamptz not null default now()
);
create index on private.sacco_kyc_review(actor_id);
do $$declare name text;begin foreach name in array array['sacco_kyc_document','sacco_kyc_submission','sacco_kyc_review','sacco_kyc_document_content','sacco_kyc_profile_content'] loop
 execute format('alter table private.%I enable row level security',name);execute format('revoke all on private.%I from public,anon,authenticated',name);
 if name in ('sacco_kyc_document_content','sacco_kyc_profile_content') then execute format('create trigger immutable_kyc_content before update on private.%I for each row execute function private.immutable_record()',name);else execute format('create trigger immutable_kyc_evidence before update or delete on private.%I for each row execute function private.immutable_record()',name);end if;
end loop;end $$;
create function private.sacco_kyc(p_org uuid,p_action text,p_client text,p_user text default null,p_id uuid default null,p_evidence text default null,p_category text default null,p_mime text default null,p_size integer default null,p_file_hash text default null,p_expires date default null,p_metadata text default null,p_ciphertext text default null,p_documents uuid[] default null,p_profile_hash text default null,p_review_hash text default null,p_approved boolean default null,p_note text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;own uuid:=private.current_person();manager boolean:=false;subject uuid;context jsonb;doc private.sacco_kyc_document;submission private.sacco_kyc_submission;decision private.sacco_kyc_review;digest text;today date;begin
 select c.version,(now() at time zone o.time_zone)::date into v,today from private.sacco_connection c join public.organisation o on o.id=c.organisation_id and o.status='active' where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.session_active(false) then raise exception 'Current authenticated identity required' using errcode='42501';end if;
 if p_action is null or p_action not in ('list','upload','file','submit','profile','review') then raise exception 'Unsupported KYC action' using errcode='22023';end if;
 if p_client is null or p_client !~ '^[1-9][0-9]{0,18}$' then raise exception 'Client reference required' using errcode='22023';end if;
 if p_user is not null then
  manager:=private.sacco_staff(p_org) and private.has_role(p_org,array['manager']) and private.sacco_review_actor(p_org,own,p_user,v,true,private.sacco_session_ref());
  if not manager then raise exception 'Current verified manager required' using errcode='42501';end if;
  select p.person_id into subject from private.sacco_member_proposal p join private.sacco_member_grant g on g.proposal_id=p.id where p.organisation_id=p_org and p.connection_version=v and p.client_id=p_client and not exists(select 1 from private.sacco_member_revocation r where r.proposal_id=p.id);
 else
  context:=private.sacco_member_context(p_org);
  if context->>'client' is distinct from p_client then raise exception 'Only own KYC records may be accessed' using errcode='42501';end if;
  subject:=own;
 end if;
 if p_action='list' then
  return jsonb_build_object('documents',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'category',d.category,'mime',d.mime,'size',d.size,'hash',d.file_hash,'expires',d.expires,'recorded_at',d.recorded_at,'removed',not exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=d.id)) order by d.recorded_at desc) from private.sacco_kyc_document d where d.organisation_id=p_org and d.connection_version=v and d.client_id=p_client and (manager or d.uploaded_by=own or (not d.member_capture and (d.subject_person is null or d.subject_person=own) and d.evidence_hash=p_evidence))),'[]'::jsonb),
   'submissions',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'submitted_by',s.submitted_by,'review_hash',s.review_hash,'evidence_hash',s.evidence_hash,'document_ids',s.document_ids,'recorded_at',s.recorded_at,'status',case when not exists(select 1 from private.sacco_kyc_profile_content pc where pc.submission_id=s.id) or exists(select 1 from private.sacco_kyc_document d where d.id=any(s.document_ids) and not exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=d.id)) then 'evidence_removed' when r.approved then 'reviewed' when r.approved=false then 'rejected' else 'awaiting_review' end,'reviewer',r.actor_id,'note',r.note,'reviewed_at',r.recorded_at) order by s.recorded_at desc) from (select * from private.sacco_kyc_submission where organisation_id=p_org and connection_version=v and client_id=p_client order by recorded_at desc limit 50) s left join private.sacco_kyc_review r on r.submission_id=s.id where manager or s.submitted_by=own or (not s.member_capture and (s.subject_person is null or s.subject_person=own) and s.evidence_hash=p_evidence)),'[]'::jsonb));
 end if;
 if p_id is null then raise exception 'Evidence reference required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,114));
 if p_action in ('upload','submit') then
  if p_evidence is null or p_evidence !~ '^[a-f0-9]{64}$' or p_metadata is null or p_metadata !~ '^[a-f0-9]{64}$' or p_ciphertext is null then raise exception 'Sealed evidence required' using errcode='22023';end if;
 end if;
 if p_action='upload' then
  select * into doc from private.sacco_kyc_document where id=p_id;
  if doc.id is not null then
   if doc.organisation_id<>p_org or doc.connection_version<>v or doc.client_id<>p_client or doc.uploaded_by<>own or doc.metadata_hash<>p_metadata or doc.file_hash is distinct from p_file_hash then raise exception 'Document reference conflict' using errcode='23505';end if;
   return jsonb_build_object('id',doc.id,'hash',doc.file_hash,'removed',not exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=doc.id));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text,115));
  if p_size is null or p_size not between 1 and 524288 or (select coalesce(sum(size),0) from private.sacco_kyc_document d where organisation_id=p_org and exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=d.id))+p_size>134217728 or (select count(*) from private.sacco_kyc_document where organisation_id=p_org and connection_version=v and client_id=p_client and exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=sacco_kyc_document.id))>=20 then raise exception 'Document size or storage quota exceeded' using errcode='22023';end if;
  insert into private.sacco_kyc_document(id,organisation_id,connection_version,client_id,uploaded_by,engine_user,member_capture,subject_person,evidence_hash,category,mime,size,file_hash,expires,metadata_hash) values(p_id,p_org,v,p_client,own,p_user,not manager,subject,p_evidence,p_category,p_mime,p_size,p_file_hash,p_expires,p_metadata);
  insert into private.sacco_kyc_document_content values(p_id,p_ciphertext);
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,nullif(auth.jwt()->>'session_id','')::uuid,'kyc_document_uploaded',p_id,jsonb_build_object('hash',p_file_hash,'size',p_size,'reference_kind','auth_session'));
  return jsonb_build_object('id',p_id,'hash',p_file_hash);
 end if;
 if p_action='file' then
  select * into doc from private.sacco_kyc_document where id=p_id and organisation_id=p_org and connection_version=v and client_id=p_client;
  if doc.id is null or not (manager or doc.uploaded_by=own or (not doc.member_capture and (doc.subject_person is null or doc.subject_person=own) and doc.evidence_hash=p_evidence)) then raise exception 'Document not available' using errcode='42501';end if;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,nullif(auth.jwt()->>'session_id','')::uuid,'kyc_document_accessed',p_id,jsonb_build_object('reference_kind','auth_session'));
  return jsonb_build_object('id',doc.id,'version',doc.connection_version,'client',doc.client_id,'owner',doc.uploaded_by,'metadata',doc.metadata_hash,'hash',doc.file_hash,'mime',doc.mime,'size',doc.size,'category',doc.category,'expires',doc.expires,'evidence_hash',doc.evidence_hash,'ciphertext',(select ciphertext from private.sacco_kyc_document_content where document_id=doc.id),'removed',not exists(select 1 from private.sacco_kyc_document_content where document_id=doc.id));
 end if;
 if p_action='submit' then
  select * into submission from private.sacco_kyc_submission where id=p_id;
  if submission.id is not null then
   if submission.organisation_id<>p_org or submission.connection_version<>v or submission.client_id<>p_client or submission.submitted_by<>own or submission.profile_hash is distinct from p_profile_hash or submission.document_ids is distinct from p_documents or submission.evidence_hash<>p_evidence then raise exception 'KYC submission reference conflict' using errcode='23505';end if;
   return jsonb_build_object('id',submission.id,'review_hash',submission.review_hash);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_client,116));
  if p_documents is null or cardinality(p_documents) not between 1 and 5 or cardinality(p_documents)<>(select count(distinct id) from unnest(p_documents) id) or p_profile_hash is null or p_profile_hash !~ '^[a-f0-9]{64}$' or length(p_ciphertext)>16000 then raise exception 'Profile and evidence documents required' using errcode='22023';end if;
  if (select count(*) from private.sacco_kyc_document d where d.id=any(p_documents) and d.organisation_id=p_org and d.connection_version=v and d.client_id=p_client and d.evidence_hash=p_evidence and exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=d.id) and (manager or d.uploaded_by=own or (not d.member_capture and (d.subject_person is null or d.subject_person=own))))<>cardinality(p_documents) or not exists(select 1 from private.sacco_kyc_document where id=any(p_documents) and category='identity_front') then raise exception 'Current owned identity evidence required' using errcode='42501';end if;
  if (select count(*) from private.sacco_kyc_submission s where s.organisation_id=p_org and s.connection_version=v and s.client_id=p_client and exists(select 1 from private.sacco_kyc_profile_content pc where pc.submission_id=s.id) and not exists(select 1 from private.sacco_kyc_review r where r.submission_id=s.id))>=5 then raise exception 'Resolve pending identity reviews first' using errcode='23505';end if;
  digest:=encode(extensions.digest(jsonb_build_object('org',p_org,'version',v,'client',p_client,'actor',own,'profile_hash',p_profile_hash,'documents',p_documents,'evidence',p_evidence)::text,'sha256'),'hex');
  insert into private.sacco_kyc_submission(id,organisation_id,connection_version,client_id,submitted_by,engine_user,member_capture,subject_person,evidence_hash,document_ids,profile_hash,metadata_hash,review_hash) values(p_id,p_org,v,p_client,own,p_user,not manager,subject,p_evidence,p_documents,p_profile_hash,p_metadata,digest);
  insert into private.sacco_kyc_profile_content values(p_id,p_ciphertext);
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,nullif(auth.jwt()->>'session_id','')::uuid,'kyc_profile_submitted',p_id,jsonb_build_object('review_hash',digest,'reference_kind','auth_session'));
  return jsonb_build_object('id',p_id,'review_hash',digest);
 end if;
 select * into submission from private.sacco_kyc_submission where id=p_id and organisation_id=p_org and connection_version=v and client_id=p_client;
 if submission.id is null then raise exception 'KYC submission not available' using errcode='42501';end if;
 if p_action='profile' then
  if not (manager or submission.submitted_by=own or (not submission.member_capture and (submission.subject_person is null or submission.subject_person=own) and submission.evidence_hash=p_evidence)) then raise exception 'KYC profile not available' using errcode='42501';end if;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,nullif(auth.jwt()->>'session_id','')::uuid,'kyc_profile_accessed',p_id,jsonb_build_object('reference_kind','auth_session'));
  return jsonb_build_object('id',submission.id,'version',submission.connection_version,'client',submission.client_id,'owner',submission.submitted_by,'metadata',submission.metadata_hash,'hash',submission.profile_hash,'document_ids',submission.document_ids,'ciphertext',(select ciphertext from private.sacco_kyc_profile_content where submission_id=submission.id),'removed',not exists(select 1 from private.sacco_kyc_profile_content where submission_id=submission.id),'review_hash',submission.review_hash,'evidence_hash',submission.evidence_hash);
 end if;
 if p_action<>'review' or not manager or submission.submitted_by=own or submission.subject_person=own or submission.engine_user=p_user or exists(select 1 from private.sacco_kyc_document d where d.id=any(submission.document_ids) and (d.uploaded_by=own or d.engine_user=p_user)) or p_approved is null or p_note is null or length(btrim(p_note)) not between 1 and 500 or submission.review_hash is distinct from p_review_hash then raise exception 'Independent current staff review required' using errcode='42501';end if;
 select * into decision from private.sacco_kyc_review where submission_id=submission.id;
 if decision.submission_id is not null then
  if decision.actor_id<>own or decision.engine_user<>p_user or decision.approved<>p_approved or decision.note<>btrim(p_note) then raise exception 'KYC review already decided' using errcode='23505';end if;
  return jsonb_build_object('id',submission.id,'reviewed',decision.approved);
 end if;
 if p_approved and (not exists(select 1 from private.sacco_kyc_profile_content where submission_id=submission.id) or exists(select 1 from private.sacco_kyc_document d where d.id=any(submission.document_ids) and not exists(select 1 from private.sacco_kyc_document_content dc where dc.document_id=d.id)) or submission.evidence_hash is distinct from p_evidence or exists(select 1 from private.sacco_kyc_document where id=any(submission.document_ids) and expires<today) or submission.id is distinct from (select id from private.sacco_kyc_submission where organisation_id=p_org and connection_version=v and client_id=p_client order by recorded_at desc,id desc limit 1)) then raise exception 'Expired, superseded or changed identity evidence' using errcode='23505';end if;
 insert into private.sacco_kyc_review values(submission.id,own,p_user,p_approved,btrim(p_note),now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,private.sacco_session_ref(),'kyc_profile_reviewed',submission.id,jsonb_build_object('review_hash',submission.review_hash,'approved',p_approved,'reference_kind','auth_session'));
 return jsonb_build_object('id',submission.id,'reviewed',p_approved);
end $$;
create function public.sacco_kyc(p_org uuid,p_action text,p_client text,p_user text default null,p_id uuid default null,p_evidence text default null,p_category text default null,p_mime text default null,p_size integer default null,p_file_hash text default null,p_expires date default null,p_metadata text default null,p_ciphertext text default null,p_documents uuid[] default null,p_profile_hash text default null,p_review_hash text default null,p_approved boolean default null,p_note text default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_kyc(p_org,p_action,p_client,p_user,p_id,p_evidence,p_category,p_mime,p_size,p_file_hash,p_expires,p_metadata,p_ciphertext,p_documents,p_profile_hash,p_review_hash,p_approved,p_note)$$;
revoke all on function private.sacco_kyc(uuid,text,text,text,uuid,text,text,text,integer,text,date,text,text,uuid[],text,text,boolean,text),public.sacco_kyc(uuid,text,text,text,uuid,text,text,text,integer,text,date,text,text,uuid[],text,text,boolean,text) from public,anon;
grant execute on function private.sacco_kyc(uuid,text,text,text,uuid,text,text,text,integer,text,date,text,text,uuid[],text,text,boolean,text),public.sacco_kyc(uuid,text,text,text,uuid,text,text,text,integer,text,date,text,text,uuid[],text,text,boolean,text) to authenticated;
