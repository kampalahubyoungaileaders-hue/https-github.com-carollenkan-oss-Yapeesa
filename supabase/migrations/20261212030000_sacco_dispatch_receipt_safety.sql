-- Check permanent idempotency receipts without reserving a new dispatch. Native
-- configuration, scope, and approval preflight may fail before admission.
create function private.sacco_command_status(p_org uuid,p_request uuid,p_operation text,p_hash text,p_user text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c private.fineract_command;r private.fineract_command_result;v uuid;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_staff(p_org) or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false,private.sacco_session_ref()) then raise exception 'Linked verified staff required' using errcode='42501';end if;
 if p_request is null or p_operation is null or length(p_operation) not between 1 and 100 or p_hash is null or p_hash !~ '^[a-f0-9]{64}$' then raise exception 'Invalid command lookup' using errcode='22023';end if;
 select * into c from private.fineract_command where request_id=p_request;
 if not found then return jsonb_build_object('status','missing','result','{}'::jsonb);end if;
 if c.organisation_id<>p_org or c.actor_id<>private.current_person() or c.operation<>p_operation or c.payload_hash<>p_hash or c.fineract_user_id<>p_user then raise exception 'Request reference conflict' using errcode='23505';end if;
 select * into r from private.fineract_command_result where request_id=p_request order by id desc limit 1;
 return jsonb_build_object('status',coalesce(r.status,'pending'),'result',coalesce(r.result,'{}'::jsonb));
end $$;
create function public.sacco_command_status(p_org uuid,p_request uuid,p_operation text,p_hash text,p_user text)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_command_status(p_org,p_request,p_operation,p_hash,p_user)$$;
revoke all on function private.sacco_command_status(uuid,uuid,text,text,text),public.sacco_command_status(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function private.sacco_command_status(uuid,uuid,text,text,text),public.sacco_command_status(uuid,uuid,text,text,text) to authenticated;

-- A dispatch has one immutable outcome. A duplicate exact acknowledgement may
-- replay, but a contradictory result (including uncertain -> succeeded) must
-- use the existing separate reconciliation workflow, not overwrite the receipt.
create or replace function private.sacco_finish(p_org uuid,p_request uuid,p_status text,p_result jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.fineract_command_result;begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) or not exists(select 1 from private.fineract_command where request_id=p_request and organisation_id=p_org and actor_id=private.current_person()) then raise exception 'Not permitted' using errcode='42501';end if;
 if p_status is null or p_status not in ('succeeded','rejected','uncertain') or jsonb_typeof(p_result) is distinct from 'object' or octet_length(p_result::text)>2000 or exists(select 1 from jsonb_object_keys(p_result) k where k not in ('command_id','resource_id','sub_resource_id','status','error','body_hash')) then raise exception 'Invalid result metadata' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request::text,41));
 select * into r from private.fineract_command_result where request_id=p_request order by id desc limit 1;
 if found then
  if r.status is distinct from p_status or r.result is distinct from p_result then raise exception 'Existing outcome is immutable; reconcile separately' using errcode='23505';end if;
  return jsonb_build_object('id',p_request,'status',r.status,'result',r.result);
 end if;
 insert into private.fineract_command_result(request_id,status,result) values(p_request,p_status,p_result);
 return jsonb_build_object('id',p_request,'status',p_status,'result',p_result);
end $$;
