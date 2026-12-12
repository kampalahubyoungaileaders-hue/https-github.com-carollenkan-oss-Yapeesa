-- Persist the original maker's dated native assignment before dispatch.
-- An observation is not proof of cash handover or closing eligibility.
create or replace function private.sacco_store_admission_scope(p_kind text,p_request uuid,p_org uuid,p_user text,p_scope jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare a private.sacco_admission;k text;v jsonb;d text;drawer jsonb;expected_day text;begin
 select * into strict a from private.sacco_admission where kind=p_kind and request_id=p_request;
 if not private.gateway_allowed() or a.organisation_id<>p_org or a.actor_id<>private.current_person() or a.engine_user<>p_user then raise exception 'Admission scope denied' using errcode='42501';end if;
 if jsonb_typeof(p_scope) is distinct from 'object' or octet_length(p_scope::text)>2000 or exists(select 1 from jsonb_object_keys(p_scope) key where key not in ('office','staff','record','sub_record','dates','drawer')) or not (p_scope ? 'dates') or jsonb_typeof(p_scope->'dates') is distinct from 'object' then raise exception 'Invalid admission scope' using errcode='22023';end if;
 foreach k in array array['office','staff','record','sub_record'] loop
  if p_scope ? k and (jsonb_typeof(p_scope->k) is distinct from 'string' or p_scope->>k !~ '^[1-9][0-9]{0,18}$') then raise exception 'Invalid admission reference' using errcode='22023';end if;
 end loop;
 for k,v in select key,value from jsonb_each(p_scope->'dates') loop
  d:=v#>>'{}';
  if k not in ('activatedDate','activatedOnDate','activationDate','actualDisbursementDate','applicationDate','approvedDate','approvedOnDate','closedOnDate','closingDate','closureDate','dividendPeriodEndDate','dividendPeriodStartDate','endDate','expectedDisbursementDate','repaymentsStartingFromDate','requestedDate','startDate','submittedDate','submittedOnDate','transactionDate','txnDate') or jsonb_typeof(v) is distinct from 'string' or d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(d::date,'YYYY-MM-DD')<>d then raise exception 'Invalid admission date' using errcode='22023';end if;
 end loop;
 if p_scope ? 'drawer' then
  drawer:=p_scope->'drawer';
  if a.kind<>'command' or a.operation not in ('savings.deposit','savings.withdraw','loan.disburse','loan.repay') or jsonb_typeof(drawer) is distinct from 'object' or drawer->>'status' is null or drawer->>'status' not in ('observed','unknown','unassigned','ambiguous') then raise exception 'Invalid drawer observation' using errcode='22023';end if;
  if drawer->>'status'='observed' then
   if not (drawer ?& array['status','teller','cashier','staff','office','day','start','end']) or exists(select 1 from jsonb_object_keys(drawer) key where key not in ('status','teller','cashier','staff','office','day','start','end')) then raise exception 'Incomplete drawer observation' using errcode='22023';end if;
   foreach k in array array['teller','cashier','staff','office'] loop
    if jsonb_typeof(drawer->k) is distinct from 'string' or drawer->>k !~ '^[1-9][0-9]{0,18}$' then raise exception 'Invalid drawer reference' using errcode='22023';end if;
   end loop;
   foreach k in array array['day','start','end'] loop
    d:=drawer->>k;
    if jsonb_typeof(drawer->k) is distinct from 'string' or d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(d::date,'YYYY-MM-DD')<>d then raise exception 'Invalid drawer date' using errcode='22023';end if;
   end loop;
   expected_day:=p_scope->'dates'->>(case when a.operation='loan.disburse' then 'actualDisbursementDate' else 'transactionDate' end);
   if drawer->>'staff' is distinct from p_scope->>'staff' or drawer->>'office' is distinct from p_scope->>'office' or drawer->>'day' is distinct from expected_day or drawer->>'start'>drawer->>'day' or drawer->>'end'<drawer->>'day' then raise exception 'Drawer observation is outside admission scope' using errcode='22023';end if;
  elsif drawer<>jsonb_build_object('status',drawer->>'status') then raise exception 'Unknown drawer must not contain invented references' using errcode='22023';end if;
 end if;
 insert into private.sacco_admission_scope values(p_kind,p_request,p_scope);
end $$;
