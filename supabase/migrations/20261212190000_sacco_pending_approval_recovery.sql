-- Only the private gateway can compare native pending rows against an immutable
-- original request. Recovery neither replaces the receipt nor permits redispatch.
create function private.sacco_pending_approval_recovery(
 p_org uuid,p_user text,p_version uuid,p_requests uuid[]
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v uuid;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or v is null or v is distinct from p_version
 or not private.sacco_staff(p_org) or not private.has_role(p_org,array['manager'])
 or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false,private.sacco_session_ref()) then
  raise exception 'Current linked manager required' using errcode='42501';
 end if;
 if p_requests is null or cardinality(p_requests) not between 1 and 100 or array_position(p_requests,null) is not null then
  raise exception 'Invalid recovery references' using errcode='22023';
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
  'request_id',f.request_id,'actor_id',f.actor_id,'actor_name',p.display_name,
  'operation',f.operation,'maker',f.fineract_user_id,'request_hash',f.payload_hash,
  'account',s.evidence->>'record','office',s.evidence->>'office'
 ))
 from private.fineract_command f
 join private.sacco_admission a on a.kind='command' and a.request_id=f.request_id
  and a.organisation_id=f.organisation_id and a.connection_version=v
  and a.actor_id=f.actor_id and a.engine_user=f.fineract_user_id
  and a.operation=f.operation and a.request_hash=f.payload_hash
 join private.sacco_admission_scope s on s.kind=a.kind and s.request_id=a.request_id
 join public.person p on p.id=f.actor_id
 left join lateral(select r.status from private.fineract_command_result r
  where r.request_id=f.request_id order by r.id desc limit 1) latest on true
 where f.organisation_id=p_org and f.request_id=any(p_requests)
 and f.operation in ('savings.deposit','savings.withdraw','loan.disburse','loan.repay')
 and s.evidence ?& array['record','office']
 and (latest.status='uncertain' or (latest.status is null and f.recorded_at<now()-interval '1 minute'))
 and not exists(select 1 from private.sacco_reconciliation_resolution r
  where r.organisation_id=p_org and r.kind='command' and r.request_id=f.request_id)
 ),'[]'::jsonb);
end $$;
create function public.sacco_pending_approval_recovery(
 p_org uuid,p_user text,p_version uuid,p_requests uuid[]
) returns jsonb language sql stable security invoker set search_path='' as $$
 select private.sacco_pending_approval_recovery(p_org,p_user,p_version,p_requests)
$$;
revoke all on function private.sacco_pending_approval_recovery(uuid,text,uuid,uuid[]),
 public.sacco_pending_approval_recovery(uuid,text,uuid,uuid[]) from public,anon,authenticated;
grant execute on function private.sacco_pending_approval_recovery(uuid,text,uuid,uuid[]),
 public.sacco_pending_approval_recovery(uuid,text,uuid,uuid[]) to authenticated;
