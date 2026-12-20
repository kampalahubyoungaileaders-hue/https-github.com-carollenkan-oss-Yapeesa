-- Cash-based rescheduling is scoped before dispatch. Its posting lock uses the
-- request or decision date, never the earlier contractual instalment date.
create or replace function private.sacco_guard_posting_cutoff()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  closed_through date;
  scope jsonb;
  operation text:=new.operation;
  audit_reference text;
  maker_requests uuid[];
  effective_day text;
begin
  select max(c.through_day) into closed_through from private.sacco_posting_cutoff c
    where c.organisation_id=new.organisation_id;
  if closed_through is null then return null; end if;

  select s.evidence into scope from private.sacco_admission_scope s
    where s.kind=new.kind and s.request_id=new.request_id;
  if operation in ('checker.approve','checker.reject') then
    audit_reference:=scope->>'record';
    if audit_reference is null or audit_reference !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'Missing scoped native decision' using errcode='PT409';
    end if;
    -- The rejection endpoint never dispatches the proposal. It remains
    -- available to remove a pending native posting from the review queue.
    if operation='checker.reject' then return null; end if;

    -- An approval uses the original dated maker admission. The checker's
    -- request does not contain the original posting date.
    select array(
      select a.request_id
      from private.fineract_command_result r
      join private.sacco_admission a on a.kind='command' and a.request_id=r.request_id
      where r.status='succeeded' and r.result ? 'command_id'
      and r.result->>'command_id'=audit_reference
      and r.result->>'status'='awaiting_checker'
      and a.organisation_id=new.organisation_id
      and a.connection_version=new.connection_version
      limit 2
    ) into maker_requests;
    if cardinality(maker_requests) <> 1 then
      raise exception 'Missing unambiguous maker date' using errcode='PT409';
    end if;
    select a.operation,s.evidence into operation,scope
      from private.sacco_admission a
      join private.sacco_admission_scope s using(kind,request_id)
      where a.kind='command' and a.request_id=maker_requests[1];
  end if;

  effective_day:=scope->'dates'->>(case operation
    when 'savings.deposit' then 'transactionDate'
    when 'savings.withdraw' then 'transactionDate'
    when 'loan.repay' then 'transactionDate'
    when 'loan.disburse' then 'actualDisbursementDate'
    when 'loan.reschedule.request' then 'submittedOnDate'
    when 'loan.reschedule.approve' then 'approvedOnDate'
    when 'cashier.allocate' then 'txnDate'
    when 'cashier.settle' then 'txnDate'
    end);
  if effective_day is null or effective_day::date <= closed_through then
    raise exception 'Posting date is closed or cannot be verified' using errcode='PT409';
  end if;
  return null;
end $$;

-- Native draft creation does not change the loan. Only a gateway-created draft
-- on this connection can advance to an independently reviewed schedule change.
create function private.sacco_reschedule_reviewable(p_org uuid,p_reschedule text)
returns boolean language sql stable security definer set search_path='' as $$
 select private.gateway_allowed() and private.sacco_staff(p_org)
 and private.has_role(p_org,array['manager'])
 and p_reschedule ~ '^[1-9][0-9]{0,18}$'
 and exists (
   select 1
   from private.sacco_connection c
   join private.sacco_admission draft on draft.organisation_id=c.organisation_id
     and draft.connection_version=c.version and draft.kind='command'
     and draft.operation='loan.reschedule.request'
   join private.fineract_command_result recorded on recorded.request_id=draft.request_id
     and recorded.status='succeeded' and recorded.result->>'resource_id'=p_reschedule
     and recorded.result->>'status'='recorded'
   where c.organisation_id=p_org
 )
$$;
create function public.sacco_reschedule_reviewable(p_org uuid,p_reschedule text)
returns boolean language sql security invoker set search_path='' as $$
 select private.sacco_reschedule_reviewable(p_org,p_reschedule)
$$;
revoke all on function public.sacco_reschedule_reviewable(uuid,text),private.sacco_reschedule_reviewable(uuid,text) from public,anon,authenticated;
grant execute on function public.sacco_reschedule_reviewable(uuid,text),private.sacco_reschedule_reviewable(uuid,text) to authenticated;

-- The pinned engine has no reschedule checker permission. Reuse Yapesa's durable independent decision.
alter table private.sacco_proposal drop constraint sacco_proposal_operation_check;
alter table private.sacco_proposal add constraint sacco_proposal_operation_check check(operation in ('share.apply','share.approve','share.activate','share.purchase','share.redeem','dividend.declare','dividend.approve','teller.create','cashier.assign','cashier.allocate','cashier.settle','member.close','loan.reschedule.approve'));
create or replace function private.sacco_review(p_org uuid,p_action text,p_id uuid,p_user text,p_payload jsonb default null,p_hash text default null,p_approved boolean default null,p_status text default null,p_result jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare p private.sacco_proposal;d private.sacco_decision;r private.sacco_dispatch_result;v uuid;h text;begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'Verified SACCO staff required' using errcode='42501';end if;
 select version into strict v from private.sacco_connection where organisation_id=p_org;
 if not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false) then raise exception 'Current linked identity required' using errcode='42501';end if;
 if p_action='list' then
 return coalesce((select jsonb_agg(jsonb_build_object('id',p0.id,'name',p0.actor_id,'operation',p0.operation,'date',p0.recorded_at,'values',p0.payload,'review_hash',p0.review_hash,'status',coalesce(r0.status,case when x0.proposal_id is not null then 'reconciliation_required' when d0.approved then 'approved' when d0.approved=false then 'rejected' else 'awaiting_approval' end),'can_check',d0.proposal_id is null and p0.actor_id<>private.current_person() and p0.engine_user<>p_user and private.has_role(p_org,array['manager']),'can_execute',p0.actor_id=private.current_person() and d0.approved and d0.recorded_at>now()-interval '10 minutes' and x0.proposal_id is null) order by p0.recorded_at) from private.sacco_proposal p0 left join private.sacco_decision d0 on d0.proposal_id=p0.id left join private.sacco_dispatch x0 on x0.proposal_id=p0.id left join private.sacco_dispatch_result r0 on r0.proposal_id=p0.id where p0.organisation_id=p_org),'[]'::jsonb);end if;
 if p_id is null then raise exception 'Reference required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,57));
 select * into p from private.sacco_proposal where id=p_id and organisation_id=p_org;
 if p_action='submit' then
 if jsonb_typeof(p_payload)<>'object' or p_payload->>'operation' not in ('share.apply','share.approve','share.activate','share.purchase','share.redeem','dividend.declare','dividend.approve','teller.create','cashier.assign','cashier.allocate','cashier.settle','member.close','loan.reschedule.approve') then raise exception 'Unsupported independent approval' using errcode='22023';end if;
 h:=encode(extensions.digest(p_payload::text,'sha256'),'hex');
 if p.id is not null then
 if p.actor_id<>private.current_person() or p.engine_user<>p_user or p.connection_version<>v or p.payload<>p_payload then raise exception 'Proposal reference conflict' using errcode='23505';end if;
 select * into r from private.sacco_dispatch_result where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',r.status,'result',r.result||jsonb_build_object('review_hash',h));end if;
 if exists(select 1 from private.sacco_dispatch where proposal_id=p.id) then return jsonb_build_object('id',p.id,'status','uncertain','result',jsonb_build_object('review_hash',h));end if;
 select * into d from private.sacco_decision where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',case when d.approved then 'approved' else 'rejected' end,'result',jsonb_build_object('review_hash',h));end if;
 else
 insert into private.sacco_proposal values(p_id,p_org,private.current_person(),p_user,v,p_payload->>'operation',p_payload,h,now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_proposal',p_id,jsonb_build_object('reference_kind','auth_session','review_hash',h,'operation',p_payload->>'operation','engine_user',p_user));
 end if;
 return jsonb_build_object('id',p_id,'status','awaiting_approval','result',jsonb_build_object('reference_kind','auth_session','review_hash',h));end if;
 if p.id is null or p.review_hash is distinct from p_hash or p.connection_version<>v then raise exception 'Review changed or unavailable' using errcode='23505';end if;
 if not private.sacco_review_actor(p_org,p.actor_id,p.engine_user,v,false) then raise exception 'Maker no longer eligible' using errcode='42501';end if;
 select * into d from private.sacco_decision where proposal_id=p.id;
 if p_action='decide' then
 if p_approved is null or p.actor_id=private.current_person() or p.engine_user=p_user or not private.has_role(p_org,array['manager']) then raise exception 'Independent manager required' using errcode='42501';end if;
 if d.proposal_id is not null then
 if d.actor_id<>private.current_person() or d.engine_user<>p_user or d.approved<>p_approved then raise exception 'Already decided' using errcode='23505';end if;
 else
 insert into private.sacco_decision values(p.id,private.current_person(),p_user,p_approved,private.sacco_session_ref(),now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_decision',p.id,jsonb_build_object('reference_kind','auth_session','approved',p_approved,'review_hash',p.review_hash,'maker',p.actor_id,'engine_user',p_user));end if;
 return jsonb_build_object('id',p.id,'status',case when p_approved then 'approved' else 'rejected' end,'result','{}'::jsonb);end if;
 if p.actor_id<>private.current_person() or p.engine_user<>p_user then raise exception 'Original maker required' using errcode='42501';end if;
 if p_action='claim' then
 select * into r from private.sacco_dispatch_result where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',r.status,'result',r.result);end if;
 if d.approved is distinct from true or d.recorded_at<=now()-interval '10 minutes' or not private.sacco_review_actor(p_org,d.actor_id,d.engine_user,v,true,d.session_id) then raise exception 'Fresh independent approval required' using errcode='42501';end if;
 if exists(select 1 from private.sacco_dispatch where proposal_id=p.id) then raise exception 'Execution requires reconciliation' using errcode='23505';end if;
 insert into private.sacco_dispatch values(p.id,now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_dispatch',p.id,jsonb_build_object('reference_kind','auth_session','review_hash',p.review_hash,'approver',d.actor_id));
 return jsonb_build_object('id',p.id,'status','claimed','payload',p.payload);end if;
 if p_action='finish' then
 if p_status not in ('succeeded','rejected','uncertain') or jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>2000 or exists(select 1 from jsonb_object_keys(p_result) k where k not in ('command_id','resource_id','sub_resource_id','status','error','body_hash')) then raise exception 'Invalid result' using errcode='22023';end if;
 insert into private.sacco_dispatch_result values(p.id,p_status,p_result,now());
 return jsonb_build_object('id',p.id,'status',p_status,'result',p_result);end if;
 raise exception 'Unsupported review action' using errcode='22023';end $$;
