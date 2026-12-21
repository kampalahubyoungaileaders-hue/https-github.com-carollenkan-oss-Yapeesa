-- Continue known dated staff work after a verified cash cutoff.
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
    when 'member.create' then 'submittedOnDate'
    when 'savings.apply' then 'submittedOnDate'
    when 'savings.approve' then 'approvedOnDate'
    when 'loan.apply' then 'submittedOnDate'
    when 'loan.approve' then 'approvedOnDate'
    when 'loan.writeoff' then 'transactionDate'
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

