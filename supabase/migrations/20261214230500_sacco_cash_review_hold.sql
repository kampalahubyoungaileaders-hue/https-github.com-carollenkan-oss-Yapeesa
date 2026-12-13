-- Expiring, institution-wide Yapesa admission holds for a cashier-day review.
-- Operations outside the gateway are outside this control.
create table private.sacco_cash_review_hold (
 id uuid primary key,
 organisation_id uuid not null references private.sacco_connection(organisation_id),
 connection_version uuid not null,
 actor_id uuid not null references public.person(id),
 engine_user text not null check(engine_user ~ '^[1-9][0-9]{0,18}$'),
 teller_id text not null check(teller_id ~ '^[1-9][0-9]{0,18}$'),
 cashier_id text not null check(cashier_id ~ '^[1-9][0-9]{0,18}$'),
 day date not null,
 started_at timestamptz not null,
 expires_at timestamptz not null check(expires_at > started_at)
);
create index on private.sacco_cash_review_hold(organisation_id,expires_at);
create table private.sacco_cash_review_release (
 hold_id uuid primary key references private.sacco_cash_review_hold(id),
 actor_id uuid not null references public.person(id),
 released_at timestamptz not null default clock_timestamp()
);
alter table private.sacco_cash_review_hold enable row level security;
alter table private.sacco_cash_review_release enable row level security;
revoke all on private.sacco_cash_review_hold,private.sacco_cash_review_release from public,anon,authenticated,yapesa_sacco;
create trigger immutable_cash_review_hold before update or delete on private.sacco_cash_review_hold for each row execute function private.immutable_record();
create trigger immutable_cash_review_release before update or delete on private.sacco_cash_review_release for each row execute function private.immutable_record();

create function private.sacco_active_cash_review_hold(p_org uuid)
returns private.sacco_cash_review_hold language sql volatile security definer set search_path='' as $$
 select h from private.sacco_cash_review_hold h
 where h.organisation_id=p_org and h.expires_at>clock_timestamp()
 and not exists(select 1 from private.sacco_cash_review_release r where r.hold_id=h.id)
 order by h.started_at desc limit 1
$$;
revoke all on function private.sacco_active_cash_review_hold(uuid) from public,anon,authenticated,yapesa_sacco;

-- The existing admission trigger takes the same institution lock before
-- inserting this row. Rejected inserts roll back the original dispatch claim.
create function private.sacco_guard_cash_review_hold()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(new.organisation_id::text,113));
 if (private.sacco_active_cash_review_hold(new.organisation_id)).id is not null then
  raise exception 'Posting held for cashier day review' using errcode='PT423';
 end if;
 return new;
end $$;
revoke all on function private.sacco_guard_cash_review_hold() from public,anon,authenticated,yapesa_sacco;
create trigger sacco_cash_review_hold_guard before insert on private.sacco_admission
 for each row execute function private.sacco_guard_cash_review_hold();

create function private.sacco_cash_review_control(
 p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,p_action text,p_id uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;today date;person uuid:=private.current_person();
 h private.sacco_cash_review_hold;active private.sacco_cash_review_hold;
 inventory jsonb;at_time timestamptz;same_drawer boolean;
begin
 select c.version,(clock_timestamp() at time zone o.time_zone)::date into v,today
 from private.sacco_connection c join public.organisation o on o.id=c.organisation_id where c.organisation_id=p_org;
 if not private.gateway_allowed() or v is null or v is distinct from p_version
 or not private.sacco_staff(p_org)
 or not private.sacco_review_actor(p_org,person,p_user,v,true,private.sacco_session_ref()) then
  raise exception 'Current linked manager required' using errcode='42501';
 end if;
 if current_setting('transaction_isolation')<>'read committed'
 or p_day is null or p_action is null or p_action not in ('status','start','release')
 or (p_action<>'status' and p_id is null)
 or exists(select 1 from unnest(array[p_teller,p_cashier]) a where a is null or a !~ '^[1-9][0-9]{0,18}$') then
  raise exception 'Invalid cashier review hold' using errcode='22023';
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,113));
 if p_action='start' then
  select * into h from private.sacco_cash_review_hold where id=p_id;
  if h.id is not null then
   if h.organisation_id<>p_org or h.connection_version<>v or h.actor_id<>person
   or h.engine_user<>p_user or h.teller_id<>p_teller or h.cashier_id<>p_cashier or h.day<>p_day then
    raise exception 'Hold reference already used' using errcode='23505';
   end if;
  else
   if p_day<>today then return jsonb_build_object('status','not_today');end if;
   active:=private.sacco_active_cash_review_hold(p_org);
   if active.id is not null then return jsonb_build_object('status','busy');end if;
   inventory:=private.sacco_admission_inventory(p_org);
   if (inventory->>'paused')::boolean
   or (inventory->>'in_flight')::bigint<>0 or (inventory->>'uncertain_unresolved')::bigint<>0 then
    return jsonb_build_object('status','unsettled');
   end if;
   at_time:=clock_timestamp();
   insert into private.sacco_cash_review_hold values(p_id,p_org,v,person,p_user,p_teller,p_cashier,p_day,at_time,at_time+interval '10 minutes');
  end if;
 elsif p_action='release' then
  select * into h from private.sacco_cash_review_hold where id=p_id and organisation_id=p_org and connection_version=v
   and teller_id=p_teller and cashier_id=p_cashier and day=p_day;
  if h.id is null then raise exception 'Hold unavailable' using errcode='23505';end if;
  insert into private.sacco_cash_review_release(hold_id,actor_id) values(p_id,person) on conflict(hold_id) do nothing;
 end if;
 active:=private.sacco_active_cash_review_hold(p_org);
 if active.id is null then return jsonb_build_object('status','open');end if;
 same_drawer:=active.connection_version=v and active.teller_id=p_teller and active.cashier_id=p_cashier and active.day=p_day;
 return case when same_drawer then jsonb_build_object('status','held','id',active.id,'expires_at',active.expires_at)
  else jsonb_build_object('status','busy') end;
end $$;
create function public.sacco_cash_review_control(
 p_org uuid,p_user text,p_version uuid,p_teller text,p_cashier text,p_day date,p_action text,p_id uuid default null
) returns jsonb language sql security invoker set search_path='' as $$
 select private.sacco_cash_review_control(p_org,p_user,p_version,p_teller,p_cashier,p_day,p_action,p_id)
$$;
revoke all on function private.sacco_cash_review_control(uuid,text,uuid,text,text,date,text,uuid),
 public.sacco_cash_review_control(uuid,text,uuid,text,text,date,text,uuid) from public,anon,authenticated,yapesa_sacco;
grant execute on function private.sacco_cash_review_control(uuid,text,uuid,text,text,date,text,uuid),
 public.sacco_cash_review_control(uuid,text,uuid,text,text,date,text,uuid) to authenticated;
