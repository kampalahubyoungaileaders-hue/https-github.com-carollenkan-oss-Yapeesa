-- Admission metadata, not a money ledger or day-close receipt. Every new native
-- write claim participates in the same organisation-wide transaction lock.
-- Legacy claims without scope remain visible as unknown; never reconstruct them
-- from a staff member's current assignment. A pause is not a closed cashier day.
create table private.sacco_admission_event (
 id bigint generated always as identity primary key,
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 paused boolean not null,
 reason text not null check(length(btrim(reason)) between 1 and 500),
 recorded_at timestamptz not null default clock_timestamp()
);
create index on private.sacco_admission_event(organisation_id,id desc);
create table private.sacco_admission (
 kind text not null check(kind in ('command','independent')),
 request_id uuid not null,
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 connection_version uuid not null,
 operation text not null,
 request_hash text not null check(request_hash ~ '^[a-f0-9]{64}$'),
 business_day date not null,
 admitted_at timestamptz not null,
 primary key(kind,request_id)
);
create index on private.sacco_admission(organisation_id,business_day,admitted_at);
create index on private.sacco_admission(actor_id);
create table private.sacco_admission_scope (
 kind text not null,
 request_id uuid not null,
 evidence jsonb not null check(jsonb_typeof(evidence)='object' and octet_length(evidence::text)<=2000),
 primary key(kind,request_id),
 foreign key(kind,request_id) references private.sacco_admission(kind,request_id)
);
do $$declare t text;begin
 foreach t in array array['sacco_admission_event','sacco_admission','sacco_admission_scope'] loop
  execute format('alter table private.%I enable row level security',t);
  execute format('revoke all on private.%I from public,anon,authenticated,yapesa_sacco',t);
  execute format('create trigger immutable_record before update or delete on private.%I for each row execute function private.immutable_record()',t);
 end loop;
end $$;

-- All insert paths (including older RPCs) serialize with a future freeze.
-- The prototype control is intentionally internal-only until full native cash
-- coverage and customer close acceptance are implemented.
create function private.sacco_capture_admission() returns trigger
language plpgsql security definer set search_path='' as $$
declare org uuid;actor uuid;engine_user text;op text;h text;ref uuid;k text;v uuid;zone text;at_time timestamptz;begin
 if tg_table_name='fineract_command' then
  org:=new.organisation_id;actor:=new.actor_id;engine_user:=new.fineract_user_id;
  op:=new.operation;h:=new.payload_hash;ref:=new.request_id;k:='command';
 elsif tg_table_name='sacco_dispatch' then
  select p.organisation_id,p.actor_id,p.engine_user,p.operation,p.review_hash
  into strict org,actor,engine_user,op,h from private.sacco_proposal p where p.id=new.proposal_id;
  ref:=new.proposal_id;k:='independent';
 else raise exception 'Unknown admission source' using errcode='22023';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Admission requires read committed isolation' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(org::text,113));
 if coalesce((select e.paused from private.sacco_admission_event e where e.organisation_id=org order by e.id desc limit 1),false) then
  raise exception 'SACCO financial admission is paused' using errcode='23505';end if;
 select c.version,o.time_zone into strict v,zone from private.sacco_connection c join public.organisation o on o.id=c.organisation_id where c.organisation_id=org;
 at_time:=clock_timestamp();
 insert into private.sacco_admission values(k,ref,org,actor,engine_user,v,op,h,(at_time at time zone zone)::date,at_time);
 return new;
end $$;
revoke all on function private.sacco_capture_admission() from public,anon,authenticated,yapesa_sacco;
create trigger sacco_admission_capture after insert on private.fineract_command for each row execute function private.sacco_capture_admission();
create trigger sacco_admission_capture after insert on private.sacco_dispatch for each row execute function private.sacco_capture_admission();

-- Internal-only: future close orchestration must take this same lock, then
-- inspect all in-flight, uncertain and unscoped claims before any close receipt.
create function private.sacco_set_admission_pause(p_org uuid,p_paused boolean,p_reason text)
returns bigint language plpgsql security definer set search_path='' as $$
declare event_id bigint;begin
 if p_org is null or p_paused is null or length(btrim(coalesce(p_reason,''))) not between 1 and 500 then raise exception 'Invalid admission control' using errcode='22023';end if;
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Admission control requires read committed isolation' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,113));
 insert into private.sacco_admission_event(organisation_id,paused,reason) values(p_org,p_paused,btrim(p_reason)) returning id into event_id;
 return event_id;
end $$;
revoke all on function private.sacco_set_admission_pause(uuid,boolean,text) from public,anon,authenticated,yapesa_sacco;

-- Capture only bounded identifiers/date labels obtained by the authenticated
-- API. This is observed identity evidence, NOT a proven daily drawer snapshot.
-- The original command and claim remain immutable and no money is stored here.
create function private.sacco_store_admission_scope(p_kind text,p_request uuid,p_org uuid,p_user text,p_scope jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare a private.sacco_admission;k text;v jsonb;d text;begin
 select * into strict a from private.sacco_admission where kind=p_kind and request_id=p_request;
 if not private.gateway_allowed() or a.organisation_id<>p_org or a.actor_id<>private.current_person() or a.engine_user<>p_user then raise exception 'Admission scope denied' using errcode='42501';end if;
 if jsonb_typeof(p_scope) is distinct from 'object' or octet_length(p_scope::text)>2000 or exists(select 1 from jsonb_object_keys(p_scope) key where key not in ('office','staff','record','sub_record','dates')) or not (p_scope ? 'dates') or jsonb_typeof(p_scope->'dates') is distinct from 'object' then raise exception 'Invalid admission scope' using errcode='22023';end if;
 foreach k in array array['office','staff','record','sub_record'] loop
  if p_scope ? k and (jsonb_typeof(p_scope->k) is distinct from 'string' or p_scope->>k !~ '^[1-9][0-9]{0,18}$') then raise exception 'Invalid admission reference' using errcode='22023';end if;
 end loop;
 for k,v in select key,value from jsonb_each(p_scope->'dates') loop
  d:=v#>>'{}';
  if k not in ('activatedDate','activatedOnDate','activationDate','actualDisbursementDate','applicationDate','approvedDate','approvedOnDate','closedOnDate','closingDate','closureDate','dividendPeriodEndDate','dividendPeriodStartDate','endDate','expectedDisbursementDate','repaymentsStartingFromDate','requestedDate','startDate','submittedDate','submittedOnDate','transactionDate','txnDate') or jsonb_typeof(v) is distinct from 'string' or d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(d::date,'YYYY-MM-DD')<>d then raise exception 'Invalid admission date' using errcode='22023';end if;
 end loop;
 insert into private.sacco_admission_scope values(p_kind,p_request,p_scope);
end $$;
revoke all on function private.sacco_store_admission_scope(text,uuid,uuid,text,jsonb) from public,anon,authenticated,yapesa_sacco;

-- Wrap the existing atomic idempotency claims rather than replacing their rules.
-- Insertion of scope in the same DB transaction rolls back the claim if invalid.
create function private.sacco_prepare_scoped(p_org uuid,p_request uuid,p_operation text,p_hash text,p_user text,p_scope jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;begin
 r:=private.sacco_prepare(p_org,p_request,p_operation,p_hash,p_user);
 if r->>'status'='new' then perform private.sacco_store_admission_scope('command',p_request,p_org,p_user,p_scope);end if;
 return r;
end $$;
create function private.sacco_claim_scoped(p_org uuid,p_id uuid,p_user text,p_hash text,p_scope jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;begin
 r:=private.sacco_review(p_org,'claim',p_id,p_user,null,p_hash);
 if r->>'status'='claimed' then perform private.sacco_store_admission_scope('independent',p_id,p_org,p_user,p_scope);end if;
 return r;
end $$;
create function public.sacco_prepare_scoped(p_org uuid,p_request uuid,p_operation text,p_hash text,p_user text,p_scope jsonb)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_prepare_scoped(p_org,p_request,p_operation,p_hash,p_user,p_scope)$$;
create function public.sacco_claim_scoped(p_org uuid,p_id uuid,p_user text,p_hash text,p_scope jsonb)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_claim_scoped(p_org,p_id,p_user,p_hash,p_scope)$$;
revoke all on function private.sacco_prepare_scoped(uuid,uuid,text,text,text,jsonb),private.sacco_claim_scoped(uuid,uuid,text,text,jsonb),public.sacco_prepare_scoped(uuid,uuid,text,text,text,jsonb),public.sacco_claim_scoped(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function private.sacco_prepare_scoped(uuid,uuid,text,text,text,jsonb),private.sacco_claim_scoped(uuid,uuid,text,text,jsonb),public.sacco_prepare_scoped(uuid,uuid,text,text,text,jsonb),public.sacco_claim_scoped(uuid,uuid,text,text,jsonb) to authenticated;

-- Conservative internal inventory, including claims that predate this migration.
-- A native maker-checker receipt saying awaiting_checker is not proof of final
-- posting or rejection; reconciliation approval is not a verified cash handover.
create function private.sacco_admission_inventory(p_org uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare inventory_value jsonb;begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Admission control requires read committed isolation' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,113));
 if not exists(select 1 from private.sacco_connection where organisation_id=p_org) then raise exception 'Unknown institution' using errcode='22023';end if;
 with claims as (
  select 'command'::text kind,c.request_id ref,r.status,r.result from private.fineract_command c
  left join lateral (select cr.status,cr.result from private.fineract_command_result cr where cr.request_id=c.request_id order by cr.id desc limit 1) r on true
  where c.organisation_id=p_org
  union all
  select 'independent',p.id,r.status,r.result from private.sacco_dispatch d join private.sacco_proposal p on p.id=d.proposal_id left join private.sacco_dispatch_result r on r.proposal_id=d.proposal_id where p.organisation_id=p_org
 ), classified as (
  select c.*,a.request_id is not null captured,s.request_id is not null scoped,
  coalesce(s.evidence ?& array['office','staff'],false) identity_observed,
  exists(select 1 from private.sacco_reconciliation_resolution q where q.organisation_id=p_org and q.kind=c.kind and q.request_id=c.ref) reconciled
  from claims c left join private.sacco_admission a on a.kind=c.kind and a.request_id=c.ref and a.organisation_id=p_org left join private.sacco_admission_scope s on s.kind=a.kind and s.request_id=a.request_id
 )
 select jsonb_build_object('claims',count(*)::text,'legacy_unscoped',count(*) filter(where not captured or not scoped)::text,
 'native_identity_unknown',count(*) filter(where not identity_observed)::text,
 'in_flight',count(*) filter(where status is null)::text,'uncertain_unresolved',count(*) filter(where status='uncertain' and not reconciled)::text,
 'uncertain_reconciled',count(*) filter(where status='uncertain' and reconciled)::text,
 'awaiting_native_review',count(*) filter(where status='succeeded' and result->>'status'='awaiting_checker')::text,
 'paused',coalesce((select e.paused from private.sacco_admission_event e where e.organisation_id=p_org order by e.id desc limit 1),false),
 'native_coverage_complete',false,'closed',false) into inventory_value from classified;
 return inventory_value;
end $$;
revoke all on function private.sacco_admission_inventory(uuid) from public,anon,authenticated,yapesa_sacco;
