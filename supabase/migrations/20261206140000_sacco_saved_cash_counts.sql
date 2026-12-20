-- Count evidence only. This does not lock a drawer, post an adjustment or close a day.
-- Founder policy: any nonzero variance blocks closing; independent verification
-- therefore cannot accept a nonzero original or independently recounted variance.
create table private.sacco_cash_count (
 id uuid primary key,
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 connection_version uuid not null,
 teller_id text not null check(teller_id ~ '^[1-9][0-9]{0,18}$'),
 cashier_id text not null check(cashier_id ~ '^[1-9][0-9]{0,18}$'),
 staff_id text not null check(staff_id ~ '^[1-9][0-9]{0,18}$'),
 day date not null,
 currency text not null references public.currency_reference(code),
 digits smallint not null check(digits between 0 and 6),
 expected_minor bigint not null,
 counted_minor bigint not null check(counted_minor>=0),
 variance_minor bigint not null,
 book jsonb not null check(jsonb_typeof(book)='object' and octet_length(book::text)<=8192),
 note text not null check(length(btrim(note)) between 1 and 500),
 review_hash text not null check(review_hash ~ '^[a-f0-9]{64}$'),
 recorded_at timestamptz not null default now(),
 check(variance_minor::numeric=counted_minor::numeric-expected_minor::numeric)
);
create index on private.sacco_cash_count(organisation_id,teller_id,cashier_id,recorded_at desc);
create index on private.sacco_cash_count(actor_id);
create table private.sacco_cash_count_review (
 count_id uuid primary key references private.sacco_cash_count(id),
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 verified boolean not null,
 recounted_minor bigint check(recounted_minor>=0),
 note text not null check(length(btrim(note)) between 1 and 500),
 recorded_at timestamptz not null default now(),
 check(not verified or recounted_minor is not null)
);
create index on private.sacco_cash_count_review(actor_id);
alter table private.sacco_cash_count enable row level security;
alter table private.sacco_cash_count_review enable row level security;
revoke all on private.sacco_cash_count,private.sacco_cash_count_review from public,anon,authenticated;
create trigger immutable_cash_count before update or delete on private.sacco_cash_count for each row execute function private.immutable_record();
create trigger immutable_cash_count_review before update or delete on private.sacco_cash_count_review for each row execute function private.immutable_record();
create function private.sacco_cash_counts(p_org uuid,p_user text,p_action text,p_teller text,p_cashier text,p_id uuid default null,p_book jsonb default null,p_counted text default null,p_note text default null,p_review_hash text default null,p_reviewer_staff text default null,p_offset integer default 0)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;e text;person uuid:=private.current_person();p private.sacco_cash_count;d private.sacco_cash_count_review;ident jsonb;totals jsonb;expected bigint;counted bigint;variance numeric;h text;currency text;key text;begin
 select c.version,c.endpoint_hash,o.currency into v,e,currency from private.sacco_connection c join public.organisation o on o.id=c.organisation_id where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.has_role(p_org,array['manager','teller']) or not private.sacco_staff(p_org) or not private.sacco_review_actor(p_org,person,p_user,v,false,private.sacco_session_ref()) then raise exception 'Current verified linked staff required' using errcode='42501';end if;
 if p_teller !~ '^[1-9][0-9]{0,18}$' or p_cashier !~ '^[1-9][0-9]{0,18}$' or p_teller is null or p_cashier is null or p_offset<0 or p_offset>1000000 or p_action is null or (p_reviewer_staff is not null and p_reviewer_staff !~ '^[1-9][0-9]{0,18}$') then raise exception 'Invalid count scope' using errcode='22023';end if;
 if p_action in ('list','get') then
  return coalesce((select jsonb_agg(item order by at_date desc,ref desc) from (
   select p0.recorded_at at_date,p0.id ref,jsonb_build_object('id',p0.id,'actor',p0.actor_id,'engine_user',p0.engine_user,'day',p0.day,'currency',p0.currency,'digits',p0.digits,'expected_minor',p0.expected_minor::text,'counted_minor',p0.counted_minor::text,'variance_minor',p0.variance_minor::text,'book',p0.book,'note',p0.note,'review_hash',p0.review_hash,'recorded_at',p0.recorded_at,'status',case when d0.verified then 'verified' when d0.verified=false then 'rejected' when p0.variance_minor<>0 then 'variance_unresolved' else 'awaiting_verification' end,'can_review',d0.count_id is null and p0.actor_id<>person and p0.engine_user<>p_user and p0.staff_id is distinct from p_reviewer_staff and private.has_role(p_org,array['manager']),'can_verify',d0.count_id is null and p0.variance_minor=0 and p0.actor_id<>person and p0.engine_user<>p_user and p0.staff_id is distinct from p_reviewer_staff and private.has_role(p_org,array['manager']),'review_actor',d0.actor_id,'review_note',d0.note,'recounted_minor',d0.recounted_minor::text,'reviewed_at',d0.recorded_at,'closed',false) item
   from private.sacco_cash_count p0 left join private.sacco_cash_count_review d0 on d0.count_id=p0.id
   where p0.organisation_id=p_org and p0.connection_version=v and p0.teller_id=p_teller and p0.cashier_id=p_cashier and (p0.actor_id=person or private.has_role(p_org,array['manager'])) and (p_action='list' or p0.id=p_id)
   order by p0.recorded_at desc,p0.id desc limit 50 offset p_offset
  ) q),'[]'::jsonb);
 end if;
 if p_id is null or p_note is null or length(btrim(p_note)) not between 1 and 500 then raise exception 'Count reference and explanation required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,98));
 select * into p from private.sacco_cash_count where id=p_id and organisation_id=p_org and connection_version=v and teller_id=p_teller and cashier_id=p_cashier;
 if p_action='submit' then
  if p_book is null or jsonb_typeof(p_book)<>'object' or octet_length(p_book::text)>8192 or exists(select 1 from jsonb_object_keys(p_book) k where k not in ('identity','totals','source')) or p_book->>'source' is distinct from 'verified-native-cash-report-v1' then raise exception 'Invalid native count evidence' using errcode='22023';end if;
  ident:=p_book->'identity';totals:=p_book->'totals';
  if jsonb_typeof(ident) is distinct from 'object' or jsonb_typeof(totals) is distinct from 'object' or ident->>'organisation' is distinct from p_org::text or ident->>'version' is distinct from v::text or ident->>'endpoint_hash' is distinct from e or ident->>'teller' is distinct from p_teller or ident->>'cashier' is distinct from p_cashier or ident->>'staff' !~ '^[1-9][0-9]{0,18}$' or ident->>'staff' is null or ident->>'currency' is distinct from currency or ident->>'digits' !~ '^[0-6]$' or ident->>'digits' is null or ident->>'start' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or ident->>'start' is null or ident->>'start' is distinct from ident->>'end' then raise exception 'Native assignment changed' using errcode='22023';end if;
  foreach key in array array['allocated','inward','outward','settled','expected'] loop
   if totals->>key is null or totals->>key !~ '^-?(0|[1-9][0-9]{0,18})$' or (totals->>key)::numeric not between -9223372036854775808::numeric and 9223372036854775807::numeric or (key<>'expected' and (totals->>key)::numeric<0) then raise exception 'Invalid exact totals' using errcode='22023';end if;
  end loop;
  if totals->>'transactions' is null or totals->>'transactions' !~ '^(0|[1-9][0-9]{0,18})$' or (totals->>'allocated')::numeric+(totals->>'inward')::numeric-(totals->>'outward')::numeric-(totals->>'settled')::numeric<>(totals->>'expected')::numeric or p_counted is null or p_counted !~ '^(0|[1-9][0-9]{0,18})$' or p_counted::numeric>9223372036854775807::numeric then raise exception 'Invalid physical count' using errcode='22023';end if;
  if (ident->>'start')::date>(select (now() at time zone o.time_zone)::date from public.organisation o where o.id=p_org) then raise exception 'Future assignment count not allowed' using errcode='22023';end if;
  expected:=(totals->>'expected')::bigint;counted:=p_counted::bigint;variance:=counted::numeric-expected::numeric;
  if variance not between -9223372036854775808::numeric and 9223372036854775807::numeric then raise exception 'Count exceeds exact storage bound' using errcode='22023';end if;
  if p.id is not null then
   if p.actor_id<>person or p.engine_user<>p_user or p.counted_minor<>counted or p.note<>btrim(p_note) or p.book->'identity'<>ident then raise exception 'Count request reference conflict' using errcode='23505';end if;
   return jsonb_build_object('id',p.id,'review_hash',p.review_hash,'recorded_at',p.recorded_at,'closed',false);
  end if;
  h:=encode(extensions.digest(jsonb_build_object('org',p_org,'actor',person,'user',p_user,'book',p_book,'counted',p_counted,'note',btrim(p_note))::text,'sha256'),'hex');
  insert into private.sacco_cash_count(id,organisation_id,actor_id,engine_user,connection_version,teller_id,cashier_id,staff_id,day,currency,digits,expected_minor,counted_minor,variance_minor,book,note,review_hash)
  values(p_id,p_org,person,p_user,v,p_teller,p_cashier,ident->>'staff',(ident->>'start')::date,currency,(ident->>'digits')::smallint,expected,counted,variance::bigint,p_book,btrim(p_note),h) returning * into p;
  insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,person,private.sacco_session_ref(),'sacco_cash_count_recorded',p_id,jsonb_build_object('reference_kind','auth_session','review_hash',h,'cashier',p_cashier,'variance_minor',variance::text));
  return jsonb_build_object('id',p_id,'review_hash',h,'recorded_at',p.recorded_at,'closed',false);
 end if;
 if p_action not in ('verify','reject') or p.id is null or p.review_hash is distinct from p_review_hash then raise exception 'Count not available or changed' using errcode='23505';end if;
 if not private.has_role(p_org,array['manager']) or p.actor_id=person or p.engine_user=p_user or p.staff_id=p_reviewer_staff then raise exception 'Different verified manager required' using errcode='42501';end if;
 select * into d from private.sacco_cash_count_review where count_id=p.id;
 if found then
  if d.actor_id<>person or d.engine_user<>p_user or d.verified<>(p_action='verify') or d.note<>btrim(p_note) or (p_action='verify' and d.recounted_minor::text is distinct from p_counted) then raise exception 'Count already reviewed' using errcode='23505';end if;
  return jsonb_build_object('id',p.id,'verified',d.verified,'closed',false);
 end if;
 if p_action='verify' and (p.variance_minor<>0 or p_book is distinct from p.book or p_counted is null or p_counted is distinct from p.counted_minor::text) then raise exception 'Zero original and independently recounted variance with unchanged book required' using errcode='23505';end if;
 insert into private.sacco_cash_count_review values(p.id,person,p_user,p_action='verify',case when p_action='verify' then p_counted::bigint else null end,btrim(p_note),now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,person,private.sacco_session_ref(),'sacco_cash_count_reviewed',p.id,jsonb_build_object('reference_kind','auth_session','verified',p_action='verify','review_hash',p.review_hash));
 return jsonb_build_object('id',p.id,'verified',p_action='verify','closed',false);
end $$;
revoke all on function private.sacco_cash_counts(uuid,text,text,text,text,uuid,jsonb,text,text,text,text,integer) from public,anon,authenticated;
create function public.sacco_cash_counts(p_org uuid,p_user text,p_action text,p_teller text,p_cashier text,p_id uuid default null,p_book jsonb default null,p_counted text default null,p_note text default null,p_review_hash text default null,p_reviewer_staff text default null,p_offset integer default 0)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_cash_counts(p_org,p_user,p_action,p_teller,p_cashier,p_id,p_book,p_counted,p_note,p_review_hash,p_reviewer_staff,p_offset)$$;
revoke all on function public.sacco_cash_counts(uuid,text,text,text,text,uuid,jsonb,text,text,text,text,integer) from public,anon;
grant execute on function private.sacco_cash_counts(uuid,text,text,text,text,uuid,jsonb,text,text,text,text,integer),public.sacco_cash_counts(uuid,text,text,text,text,uuid,jsonb,text,text,text,text,integer) to authenticated;
