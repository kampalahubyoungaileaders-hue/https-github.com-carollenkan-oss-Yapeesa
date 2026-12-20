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

-- Only an independently recorded native acceptance from this gateway and
-- connection may advance to a financial schedule decision.
create function private.sacco_reschedule_reviewable(p_org uuid,p_reschedule text)
returns boolean language sql stable security definer set search_path='' as $$
 select private.gateway_allowed() and private.sacco_staff(p_org)
 and private.has_role(p_org,array['manager'])
 and p_reschedule ~ '^[1-9][0-9]{0,18}$'
 and exists (
   select 1
   from private.sacco_connection c
   join private.sacco_admission a on a.organisation_id=c.organisation_id
     and a.connection_version=c.version and a.kind='command' and a.operation='checker.approve'
   join private.sacco_admission_scope review on review.kind=a.kind and review.request_id=a.request_id
   join private.fineract_command_result approved on approved.request_id=a.request_id
     and approved.status='succeeded' and approved.result->>'resource_id'=p_reschedule
   join private.fineract_command_result pending on pending.status='succeeded'
     and pending.result->>'command_id'=review.evidence->>'record'
     and pending.result->>'status'='awaiting_checker'
   join private.sacco_admission maker on maker.kind='command' and maker.request_id=pending.request_id
     and maker.organisation_id=c.organisation_id and maker.connection_version=c.version
     and maker.operation='loan.reschedule.request'
   where c.organisation_id=p_org and maker.actor_id<>a.actor_id and maker.engine_user<>a.engine_user
 )
$$;
create function public.sacco_reschedule_reviewable(p_org uuid,p_reschedule text)
returns boolean language sql security invoker set search_path='' as $$
 select private.sacco_reschedule_reviewable(p_org,p_reschedule)
$$;
revoke all on function public.sacco_reschedule_reviewable(uuid,text),private.sacco_reschedule_reviewable(uuid,text) from public,anon,authenticated;
grant execute on function public.sacco_reschedule_reviewable(uuid,text),private.sacco_reschedule_reviewable(uuid,text) to authenticated;
