-- Two blind counts against one saved review. These records do not close a day.
create table private.sacco_held_cash_book (
 hold_id uuid primary key references private.sacco_cash_review_hold(id),
 staff_id text not null check(staff_id ~ '^[1-9][0-9]{0,18}$'),
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 evidence_hash text not null check(evidence_hash ~ '^[a-f0-9]{64}$'),
 currency text not null references public.currency_reference(code),
 digits integer not null check(digits between 0 and 4),
 subtotal text not null check(subtotal ~ '^-?(0|[1-9][0-9]{0,32})(\.[0-9]{1,6})?$'),
 unresolved integer not null check(unresolved between 0 and 200),
 saved_at timestamptz not null default clock_timestamp()
);
create table private.sacco_held_cash_count (
 hold_id uuid not null references private.sacco_held_cash_book(hold_id),
 kind text not null check(kind in ('count','recount')),
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 staff_id text not null check(staff_id ~ '^[1-9][0-9]{0,18}$'),
 amount_minor bigint not null check(amount_minor>=0),
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(hold_id,kind)
);
alter table private.sacco_held_cash_book enable row level security;
alter table private.sacco_held_cash_count enable row level security;
revoke all on private.sacco_held_cash_book,private.sacco_held_cash_count from public,anon,authenticated,yapesa_sacco;
create trigger immutable_held_cash_book before update or delete on private.sacco_held_cash_book for each row execute function private.immutable_record();
create trigger immutable_held_cash_count before update or delete on private.sacco_held_cash_count for each row execute function private.immutable_record();

create function private.sacco_held_cash_review(
 p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
 p_drawer_staff text,p_staff text,p_action text,p_hold uuid default null,p_snapshot jsonb default null,
 p_amount text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 v uuid;cur text;precision_digits int; actor uuid:=private.current_person(); manager boolean;
 active private.sacco_cash_review_hold; h private.sacco_cash_review_hold;
 book private.sacco_held_cash_book; teller private.sacco_held_cash_count; reviewer private.sacco_held_cash_count;
 saved private.sacco_held_cash_count; amount numeric; live boolean;
begin
 select c.version,o.currency,r.minor_digits into v,cur,precision_digits
 from private.sacco_connection c join public.organisation o on o.id=c.organisation_id
 join public.currency_reference r on r.code=o.currency where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or v is distinct from p_version
 or not private.sacco_staff(p_org) or not private.has_role(p_org,array['teller','manager'])
 or not private.sacco_review_actor(p_org,actor,p_user,v,false,private.sacco_session_ref()) then
  raise exception 'Current verified cashier staff required' using errcode='42501';
 end if;
 manager:=private.has_role(p_org,array['manager']);
 if not manager and p_staff is distinct from p_drawer_staff then raise exception 'Own cashier required' using errcode='42501';end if;
 if current_setting('transaction_isolation')<>'read committed' or p_day is null
 or p_action is null or p_action not in ('read','save','count','recount')
 or (p_action<>'read' and p_hold is null)
 or exists(select 1 from unnest(array[p_teller,p_cashier,p_drawer_staff]) f where f is null or f !~ '^[1-9][0-9]{0,18}$')
 or (p_staff is not null and p_staff !~ '^[1-9][0-9]{0,18}$') then
  raise exception 'Invalid held cash review' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,113));
 active:=private.sacco_active_cash_review_hold(p_org);
 if p_action='read' and p_hold is null then
  select b.hold_id into p_hold from private.sacco_held_cash_book b
   join private.sacco_cash_review_hold x on x.id=b.hold_id
   where x.organisation_id=p_org and x.connection_version=v and x.day=p_day
   and x.teller_id=p_teller and x.cashier_id=p_cashier and b.staff_id=p_drawer_staff
   order by b.saved_at desc,b.hold_id desc limit 1;
  if p_hold is null then return jsonb_build_object('status','unavailable','closed',false);end if;
 end if;
 select * into h from private.sacco_cash_review_hold where id=p_hold and organisation_id=p_org
  and connection_version=v and day=p_day and teller_id=p_teller and cashier_id=p_cashier;
 if h.id is null then raise exception 'Cash review hold unavailable' using errcode='23505';end if;
 live:=active.id is not distinct from h.id;
 select * into book from private.sacco_held_cash_book where hold_id=h.id;
 if book.hold_id is not null and book.staff_id<>p_drawer_staff then
  raise exception 'Cash assignment changed' using errcode='23505';
 end if;
 if p_action='save' then
  if not manager then raise exception 'Manager required' using errcode='42501';end if;
  if jsonb_typeof(p_snapshot) is distinct from 'object' or octet_length(p_snapshot::text)>1024
  or p_snapshot->>'currency' is distinct from cur or (p_snapshot->>'hash') is null or p_snapshot->>'hash' !~ '^[a-f0-9]{64}$'
  or (p_snapshot->>'subtotal') is null or p_snapshot->>'subtotal' !~ '^-?(0|[1-9][0-9]{0,32})(\.[0-9]{1,6})?$'
  or (p_snapshot->>'unresolved') is null or p_snapshot->>'unresolved' !~ '^(0|[1-9][0-9]{0,2})$'
  or (p_snapshot->>'unresolved')::int>200 then
   raise exception 'Invalid saved cash evidence' using errcode='22023';
  end if;
  if book.hold_id is null then
   if not live or h.expires_at<=clock_timestamp() then raise exception 'Posting hold expired or released' using errcode='23505';end if;
   insert into private.sacco_held_cash_book values(h.id,p_drawer_staff,actor,p_user,p_snapshot->>'hash',
    cur,precision_digits,p_snapshot->>'subtotal',(p_snapshot->>'unresolved')::int,clock_timestamp()) returning * into book;
  elsif book.evidence_hash is distinct from p_snapshot->>'hash' or book.subtotal is distinct from p_snapshot->>'subtotal'
   or book.unresolved is distinct from (p_snapshot->>'unresolved')::int or book.currency<>cur
   or book.digits<>precision_digits then
    raise exception 'Saved cash figures changed' using errcode='23505';
  end if;
 end if;
 if book.hold_id is null then
  if p_action='read' then return jsonb_build_object('status','unavailable','closed',false);end if;
  raise exception 'Save the held cash figures first' using errcode='23505';
 end if;
 if book.currency<>cur or book.digits<>precision_digits then raise exception 'Cash currency changed' using errcode='23505';end if;
 select * into teller from private.sacco_held_cash_count where hold_id=h.id and kind='count';
 select * into reviewer from private.sacco_held_cash_count where hold_id=h.id and kind='recount';
 if p_action in ('count','recount') then
  if p_staff is null or (p_action='count' and p_staff<>p_drawer_staff)
  or (p_action='recount' and (not manager or p_staff=p_drawer_staff
    or teller.hold_id is null or teller.actor_id=actor or teller.engine_user=p_user or teller.staff_id=p_staff)) then
   raise exception 'Independent cashier and manager required' using errcode='42501';
  end if;
  if p_amount is null or p_amount !~ '^(0|[1-9][0-9]{0,18})(\.[0-9]{1,6})?$' then
   raise exception 'Invalid physical cash amount' using errcode='22023';
  end if;
  amount:=p_amount::numeric * power(10::numeric,precision_digits);
  if amount<>trunc(amount) or amount>9223372036854775807::numeric then
   raise exception 'Invalid physical cash precision or size' using errcode='22023';
  end if;
  saved:=case when p_action='count' then teller else reviewer end;
  if saved.hold_id is not null then
   if saved.actor_id<>actor or saved.engine_user<>p_user or saved.staff_id<>p_staff or saved.amount_minor<>amount then
    raise exception 'Cash count already recorded' using errcode='23505';
   end if;
  else
   if not live or h.expires_at<=clock_timestamp() then raise exception 'Posting hold expired or released' using errcode='23505';end if;
   if p_action='recount' and (p_snapshot->>'hash') is distinct from book.evidence_hash then
    raise exception 'Saved cash evidence changed before recount' using errcode='23505';
   end if;
   insert into private.sacco_held_cash_count values(h.id,p_action,actor,p_user,p_staff,amount::bigint,clock_timestamp())
    returning * into saved;
   if p_action='count' then teller:=saved;else reviewer:=saved;end if;
  end if;
 end if;
 return jsonb_build_object(
  'hold_id',h.id,'day',h.day,'currency',book.currency,'digits',book.digits,'expires_at',h.expires_at,
  'status',case when reviewer.hold_id is not null then
   case when reviewer.amount_minor=teller.amount_minor then 'counts_agree' else 'counts_differ' end
   when not live then 'hold_ended'
   when teller.hold_id is null then 'awaiting_count' else 'awaiting_recount' end,
  'can_count',live and teller.hold_id is null and p_staff=p_drawer_staff,
  'can_recount',live and manager and reviewer.hold_id is null and teller.hold_id is not null
   and p_staff<>p_drawer_staff and teller.actor_id<>actor and teller.engine_user<>p_user and teller.staff_id<>p_staff,
  'count_minor',case when reviewer.hold_id is not null then teller.amount_minor::text end,
  'recount_minor',case when reviewer.hold_id is not null then reviewer.amount_minor::text end,
  'unresolved',case when manager then book.unresolved end,
  'evidence_hash',case when manager then book.evidence_hash end,
  'subtotal',case when manager and reviewer.hold_id is not null then book.subtotal end,
  'coverage_complete',false,'closed',false
 );
end $$;
create function public.sacco_held_cash_review(
 p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,
 p_drawer_staff text,p_staff text,p_action text,p_hold uuid default null,p_snapshot jsonb default null,p_amount text default null
) returns jsonb language sql security invoker set search_path='' as $$
 select private.sacco_held_cash_review(p_org,p_user,p_version,p_teller,p_cashier,p_day,p_drawer_staff,p_staff,p_action,p_hold,p_snapshot,p_amount)
$$;
revoke all on function private.sacco_held_cash_review(uuid,text,uuid,text,text,date,text,text,text,uuid,jsonb,text),
 public.sacco_held_cash_review(uuid,text,uuid,text,text,date,text,text,text,uuid,jsonb,text) from public,anon,authenticated,yapesa_sacco;
grant execute on function private.sacco_held_cash_review(uuid,text,uuid,text,text,date,text,text,text,uuid,jsonb,text),
 public.sacco_held_cash_review(uuid,text,uuid,text,text,date,text,text,text,uuid,jsonb,text) to authenticated;
