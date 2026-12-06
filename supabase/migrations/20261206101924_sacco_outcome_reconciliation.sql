-- Reconciliation records metadata and independent review only. Original receipts
-- and permanent dispatch references are never edited, deleted or unlocked.
create table private.sacco_reconciliation_proposal (
 id uuid primary key,
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 kind text not null check(kind in ('command','independent')),
 request_id uuid not null,
 connection_version uuid not null,
 original_actor uuid not null references public.person(id),
 original_engine_user text not null,
 actor_id uuid not null references public.person(id),
 engine_user text not null,
 attempt_hash text not null check(attempt_hash ~ '^[a-f0-9]{64}$'),
 evidence jsonb not null check(jsonb_typeof(evidence)='object'),
 evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
 note text not null check(length(btrim(note)) between 1 and 500),
 review_hash text not null check(review_hash ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz not null default now()
);
create index on private.sacco_reconciliation_proposal(organisation_id,kind,request_id,recorded_at desc);
create index on private.sacco_reconciliation_proposal(actor_id);
create index on private.sacco_reconciliation_proposal(original_actor);
create table private.sacco_reconciliation_decision (
 proposal_id uuid primary key references private.sacco_reconciliation_proposal(id),
 actor_id uuid not null references public.person(id),
 engine_user text not null,
 approved boolean not null,
 note text not null check(length(btrim(note)) between 1 and 500),
 recorded_at timestamptz not null default now()
);
create index on private.sacco_reconciliation_decision(actor_id);
create table private.sacco_reconciliation_resolution (
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 kind text not null check(kind in ('command','independent')),
 request_id uuid not null,
 proposal_id uuid not null unique references private.sacco_reconciliation_decision(proposal_id),
 audit_id text not null check(audit_id ~ '^[1-9][0-9]{0,18}$'),
 primary key(organisation_id,kind,request_id),
 unique(organisation_id,audit_id)
);
do $$declare t text;begin
 foreach t in array array['sacco_reconciliation_proposal','sacco_reconciliation_decision','sacco_reconciliation_resolution'] loop
  execute format('alter table private.%I enable row level security',t);
  execute format('revoke all on private.%I from public,anon,authenticated',t);
  execute format('create trigger immutable_record before update or delete on private.%I for each row execute function private.immutable_record()',t);
 end loop;
end $$;

-- A narrow privileged read joins immutable metadata owned by different private
-- roles. Neither financial tables nor encrypted staff credentials are returned.
create function private.sacco_reconciliation_attempts(p_org uuid,p_user text,p_kind text default null,p_request uuid default null,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v uuid;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false) then
  raise exception 'Current verified linked staff required' using errcode='42501';end if;
 if p_offset<0 or p_offset>1000000 then raise exception 'Invalid page' using errcode='22023';end if;
 return coalesce((select jsonb_agg(row_data order by at_date,ref) from (
 select jsonb_build_object('kind',kind,'id',ref,'actor',actor,'engine_user',engine_user,'operation',operation,'request_hash',request_hash,'date',at_date,'status',status,'connection_version',v) row_data,at_date,ref
 from (
  select 'command'::text kind,c.request_id ref,c.actor_id actor,c.fineract_user_id engine_user,c.operation,c.payload_hash request_hash,c.recorded_at at_date,coalesce(r.status,'pending') status
  from private.fineract_command c left join lateral(select x.status from private.fineract_command_result x where x.request_id=c.request_id order by x.id desc limit 1) r on true where c.organisation_id=p_org
  union all
  select 'independent',p.id,p.actor_id,p.engine_user,p.operation,p.review_hash,d.recorded_at,coalesce(r.status,'pending')
  from private.sacco_proposal p join private.sacco_dispatch d on d.proposal_id=p.id left join private.sacco_dispatch_result r on r.proposal_id=p.id where p.organisation_id=p_org
 ) attempts
 where status in ('pending','uncertain') and (status='uncertain' or at_date<now()-interval '1 minute')
 and (actor=private.current_person() or private.has_role(p_org,array['manager','accountant']))
 and (p_kind is null or kind=p_kind) and (p_request is null or ref=p_request)
 order by at_date,ref limit 50 offset p_offset
 ) scoped),'[]'::jsonb);
end $$;
revoke all on function private.sacco_reconciliation_attempts(uuid,text,text,uuid,integer) from public,anon,authenticated;

create function private.sacco_reconciliation(p_org uuid,p_user text,p_action text,p_kind text default null,p_request uuid default null,p_id uuid default null,p_evidence jsonb default null,p_evidence_hash text default null,p_note text default null,p_review_hash text default null,p_approved boolean default null,p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare attempts jsonb;attempt jsonb;p private.sacco_reconciliation_proposal;d private.sacco_reconciliation_decision;v uuid;h text;begin
 -- This helper rechecks session, MFA/recovery, org scope and current native link.
 attempts:=private.sacco_reconciliation_attempts(p_org,p_user,p_kind,p_request,p_offset);
 select version into v from private.sacco_connection where organisation_id=p_org;
 if p_action='list' then
  return coalesce((select jsonb_agg(a || jsonb_build_object('resolved',exists(select 1 from private.sacco_reconciliation_resolution r where r.organisation_id=p_org and r.kind=a->>'kind' and r.request_id=(a->>'id')::uuid),
  'review',(select jsonb_build_object('id',q.id,'evidence',q.evidence,'evidence_hash',q.evidence_hash,'note',q.note,'review_hash',q.review_hash,'actor',q.actor_id,'decision',case when rd.proposal_id is null then null else jsonb_build_object('approved',rd.approved,'actor',rd.actor_id,'note',rd.note) end,
  'can_check',rd.proposal_id is null and q.actor_id<>private.current_person() and q.original_actor<>private.current_person() and q.engine_user<>p_user and q.original_engine_user<>p_user and private.has_role(p_org,array['manager']))
  from private.sacco_reconciliation_proposal q left join private.sacco_reconciliation_decision rd on rd.proposal_id=q.id where q.organisation_id=p_org and q.kind=a->>'kind' and q.request_id=(a->>'id')::uuid order by q.recorded_at desc,q.id desc limit 1))) from jsonb_array_elements(attempts) a),'[]'::jsonb);
 end if;
 if p_id is null or length(btrim(coalesce(p_note,''))) not between 1 and 500 then raise exception 'Reference and note required' using errcode='22023';end if;
 if p_action='prepare' then
  if p_kind is null or p_kind not in ('command','independent') or p_request is null or p_offset<>0 then raise exception 'Attempt required' using errcode='22023';end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||p_kind||p_request::text,94));
  attempts:=private.sacco_reconciliation_attempts(p_org,p_user,p_kind,p_request,0);
  attempt:=attempts->0;
  if attempt is null or exists(select 1 from private.sacco_reconciliation_resolution where organisation_id=p_org and kind=p_kind and request_id=p_request) then raise exception 'Unresolved attempt not available' using errcode='23505';end if;
  if p_evidence is null or jsonb_typeof(p_evidence)<>'object' or octet_length(p_evidence::text)>2500 or p_evidence_hash is null or p_evidence_hash !~ '^[a-f0-9]{64}$'
  or exists(select 1 from jsonb_each(p_evidence) e where jsonb_typeof(e.value)<>'string' or length(e.value#>>'{}') not between 1 and 200)
  or exists(select 1 from jsonb_object_keys(p_evidence) k where k not in ('audit_id','action','entity','maker','processing_result','resource_id','sub_resource_id','body_hash'))
  or not (p_evidence ?& array['audit_id','action','entity','maker','processing_result','body_hash'])
  or (p_evidence->>'audit_id') !~ '^[1-9][0-9]{0,18}$' or (p_evidence->>'body_hash') !~ '^[a-f0-9]{64}$'
  then raise exception 'Invalid native evidence' using errcode='22023';end if;
  h:=encode(extensions.digest(attempt::text,'sha256'),'hex');
  select * into p from private.sacco_reconciliation_proposal where id=p_id;
  if found then
   if p.organisation_id<>p_org or p.actor_id<>private.current_person() or p.engine_user<>p_user or p.kind<>p_kind or p.request_id<>p_request or p.evidence<>p_evidence or p.evidence_hash<>p_evidence_hash or p.note<>p_note or p.attempt_hash<>h then raise exception 'Reconciliation reference conflict' using errcode='23505';end if;
  else
   if exists(select 1 from private.sacco_reconciliation_proposal q where q.organisation_id=p_org and q.kind=p_kind and q.request_id=p_request and not exists(select 1 from private.sacco_reconciliation_decision rd where rd.proposal_id=q.id)) then raise exception 'Review already pending' using errcode='23505';end if;
   insert into private.sacco_reconciliation_proposal(id,organisation_id,kind,request_id,connection_version,original_actor,original_engine_user,actor_id,engine_user,attempt_hash,evidence,evidence_hash,note,review_hash)
   values(p_id,p_org,p_kind,p_request,v,(attempt->>'actor')::uuid,attempt->>'engine_user',private.current_person(),p_user,h,p_evidence,p_evidence_hash,p_note,
    encode(extensions.digest(jsonb_build_object('attempt',attempt,'evidence',p_evidence,'evidence_hash',p_evidence_hash,'note',p_note)::text,'sha256'),'hex')) returning * into p;
   insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_reconciliation_proposed',p_id,jsonb_build_object('reference_kind','auth_session','request',p_request,'kind',p_kind,'review_hash',p.review_hash));
  end if;
  return jsonb_build_object('id',p.id,'review_hash',p.review_hash);
 end if;
 select * into p from private.sacco_reconciliation_proposal where id=p_id and organisation_id=p_org;
 if p.id is null then raise exception 'Review not available' using errcode='23505';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||p.kind||p.request_id::text,94));
 if p_action<>'decide' or p_approved is null or p.review_hash is distinct from p_review_hash or p.evidence_hash is distinct from p_evidence_hash or p.connection_version<>v then raise exception 'Review changed' using errcode='23505';end if;
 if p.actor_id=private.current_person() or p.original_actor=private.current_person() or p.engine_user=p_user or p.original_engine_user=p_user or not private.has_role(p_org,array['manager']) then raise exception 'Independent manager required' using errcode='42501';end if;
 if p_approved and not private.sacco_review_actor(p_org,p.actor_id,p.engine_user,v,false) then raise exception 'Preparer is no longer eligible' using errcode='42501';end if;
 select * into d from private.sacco_reconciliation_decision where proposal_id=p.id;
 if found then
  if d.actor_id<>private.current_person() or d.engine_user<>p_user or d.approved<>p_approved or d.note<>p_note then raise exception 'Already decided' using errcode='23505';end if;
  return jsonb_build_object('id',p.id,'approved',d.approved);
 end if;
 if p_approved then
 attempts:=private.sacco_reconciliation_attempts(p_org,p_user,p.kind,p.request_id,0);
 attempt:=attempts->0;
 if attempt is null or p.attempt_hash<>encode(extensions.digest(attempt::text,'sha256'),'hex') or exists(select 1 from private.sacco_reconciliation_resolution where organisation_id=p_org and kind=p.kind and request_id=p.request_id) then raise exception 'Attempt changed or already reconciled' using errcode='23505';end if;
 end if;
 insert into private.sacco_reconciliation_decision values(p.id,private.current_person(),p_user,p_approved,p_note,now());
 if p_approved then insert into private.sacco_reconciliation_resolution values(p_org,p.kind,p.request_id,p.id,p.evidence->>'audit_id');end if;
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_reconciliation_decided',p.id,jsonb_build_object('reference_kind','auth_session','request',p.request_id,'kind',p.kind,'approved',p_approved,'review_hash',p.review_hash,'audit_id',p.evidence->>'audit_id'));
 return jsonb_build_object('id',p.id,'approved',p_approved);
end $$;
revoke all on function private.sacco_reconciliation(uuid,text,text,text,uuid,uuid,jsonb,text,text,text,boolean,integer) from public,anon,authenticated;
create function public.sacco_reconciliation(p_org uuid,p_user text,p_action text,p_kind text default null,p_request uuid default null,p_id uuid default null,p_evidence jsonb default null,p_evidence_hash text default null,p_note text default null,p_review_hash text default null,p_approved boolean default null,p_offset integer default 0)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_reconciliation(p_org,p_user,p_action,p_kind,p_request,p_id,p_evidence,p_evidence_hash,p_note,p_review_hash,p_approved,p_offset)$$;
revoke all on function public.sacco_reconciliation(uuid,text,text,text,uuid,uuid,jsonb,text,text,text,boolean,integer) from public,anon;
grant execute on function private.sacco_reconciliation(uuid,text,text,text,uuid,uuid,jsonb,text,text,text,boolean,integer),public.sacco_reconciliation(uuid,text,text,text,uuid,uuid,jsonb,text,text,text,boolean,integer) to authenticated;
