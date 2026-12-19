-- Branch-scoped native command receipts. The lender ledger remains in Fineract.
create table private.lender_loan_command (
 id uuid primary key,
 institution uuid not null references public.organisation(id),
 connection uuid not null,
 office text not null,
 operation text not null check(operation in ('apply','approve','disburse','repay')),
 activation uuid not null references private.lender_borrower_enrollment(request_id),
 application uuid references private.lender_loan_command(id),
 maker uuid not null references public.person(id),
 native_maker text not null,
 intent text not null check(intent ~ '^[0-9a-f]{64}$'),
 fingerprint text not null check(fingerprint ~ '^[0-9a-f]{64}$'),
 status text not null check(status in ('sending','pending','reviewing','posted','failed','declined','uncertain')),
 command text check(command ~ '^[1-9][0-9]{0,18}$'),
 resource text check(resource ~ '^[1-9][0-9]{0,18}$'),
 reviewer uuid references public.person(id),
 native_reviewer text,
 decision text check(decision in ('approve','reject')),
 recorded_at timestamptz not null default now(),
 unique(institution,connection,command),
 check((operation='apply')=(application is null))
);
create index on private.lender_loan_command(institution,connection,office,recorded_at desc,id);
create index on private.lender_loan_command(activation);
create unique index lender_loan_one_unsettled_command
 on private.lender_loan_command(application) where status in ('sending','pending','reviewing','uncertain');
alter table private.lender_loan_command enable row level security;
revoke all on private.lender_loan_command from public, anon, authenticated;

create function private.lender_loan_workflow(
 p_org uuid,p_action text,p_id uuid,p_link uuid,p_kind text,p_hash text,p_native text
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
  insert into private.lender_loan_command(id,institution,connection,office,operation,activation,application,maker,native_maker,intent,fingerprint,status)
  values(p_id,p_org,version,office_id,p_kind,activation_id,case when p_kind<>'apply' then p_link end,actor,engine_user,p_native,p_hash,'sending')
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
    'resource_id',entry.resource,'fingerprint',entry.fingerprint,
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
    or (p_action='declined' and entry.decision<>'reject') then
    raise exception 'Loan reviewer changed' using errcode='42501';
   end if;
   update private.lender_loan_command
   set status=case p_action when 'check_failed' then 'pending' when 'check_uncertain' then 'uncertain' else p_action end,
     resource=case when p_action='posted' then p_native end
   where id=p_id returning * into entry;
  end if;
 else raise exception 'Unknown loan workflow action' using errcode='22023';
 end if;
 return jsonb_build_object('id',entry.id,'status',entry.status,'resource_id',entry.resource);
end $$;

create function public.lender_loan_workflow(p_org uuid,p_action text,p_id uuid,p_link uuid,p_kind text,p_hash text,p_native text)
returns jsonb language sql security invoker set search_path='' as $$
 select private.lender_loan_workflow(p_org,p_action,p_id,p_link,p_kind,p_hash,p_native)
$$;
revoke all on function private.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text),
 public.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function private.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text),
 public.lender_loan_workflow(uuid,text,uuid,uuid,text,text,text) to authenticated;
