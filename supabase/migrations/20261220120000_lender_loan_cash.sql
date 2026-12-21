-- Keep one unsettled operation per original drawer, independent of loan account.
alter table private.lender_loan_command
 add column drawer jsonb,
 add column cash_transaction text check(cash_transaction ~ '^[1-9][0-9]{0,18}$'),
 add column custody_hash text check(custody_hash ~ '^[0-9a-f]{64}$');
create unique index lender_one_unsettled_cash_drawer
 on private.lender_loan_command(institution,connection,(drawer->>'cashier'),(drawer->>'day'))
 where drawer is not null and status in ('sending','pending','reviewing','uncertain');

create or replace function private.lender_context(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare linked record; assignment jsonb;
begin
 if not private.gateway_allowed() or not private.lender_staff(p_org) then
  raise exception 'Verified lender staff required' using errcode='42501';
 end if;
 assignment:=private.sacco_managed_assignment(p_org);
 if assignment is null then raise exception 'Managed lender identity required' using errcode='42501';end if;
 select c.instance_key,c.tenant_id,c.version,c.endpoint_hash,o.currency,o.time_zone,
        l.fineract_user_id,l.username
 into strict linked
 from private.sacco_connection c join public.organisation o on o.id=c.organisation_id
 join private.fineract_link l on l.organisation_id=c.organisation_id
  and l.connection_version=c.version and l.person_id=private.current_person()
 where c.organisation_id=p_org;
 return to_jsonb(linked) || jsonb_build_object('assignment',assignment,'auth_subject',(nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'sub','auth_session',private.sacco_session_ref());
end $$;

drop function public.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text);
drop function private.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text);
create function private.lender_loan_workflow(
 p_org uuid,p_action text,p_id uuid,p_link uuid,p_kind text,p_hash text,p_native text,p_cash jsonb default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 identity jsonb; actor uuid:=private.current_person();
 office_id text; engine_user text; version uuid;
 manager boolean; officer boolean;
 entry private.lender_loan_command; root private.lender_loan_command;
 borrower private.lender_borrower_enrollment; activation_id uuid;
begin
 if not private.gateway_allowed() or not private.lender_staff(p_org) then
  raise exception 'Verified lender staff required' using errcode='42501';
 end if;
 identity:=private.sacco_managed_assignment(p_org);
 if identity is null then raise exception 'Managed lender identity required' using errcode='42501'; end if;
 office_id:=identity->>'office'; engine_user:=identity->>'user_id'; version:=(identity->>'version')::uuid;
 manager:=(identity->'roles') ? 'manager'; officer:=(identity->'roles') ? 'loan_officer';

 if p_action='list' then
  return jsonb_build_object(
   'borrowers', coalesce((select jsonb_agg(to_jsonb(b)) from (
    select request_id as id, borrower_id
    from private.lender_borrower_enrollment
    where organisation_id=p_org and connection_version=version and office=office_id
     and activation_of is not null and status='approved'
    order by recorded_at desc limit 100
   ) b),'[]'::jsonb),
   'commands', coalesce((select jsonb_agg(to_jsonb(c)) from (
    select l.id,l.operation,l.application,l.activation,l.status,l.command,l.resource as resource_id,l.fingerprint,
      l.drawer->>'cashier' as cashier,l.cash_transaction,
      manager and l.maker<>actor and l.native_maker<>engine_user and l.status='pending' as can_review,
      (select x.operation from private.lender_loan_command x
        where x.application=l.id and x.status='posted' and x.operation in ('approve','disburse')
        order by (x.operation='disburse') desc limit 1) as last_stage,
      exists(select 1 from private.lender_loan_command x where x.application=l.id
        and x.status in ('sending','pending','reviewing','uncertain')) as blocked
    from private.lender_loan_command l
    where l.institution=p_org and l.connection=version and l.office=office_id
    order by (l.status in ('sending','pending','reviewing','uncertain')) desc,l.recorded_at desc,l.id desc
    limit 150
   ) c),'[]'::jsonb)
  );
 end if;

 if p_id is null then raise exception 'Loan request required' using errcode='22023';end if;
 if p_action='borrower' then
  select * into borrower from private.lender_borrower_enrollment
  where request_id=p_id and organisation_id=p_org and connection_version=version and office=office_id
    and activation_of is not null and status='approved';
  if not found then raise exception 'Active branch borrower required' using errcode='42501';end if;
  return jsonb_build_object('id',borrower.request_id,'client',borrower.borrower_id,'enrollment',borrower.activation_of);
 end if;
 if p_action='claim' then
  if not (manager or (officer and p_kind='apply')) then
   raise exception 'Lender loan maker required' using errcode='42501';
  end if;
  if p_kind is null or p_kind not in ('apply','approve','disburse','repay')
     or p_hash is null or p_hash !~ '^[0-9a-f]{64}$'
     or p_native is null or p_native !~ '^[0-9a-f]{64}$' or p_link is null then
   raise exception 'Invalid loan admission' using errcode='22023';
  end if;
  if p_kind='apply' then
   activation_id:=p_link;
  else
   select * into root from private.lender_loan_command
   where id=p_link and institution=p_org and connection=version and office=office_id
    and operation='apply' and status='posted' for update;
   if not found then raise exception 'Branch loan application required' using errcode='42501';end if;
   activation_id:=root.activation;
   if exists(select 1 from private.lender_loan_command
     where application=p_link and id<>p_id and status in ('sending','pending','reviewing','uncertain'))
    or (p_kind in ('approve','disburse') and exists(select 1 from private.lender_loan_command
       where application=p_link and id<>p_id and operation=p_kind and status='posted'))
    or (p_kind in ('disburse','repay') and not exists(select 1 from private.lender_loan_command
       where application=p_link and operation=case when p_kind='disburse' then 'approve' else 'disburse' end and status='posted'))
     then raise exception 'Loan stage unavailable' using errcode='23505';
   end if;
  end if;
  if not exists(select 1 from private.lender_borrower_enrollment
      where request_id=activation_id and organisation_id=p_org and connection_version=version and office=office_id
      and activation_of is not null and status='approved') then
   raise exception 'Active branch borrower required' using errcode='42501';
  end if;
  if p_cash is not null and (
    p_kind<>'repay' or jsonb_typeof(p_cash) is distinct from 'object'
    or not (p_cash ?& array['status','teller','cashier','office','staff','day','start','end'])
    or p_cash->>'status' is distinct from 'observed'
    or p_cash->>'office' is distinct from office_id
    or p_cash->>'staff' is distinct from identity->>'staff'
    or p_cash->>'cashier' is null or p_cash->>'cashier' !~ '^[1-9][0-9]{0,18}$'
    or p_cash->>'teller' is null or p_cash->>'teller' !~ '^[1-9][0-9]{0,18}$'
    or p_cash->>'day' is null or p_cash->>'day' !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$'
    or octet_length(p_cash::text)>900
  ) then raise exception 'Invalid loan drawer evidence' using errcode='22023'; end if;
  insert into private.lender_loan_command(id,institution,connection,office,operation,activation,application,maker,native_maker,intent,fingerprint,status,drawer)
  values(p_id,p_org,version,office_id,p_kind,activation_id,case when p_kind<>'apply' then p_link end,actor,engine_user,p_native,p_hash,'sending',p_cash)
  on conflict(id) do nothing returning * into entry;
  if found then return jsonb_build_object('status','claimed');end if;
 end if;

 select * into entry from private.lender_loan_command where id=p_id for update;
 if not found and p_action='existing' then return jsonb_build_object('status','missing');end if;
 if not found or entry.institution<>p_org or entry.connection<>version or entry.office<>office_id then
  raise exception 'Branch loan request unavailable' using errcode='42501';
 end if;
 if p_action='read' then
  return jsonb_build_object('id',entry.id,'operation',entry.operation,'status',entry.status,
    'application',entry.application,'activation',entry.activation,'command',entry.command,
    'resource_id',entry.resource,'fingerprint',entry.fingerprint,'drawer',entry.drawer,'native_maker',entry.native_maker,
    'can_review',manager and entry.maker<>actor and entry.native_maker<>engine_user and entry.status='pending');
 end if;
 if p_action in ('existing','claim','submitted','failed','uncertain') then
  if entry.maker<>actor or entry.native_maker<>engine_user then
   raise exception 'Original loan maker required' using errcode='42501';
  end if;
  if entry.operation is distinct from p_kind
    or coalesce(entry.application,entry.activation) is distinct from p_link
    or (p_action='existing' and entry.intent is distinct from p_hash)
    or (p_action='claim' and entry.intent is distinct from p_native)
    or (p_action not in ('existing','claim') and entry.fingerprint is distinct from p_hash) then
   raise exception 'Loan request changed' using errcode='23505';
  end if;
  if p_action in ('submitted','failed','uncertain') and entry.status='sending' then
   if p_action='submitted' and (p_native is null or p_native !~ '^[1-9][0-9]{0,18}$') then
    raise exception 'Invalid native command' using errcode='22023';
   end if;
   update private.lender_loan_command set status=case when p_action='submitted' then 'pending' else p_action end,
    command=case when p_action='submitted' then p_native end
   where id=p_id returning * into entry;
  end if;
 elsif p_action in ('approve','reject','posted','declined','check_failed','check_uncertain') then
  if not manager or entry.maker=actor or entry.native_maker=engine_user then
   raise exception 'Independent branch manager required' using errcode='42501';
  end if;
  if entry.fingerprint is distinct from p_hash then raise exception 'Loan review changed' using errcode='23505';end if;
  if p_action in ('approve','reject') and entry.status='pending' then
   update private.lender_loan_command set status='reviewing',reviewer=actor,native_reviewer=engine_user,decision=p_action where id=p_id;
   return jsonb_build_object('status','claimed');
  elsif p_action not in ('approve','reject') and entry.status='reviewing' then
   if entry.reviewer<>actor or entry.native_reviewer<>engine_user
    or (p_action='posted' and (entry.decision<>'approve' or p_native is null or p_native !~ '^[1-9][0-9]{0,18}$'))
    or (p_action='posted' and entry.drawer is not null and (
      p_cash->>'transaction' is null or p_cash->>'transaction' !~ '^[1-9][0-9]{0,18}$'
      or p_cash->>'hash' is null or p_cash->>'hash' !~ '^[0-9a-f]{64}$'
    ))
    or (p_action='declined' and entry.decision<>'reject') then
    raise exception 'Loan reviewer changed' using errcode='42501';
   end if;
   update private.lender_loan_command
   set status=case p_action when 'check_failed' then 'pending' when 'check_uncertain' then 'uncertain' else p_action end,
     resource=case when p_action='posted' then p_native end,
     cash_transaction=case when p_action='posted' and entry.drawer is not null then p_cash->>'transaction' end,
     custody_hash=case when p_action='posted' and entry.drawer is not null then p_cash->>'hash' end
   where id=p_id returning * into entry;
  end if;
 else raise exception 'Unknown loan workflow action' using errcode='22023';
 end if;
 return jsonb_build_object('id',entry.id,'status',entry.status,'resource_id',entry.resource)
  || case when entry.drawer is null then '{}'::jsonb
     else jsonb_build_object('cashier',entry.drawer->>'cashier','cash_transaction',entry.cash_transaction) end;
end $$;

create function public.lender_loan_workflow(p_org uuid,p_action text,p_id uuid,p_link uuid,p_kind text,p_hash text,p_native text,p_cash jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$
 select private.lender_loan_workflow(p_org,p_action,p_id,p_link,p_kind,p_hash,p_native,p_cash)
$$;
revoke all on function private.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text,jsonb),
 public.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function private.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text,jsonb),
 public.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text,jsonb) to authenticated;
