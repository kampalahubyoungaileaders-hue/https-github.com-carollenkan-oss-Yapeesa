-- Durable gateway guard for an institution-wide posting cutoff. The cutoff
-- writer belongs to the future close transaction. Staff cannot set a cutoff
-- from a drawer count or use this table to bypass native accounting controls.
create table private.sacco_posting_cutoff (
  organisation_id uuid not null references private.sacco_connection(organisation_id),
  through_day date not null check(isfinite(through_day)),
  evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (organisation_id, through_day)
);
alter table private.sacco_posting_cutoff enable row level security;
revoke all on private.sacco_posting_cutoff from public, anon, authenticated, yapesa_sacco, yapesa_administrator;
create trigger immutable_posting_cutoff
  before update or delete on private.sacco_posting_cutoff
  for each row execute function private.immutable_record();

create function private.sacco_serialise_posting_cutoff()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  previous_day date;
  local_day date;
begin
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Posting cutoff requires read committed isolation' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(new.organisation_id::text,113));
  select max(c.through_day) into previous_day from private.sacco_posting_cutoff c
    where c.organisation_id=new.organisation_id;
  select (clock_timestamp() at time zone o.time_zone)::date into strict local_day
    from public.organisation o where o.id=new.organisation_id;
  if new.through_day <= previous_day or new.through_day > local_day then
    raise exception 'Posting cutoff must advance to a current or earlier day' using errcode='22023';
  end if;
  new.recorded_at:=clock_timestamp();
  return new;
end $$;
revoke all on function private.sacco_serialise_posting_cutoff() from public, anon, authenticated;
create trigger serialise_posting_cutoff
  before insert on private.sacco_posting_cutoff
  for each row execute function private.sacco_serialise_posting_cutoff();

-- The admission trigger already takes the institution lock. A deferred check
-- reads its immutable scope, which is written later in the same transaction.
-- Legacy claim entry points that omit scope cannot avoid this check.
create function private.sacco_guard_posting_cutoff()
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
    when 'cashier.allocate' then 'txnDate'
    when 'cashier.settle' then 'txnDate'
    end);
  if effective_day is null or effective_day::date <= closed_through then
    raise exception 'Posting date is closed or cannot be verified' using errcode='PT409';
  end if;
  return null;
end $$;
revoke all on function private.sacco_guard_posting_cutoff() from public, anon, authenticated;
create constraint trigger guard_posting_cutoff
  after insert on private.sacco_admission deferrable initially deferred
  for each row execute function private.sacco_guard_posting_cutoff();
