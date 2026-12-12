-- Match a native processed command (already checked by the dedicated report)
-- to the immutable gateway admission. Return a bounded status, not customer
-- records or employee data. An observed drawer is not physical cash evidence.
create index on private.fineract_command_result((result->>'command_id')) where status='succeeded' and result ? 'command_id';
create function private.sacco_custody_admission(p_org uuid,p_user text,p_audit text,p_maker text,p_operation text,p_account text,p_day date,p_teller text,p_cashier text,p_staff text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;c private.fineract_command;a private.sacco_admission;s jsonb;d jsonb;candidates uuid[];begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_staff(p_org) or not private.has_role(p_org,array['manager','teller']) or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false,private.sacco_session_ref()) then raise exception 'Linked verified cashier staff required' using errcode='42501';end if;
 if p_day is null or p_operation is null or p_operation not in ('savings.deposit','savings.withdraw','loan.disburse','loan.repay') or exists(select 1 from unnest(array[p_audit,p_maker,p_account,p_teller,p_cashier,p_staff]) x where x is null or x !~ '^[1-9][0-9]{0,18}$') then raise exception 'Invalid custody match' using errcode='22023';end if;
 -- Find distinct claims in a single snapshot, including mismatched actors.
 select array(select distinct f.request_id from private.fineract_command f
  join private.fineract_command_result r on r.request_id=f.request_id
  where f.organisation_id=p_org and f.operation in ('savings.deposit','savings.withdraw','loan.disburse','loan.repay')
  and r.status='succeeded' and r.result ? 'command_id' and r.result->>'command_id'=p_audit
  limit 2) into candidates;
 if cardinality(candidates)=0 then return jsonb_build_object('status','unavailable');end if;
 if cardinality(candidates)>1 then return jsonb_build_object('status','ambiguous');end if;
 select * into strict c from private.fineract_command where request_id=candidates[1];
 if c.fineract_user_id<>p_maker or c.operation<>p_operation then return jsonb_build_object('status','conflict');end if;
 if not exists(select 1 from (select status,result from private.fineract_command_result where request_id=c.request_id order by id desc limit 1) latest where latest.status='succeeded' and latest.result->>'command_id'=p_audit) then return jsonb_build_object('status','conflict');end if;
 select * into a from private.sacco_admission where kind='command' and request_id=c.request_id and organisation_id=p_org;
 if a.request_id is null then return jsonb_build_object('status','unavailable');end if;
 if a.connection_version<>v or a.engine_user<>p_maker or a.operation<>p_operation or a.request_hash<>c.payload_hash then return jsonb_build_object('status','conflict');end if;
 select evidence into s from private.sacco_admission_scope where kind='command' and request_id=c.request_id;
 if s is null then return jsonb_build_object('status','unavailable');end if;
 if s->>'record' is distinct from p_account or s->'dates'->>(case when p_operation='loan.disburse' then 'actualDisbursementDate' else 'transactionDate' end) is distinct from to_char(p_day,'YYYY-MM-DD') then return jsonb_build_object('status','conflict');end if;
 d:=s->'drawer';
 if d->>'status' is distinct from 'observed' then return jsonb_build_object('status',case when d->>'status'='ambiguous' then 'ambiguous' else 'unavailable' end);end if;
 if d->>'day' is distinct from to_char(p_day,'YYYY-MM-DD') or d->>'staff' is distinct from s->>'staff' or d->>'office' is distinct from s->>'office' then return jsonb_build_object('status','conflict');end if;
 if d->>'teller'=p_teller and d->>'cashier'=p_cashier and d->>'staff'=p_staff then return jsonb_build_object('status','matched');end if;
 return jsonb_build_object('status','other_drawer');
end $$;
create function public.sacco_custody_admission(p_org uuid,p_user text,p_audit text,p_maker text,p_operation text,p_account text,p_day date,p_teller text,p_cashier text,p_staff text)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_custody_admission(p_org,p_user,p_audit,p_maker,p_operation,p_account,p_day,p_teller,p_cashier,p_staff)$$;
revoke all on function private.sacco_custody_admission(uuid,text,text,text,text,text,date,text,text,text),public.sacco_custody_admission(uuid,text,text,text,text,text,date,text,text,text) from public,anon,authenticated;
grant execute on function private.sacco_custody_admission(uuid,text,text,text,text,text,date,text,text,text),public.sacco_custody_admission(uuid,text,text,text,text,text,date,text,text,text) to authenticated;
