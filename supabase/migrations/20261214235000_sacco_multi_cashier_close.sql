-- Preserve older receipts and record every drawer covered by new closes.
create table private.sacco_cashier_close_drawer (
  organisation_id uuid not null,
  day date not null,
  hold_id uuid not null unique references private.sacco_held_cash_book(hold_id),
  teller_id text not null,
  cashier_id text not null,
  primary key(organisation_id,day,cashier_id),
  foreign key(organisation_id,day) references private.sacco_cashier_close(organisation_id,day)
);
alter table private.sacco_cashier_close_drawer enable row level security;
revoke all on private.sacco_cashier_close_drawer from public,anon,authenticated,yapesa_sacco,yapesa_administrator;
create trigger immutable_sacco_cashier_close_drawer before update or delete on private.sacco_cashier_close_drawer
  for each row execute function private.immutable_record();
insert into private.sacco_cashier_close_drawer
  select r.organisation_id,r.day,r.hold_id,h.teller_id,h.cashier_id
  from private.sacco_cashier_close r join private.sacco_cash_review_hold h on h.id=r.hold_id;

drop function public.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text);
drop function private.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text);

create function private.sacco_cashier_day_close(
  p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
  p_hold uuid default null,p_hash text default null,p_native text default null,p_drawers jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=private.current_person();
  v uuid;
  cur text;
  active private.sacco_cash_review_hold;
  receipt private.sacco_cashier_close;
  book private.sacco_held_cash_book;
  counts private.sacco_held_cash_count;
  reviewer private.sacco_held_cash_count;
  item record;
  expected numeric;
  total numeric:=0;
  digits integer;
  anchor_found boolean:=false;
  inventory jsonb;
  proofs jsonb;
  proof_hash text;
  drawer_count integer;
begin
  select c.version,o.currency into v,cur
    from private.sacco_connection c join public.organisation o on o.id=c.organisation_id
    where c.organisation_id=p_org;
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
  select c.* into receipt from private.sacco_cashier_close c
    join private.sacco_cashier_close_drawer d using(organisation_id,day)
    join private.sacco_cash_review_hold h on h.id=d.hold_id
    where c.organisation_id=p_org and c.day=p_day and d.teller_id=p_teller and d.cashier_id=p_cashier
      and h.connection_version=v;
  if receipt.hold_id is null then
    if p_hold is null then return jsonb_build_object('closed',false); end if;
    active:=private.sacco_active_cash_review_hold(p_org);
    if active.id is distinct from p_hold or active.connection_version is distinct from v
      or active.day is distinct from p_day or active.teller_id is distinct from p_teller
      or active.cashier_id is distinct from p_cashier then
      raise exception 'Posting hold ended or changed' using errcode='23505';
    end if;
    proofs:=p_drawers;
    if proofs is null then
      select jsonb_build_array(jsonb_build_object('teller',p_teller,'cashier',p_cashier,
        'staff',b.staff_id,'hash',p_hash,'hold',p_hold)) into proofs
        from private.sacco_held_cash_book b where b.hold_id=p_hold;
    end if;
    if proofs is null or jsonb_typeof(proofs) <> 'array' or octet_length(proofs::text)>12000 then
      raise exception 'Invalid close drawer proofs' using errcode='22023';
    end if;
    if jsonb_array_length(proofs) not between 1 and 20 then
      raise exception 'Invalid close drawer count' using errcode='22023';
    end if;
    if (select count(distinct d->>'cashier') from jsonb_array_elements(proofs) d)<>jsonb_array_length(proofs)
      or (select count(distinct d->>'hold') from jsonb_array_elements(proofs) d)<>jsonb_array_length(proofs) then
      raise exception 'Repeated close drawer or hold' using errcode='22023';
    end if;
    for item in select * from jsonb_to_recordset(proofs) as d(teller text,cashier text,staff text,hash text,hold uuid) loop
      if exists(select 1 from unnest(array[item.teller,item.cashier,item.staff]) f where f is null or f !~ '^[1-9][0-9]{0,18}$')
        or item.hash is null or item.hash !~ '^[a-f0-9]{64}$' then
        raise exception 'Invalid close drawer reference' using errcode='22023';
      end if;
      -- The API re-reads every drawer under the final hold. Bind its result
      -- to the latest saved book, including books whose recount is pending.
      select b.* into book from private.sacco_held_cash_book b
        join private.sacco_cash_review_hold h on h.id=b.hold_id
        where h.organisation_id=p_org and h.connection_version=v and h.day=p_day
          and h.teller_id=item.teller and h.cashier_id=item.cashier
        order by b.saved_at desc,b.hold_id desc limit 1;
      if book.hold_id is null or book.hold_id is distinct from item.hold
        or book.staff_id is distinct from item.staff or book.evidence_hash is distinct from item.hash
        or book.unresolved<>0 or book.currency<>cur or (digits is not null and book.digits<>digits) then
        raise exception 'The latest drawer evidence is incomplete or changed' using errcode='23505';
      end if;
      digits:=book.digits;
      select * into counts from private.sacco_held_cash_count where hold_id=book.hold_id and kind='count';
      select * into reviewer from private.sacco_held_cash_count where hold_id=book.hold_id and kind='recount';
      expected:=book.subtotal::numeric * power(10::numeric,digits);
      if counts.hold_id is null or reviewer.hold_id is null
        or counts.staff_id is distinct from item.staff
        or counts.amount_minor is distinct from expected or reviewer.amount_minor is distinct from expected then
        raise exception 'The ledger and physical counts do not reconcile' using errcode='23505';
      end if;
      total:=total+counts.amount_minor;
      if item.hold=p_hold and item.teller=p_teller and item.cashier=p_cashier and item.hash=p_hash then
        anchor_found:=true;
      end if;
    end loop;
    if not anchor_found or total>9223372036854775807::numeric then
      raise exception 'The current drawer or exact closing total is invalid' using errcode='23505';
    end if;
    inventory:=private.sacco_admission_inventory(p_org);
    if (inventory->>'paused')::boolean or (inventory->>'in_flight')::bigint<>0
      or (inventory->>'uncertain_unresolved')::bigint<>0 or active.expires_at<=clock_timestamp()
      or exists(select 1 from private.sacco_posting_cutoff where organisation_id=p_org and through_day>=p_day) then
      raise exception 'Pending work or a closing cutoff prevents closure' using errcode='23505';
    end if;
    proof_hash:=encode(sha256(convert_to(jsonb_build_array(p_native,proofs)::text,'UTF8')),'hex');
    insert into private.sacco_posting_cutoff(organisation_id,through_day,evidence_hash) values(p_org,p_day,proof_hash);
    insert into private.sacco_cashier_close(organisation_id,day,hold_id,actor_id,evidence_hash,native_hash,amount_minor)
      values(p_org,p_day,p_hold,actor,proof_hash,p_native,total::bigint) returning * into receipt;
    insert into private.sacco_cashier_close_drawer(organisation_id,day,hold_id,teller_id,cashier_id)
      select p_org,p_day,d.hold,d.teller,d.cashier from jsonb_to_recordset(proofs) as d(teller text,cashier text,hold uuid);
    insert into private.sacco_cash_review_release(hold_id,actor_id) values(p_hold,actor);
  end if;
  select * into book from private.sacco_held_cash_book where hold_id=receipt.hold_id;
  select count(*) into drawer_count from private.sacco_cashier_close_drawer
    where organisation_id=p_org and day=p_day;
  return jsonb_build_object('closed',true,'id',receipt.hold_id,'day',receipt.day,
    'currency',book.currency,'amount',trim_scale(receipt.amount_minor::numeric/power(10::numeric,book.digits))::text,
    'digits',book.digits,'amount_minor',receipt.amount_minor::text,'closed_at',receipt.recorded_at,'drawer_count',drawer_count);
end $$;
create function public.sacco_cashier_day_close(
  p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
  p_hold uuid default null,p_hash text default null,p_native text default null,p_drawers jsonb default null
) returns jsonb language sql security invoker set search_path='' as $$
  select private.sacco_cashier_day_close(p_org,p_user,p_version,p_teller,p_cashier,p_day,p_hold,p_hash,p_native,p_drawers)
$$;
revoke all on function private.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text,jsonb),
  public.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text,jsonb)
  from public,anon,authenticated,yapesa_sacco;
grant execute on function private.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text,jsonb),
  public.sacco_cashier_day_close(uuid,text,uuid,text,text,date,uuid,text,text,jsonb) to authenticated;
