-- Founder-approved 6 December 2026: extend the existing independent review
-- protocol to teller setup, cashier assignment, allocation and settlement.
-- Native 1.12 does not provide CREATE_TELLER_CHECKER. No native approval is
-- disabled for savings/loans, and no financial table is written here.
alter table private.sacco_proposal drop constraint sacco_proposal_operation_check;
alter table private.sacco_proposal add constraint sacco_proposal_operation_check check(operation in ('share.apply','share.approve','share.activate','share.purchase','share.redeem','dividend.declare','dividend.approve','teller.create','cashier.assign','cashier.allocate','cashier.settle'));
create or replace function private.sacco_review(p_org uuid,p_action text,p_id uuid,p_user text,p_payload jsonb default null,p_hash text default null,p_approved boolean default null,p_status text default null,p_result jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare p private.sacco_proposal;d private.sacco_decision;r private.sacco_dispatch_result;v uuid;h text;begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'Verified SACCO staff required' using errcode='42501';end if;
 select version into strict v from private.sacco_connection where organisation_id=p_org;
 if not private.sacco_review_actor(p_org,private.current_person(),p_user,v,false) then raise exception 'Current linked identity required' using errcode='42501';end if;
 if p_action='list' then
 return coalesce((select jsonb_agg(jsonb_build_object('id',p0.id,'name',p0.actor_id,'operation',p0.operation,'date',p0.recorded_at,'values',p0.payload,'review_hash',p0.review_hash,'status',coalesce(r0.status,case when x0.proposal_id is not null then 'reconciliation_required' when d0.approved then 'approved' when d0.approved=false then 'rejected' else 'awaiting_approval' end),'can_check',d0.proposal_id is null and p0.actor_id<>private.current_person() and p0.engine_user<>p_user and private.has_role(p_org,array['manager']),'can_execute',p0.actor_id=private.current_person() and d0.approved and d0.recorded_at>now()-interval '10 minutes' and x0.proposal_id is null) order by p0.recorded_at) from private.sacco_proposal p0 left join private.sacco_decision d0 on d0.proposal_id=p0.id left join private.sacco_dispatch x0 on x0.proposal_id=p0.id left join private.sacco_dispatch_result r0 on r0.proposal_id=p0.id where p0.organisation_id=p_org),'[]'::jsonb);end if;
 if p_id is null then raise exception 'Reference required' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,57));
 select * into p from private.sacco_proposal where id=p_id and organisation_id=p_org;
 if p_action='submit' then
 if jsonb_typeof(p_payload)<>'object' or p_payload->>'operation' not in ('share.apply','share.approve','share.activate','share.purchase','share.redeem','dividend.declare','dividend.approve','teller.create','cashier.assign','cashier.allocate','cashier.settle') then raise exception 'Unsupported independent approval' using errcode='22023';end if;
 h:=encode(extensions.digest(p_payload::text,'sha256'),'hex');
 if p.id is not null then
 if p.actor_id<>private.current_person() or p.engine_user<>p_user or p.connection_version<>v or p.payload<>p_payload then raise exception 'Proposal reference conflict' using errcode='23505';end if;
 select * into r from private.sacco_dispatch_result where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',r.status,'result',r.result||jsonb_build_object('review_hash',h));end if;
 if exists(select 1 from private.sacco_dispatch where proposal_id=p.id) then return jsonb_build_object('id',p.id,'status','uncertain','result',jsonb_build_object('review_hash',h));end if;
 select * into d from private.sacco_decision where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',case when d.approved then 'approved' else 'rejected' end,'result',jsonb_build_object('review_hash',h));end if;
 else
 insert into private.sacco_proposal values(p_id,p_org,private.current_person(),p_user,v,p_payload->>'operation',p_payload,h,now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_proposal',p_id,jsonb_build_object('reference_kind','auth_session','review_hash',h,'operation',p_payload->>'operation','engine_user',p_user));
 end if;
 return jsonb_build_object('id',p_id,'status','awaiting_approval','result',jsonb_build_object('reference_kind','auth_session','review_hash',h));end if;
 if p.id is null or p.review_hash is distinct from p_hash or p.connection_version<>v then raise exception 'Review changed or unavailable' using errcode='23505';end if;
 if not private.sacco_review_actor(p_org,p.actor_id,p.engine_user,v,false) then raise exception 'Maker no longer eligible' using errcode='42501';end if;
 select * into d from private.sacco_decision where proposal_id=p.id;
 if p_action='decide' then
 if p_approved is null or p.actor_id=private.current_person() or p.engine_user=p_user or not private.has_role(p_org,array['manager']) then raise exception 'Independent manager required' using errcode='42501';end if;
 if d.proposal_id is not null then
 if d.actor_id<>private.current_person() or d.engine_user<>p_user or d.approved<>p_approved then raise exception 'Already decided' using errcode='23505';end if;
 else
 insert into private.sacco_decision values(p.id,private.current_person(),p_user,p_approved,private.sacco_session_ref(),now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_decision',p.id,jsonb_build_object('reference_kind','auth_session','approved',p_approved,'review_hash',p.review_hash,'maker',p.actor_id,'engine_user',p_user));end if;
 return jsonb_build_object('id',p.id,'status',case when p_approved then 'approved' else 'rejected' end,'result','{}'::jsonb);end if;
 if p.actor_id<>private.current_person() or p.engine_user<>p_user then raise exception 'Original maker required' using errcode='42501';end if;
 if p_action='claim' then
 select * into r from private.sacco_dispatch_result where proposal_id=p.id;
 if found then return jsonb_build_object('id',p.id,'status',r.status,'result',r.result);end if;
 if d.approved is distinct from true or d.recorded_at<=now()-interval '10 minutes' or not private.sacco_review_actor(p_org,d.actor_id,d.engine_user,v,true,d.session_id) then raise exception 'Fresh independent approval required' using errcode='42501';end if;
 if exists(select 1 from private.sacco_dispatch where proposal_id=p.id) then raise exception 'Execution requires reconciliation' using errcode='23505';end if;
 insert into private.sacco_dispatch values(p.id,now());
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),private.sacco_session_ref(),'sacco_dispatch',p.id,jsonb_build_object('reference_kind','auth_session','review_hash',p.review_hash,'approver',d.actor_id));
 return jsonb_build_object('id',p.id,'status','claimed','payload',p.payload);end if;
 if p_action='finish' then
 if p_status not in ('succeeded','rejected','uncertain') or jsonb_typeof(p_result)<>'object' or octet_length(p_result::text)>2000 or exists(select 1 from jsonb_object_keys(p_result) k where k not in ('command_id','resource_id','sub_resource_id','status','error','body_hash')) then raise exception 'Invalid result' using errcode='22023';end if;
 insert into private.sacco_dispatch_result values(p.id,p_status,p_result,now());
 return jsonb_build_object('id',p.id,'status',p_status,'result',p_result);end if;
 raise exception 'Unsupported review action' using errcode='22023';end $$;
