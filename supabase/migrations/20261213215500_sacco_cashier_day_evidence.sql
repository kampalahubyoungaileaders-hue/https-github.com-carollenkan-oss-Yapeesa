-- Collect scoped original-maker evidence in one gateway read.
create function private.sacco_cashier_day_evidence(
 p_org uuid,p_user text,p_teller text,p_cashier text,p_staff text,p_day date,p_items jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v uuid;begin
 select version into v from private.sacco_connection where organisation_id=p_org;
 if not private.gateway_allowed() or v is null or not private.sacco_staff(p_org)
 or not private.sacco_review_actor(p_org,private.current_person(),p_user,v,true,private.sacco_session_ref()) then
  raise exception 'Linked verified manager required' using errcode='42501';
 end if;
 if jsonb_typeof(p_items) is distinct from 'array' then
  raise exception 'Invalid drawer review evidence' using errcode='22023';
 end if;
 if jsonb_array_length(p_items)>200 or octet_length(p_items::text)>48000 then
  raise exception 'Invalid drawer review evidence' using errcode='22023';
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('audit',e->>'audit') || private.sacco_custody_admission(
  p_org,p_user,e->>'audit',e->>'maker',e->>'operation',e->>'account',p_day,p_teller,p_cashier,p_staff
 ) order by i)
 from jsonb_array_elements(p_items) with ordinality as items(e,i)),'[]'::jsonb);
end $$;
create function public.sacco_cashier_day_evidence(
 p_org uuid,p_user text,p_teller text,p_cashier text,p_staff text,p_day date,p_items jsonb
) returns jsonb language sql security invoker set search_path='' as $$
 select private.sacco_cashier_day_evidence(p_org,p_user,p_teller,p_cashier,p_staff,p_day,p_items)
$$;
revoke all on function private.sacco_cashier_day_evidence(uuid,text,text,text,text,date,jsonb),
 public.sacco_cashier_day_evidence(uuid,text,text,text,text,date,jsonb) from public,anon,authenticated;
grant execute on function private.sacco_cashier_day_evidence(uuid,text,text,text,text,date,jsonb),
 public.sacco_cashier_day_evidence(uuid,text,text,text,text,date,jsonb) to authenticated;
