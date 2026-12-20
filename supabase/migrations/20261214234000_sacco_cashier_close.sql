-- The first close is scoped to a proven single-drawer institution day.
-- The gateway verifies the native office closures and ledger before committing.
create table private.sacco_cashier_close (
  organisation_id uuid not null references private.sacco_connection(organisation_id),
  day date not null,
  hold_id uuid not null unique references private.sacco_held_cash_book(hold_id),
  actor_id uuid not null references public.person(id),
  evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
  native_hash text not null check(native_hash ~ '^[a-f0-9]{64}$'),
  amount_minor bigint not null check(amount_minor >= 0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(organisation_id,day),
  foreign key(organisation_id,day) references private.sacco_posting_cutoff(organisation_id,through_day)
);
alter table private.sacco_cashier_close enable row level security;
revoke all on private.sacco_cashier_close from public,anon,authenticated,yapesa_sacco,yapesa_administrator;
create trigger immutable_sacco_cashier_close before update or delete on private.sacco_cashier_close
  for each row execute function private.immutable_record();

create function private.sacco_cashier_day_close(
  p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
  p_hold uuid default null,p_hash text default null,p_native text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=private.current_person();
  v uuid;
  active private.sacco_cash_review_hold;
  receipt private.sacco_cashier_close;
  book private.sacco_held_cash_book;
  teller private.sacco_held_cash_count;
  reviewer private.sacco_held_cash_count;
  inventory jsonb;
  expected numeric;
begin
  select version into v from private.sacco_connection where organisation_id=p_org;
  if not private.gateway_allowed() or v is null or v is distinct from p_version
    or not private.sacco_staff(p_org)
    or not private.sacco_review_actor(p_org,actor,p_user,v,true,private.sacco_session_ref()) then
    raise exception 'Verified manager required' using errcode='42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' or p_day is null
    or exists(select 1 from unnest(array[p_teller,p_cashier]) f where f is null or f !~ '^[1-9][0-9]{0,18}$')
    or (p_hold is not null and (p_hash is null or p_hash !~ '^[a-f0-9]{64}$'
      or p_native is null or p_native !~ '^[a-f0-9]{64}$')) then
    raise exception 'Invalid cashier close' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text,113));
  select c.* into receipt from private.sacco_cashier_close c join private.sacco_cash_review_hold h on h.id=c.hold_id
   where c.organisation_id=p_org and c.day=p_day and h.teller_id=p_teller and h.cashier_id=p_cashier
     and h.connection_version=v;
  if receipt.hold_id is null then
    if p_hold is null then return jsonb_build_object('closed',false); end if;
    active:=private.sacco_active_cash_review_hold(p_org);
    if active.id is distinct from p_hold or active.connection_version is distinct from v
      or active.day is distinct from p_day or active.teller_id is distinct from p_teller
      or active.cashier_id is distinct from p_cashier then
      raise exception 'Posting hold ended or changed' using errcode='23505';
    end if;
    select * into book from private.sacco_held_cash_book where hold_id=p_hold;
    select * into teller from private.sacco_held_cash_count where hold_id=p_hold and kind='count';
    select * into reviewer from private.sacco_held_cash_count where hold_id=p_hold and kind='recount';
    expected:=book.subtotal::numeric * power(10::numeric,book.digits);
    if book.hold_id is null or book.unresolved<>0 or book.evidence_hash is distinct from p_hash
      or teller.hold_id is null or reviewer.hold_id is null
      or teller.amount_minor is distinct from expected or reviewer.amount_minor is distinct from expected then
      raise exception 'The ledger and physical counts do not reconcile' using errcode='23505';
    end if;
    inventory:=private.sacco_admission_inventory(p_org);
    if (inventory->>'paused')::boolean or (inventory->>'in_flight')::bigint<>0
      or (inventory->>'uncertain_unresolved')::bigint<>0 or active.expires_at<=clock_timestamp()
      or exists(select 1 from private.sacco_posting_cutoff where organisation_id=p_org and through_day>=p_day) then
      raise exception 'Pending work or a closing cutoff prevents closure' using errcode='23505';
    end if;
    insert into private.sacco_posting_cutoff(organisation_id,through_day,evidence_hash)
      values(p_org,p_day,p_hash);
    insert into private.sacco_cashier_close(organisation_id,day,hold_id,actor_id,evidence_hash,native_hash,amount_minor)
      values(p_org,p_day,p_hold,actor,p_hash,p_native,teller.amount_minor) returning * into receipt;
    insert into private.sacco_cash_review_release(hold_id,actor_id) values(p_hold,actor);
  end if;
  select * into book from private.sacco_held_cash_book where hold_id=receipt.hold_id;
  return jsonb_build_object('closed',true,'id',receipt.hold_id,'day',receipt.day,
    'currency',book.currency,'amount',book.subtotal,'digits',book.digits,'amount_minor',receipt.amount_minor::text,'closed_at',receipt.recorded_at);
end $$;
create function public.sacco_cashier_day_close(
  p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
  p_hold uuid default null,p_hash text default null,p_native text default null
) returns jsonb language sql security invoker set search_path='' as $$
  select private.sacco_cashier_day_close(p_org,p_user,p_version,p_teller,p_cashier,p_day,p_hold,p_hash,p_native)
$$;
revoke all on function private.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text),
  public.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text)
  from public,anon,authenticated,yapesa_sacco;
grant execute on function private.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text),
  public.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text) to authenticated;
