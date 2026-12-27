-- Approved Social Fund refunds use the restricted fund and a current configured approver.
create or replace view private.closed_cash_payment as
 select 'share'::text as kind,t.id,t.organisation_id,t.meeting_id,t.journal_id,
  t.member_id,t.currency,t.amount,t.shares,null::uuid as charge_id,
  refund.id as refund_id
 from public.group_txn t
 left join public.group_txn refund on refund.reverses=t.id and refund.organisation_id=t.organisation_id
 where t.reverses is null
 union all
 select 'fine',t.id,t.organisation_id,t.meeting_id,t.journal_id,
  t.member_id,j.currency,t.cash,null,t.charge_id,refund.id
 from public.fine_event t
 join public.journal j on j.id=t.journal_id and j.organisation_id=t.organisation_id
 left join public.fine_event refund on refund.reverses=t.id and refund.organisation_id=t.organisation_id
 where t.kind='payment'
 union all
 select 'social',t.id,t.organisation_id,t.meeting_id,t.journal_id,
  t.member_id,j.currency,t.cash,null,null,refund.id
 from public.social_txn t
 join public.journal j on j.id=t.journal_id and j.organisation_id=t.organisation_id
 left join public.social_txn refund on refund.reverses=t.id and refund.organisation_id=t.organisation_id
 where t.kind='contribution';

-- A refund of a prior meeting's contribution must not reduce the current meeting's contribution total.
create or replace function private.social_contributed(p_org uuid,p_meeting uuid,p_member uuid)
returns numeric language sql stable security invoker set search_path='' as $$
 select coalesce(sum(t.cash),0)
 from public.social_txn t left join public.social_txn original on original.id=t.reverses
 where t.organisation_id=p_org and t.meeting_id=p_meeting and t.member_id=p_member
  and (t.kind='contribution' or (original.kind='contribution' and original.meeting_id=t.meeting_id))
$$;

create or replace function private.record_closed_share_refund(
 p_org uuid,p_review uuid,p_meeting uuid,p_request uuid,p_device uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 context jsonb; payload jsonb; prior public.sync_receipt; original private.closed_cash_payment;
 actor uuid; txn uuid:=gen_random_uuid(); new_journal uuid:=gen_random_uuid();
 available numeric; result jsonb;
 social_rule public.social_rule; social_approver uuid; social_device uuid;
 social_request uuid;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 if not private.can_record(p_org) then raise exception 'Group recorder required' using errcode='42501';end if;
 actor:=private.current_person();
 if p_request is null or p_request::text !~ '^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
  or p_review is null or p_meeting is null or p_device is null
  or p_reason is null or length(btrim(p_reason)) not between 1 and 240
 then raise exception 'Invalid cash refund request' using errcode='22023';end if;
 payload:=jsonb_build_object('action','refund_closed_shares','actor',actor,'review_id',p_review,
  'meeting_id',p_meeting,'device_id',p_device,'reason',p_reason);
 select * into prior from public.sync_receipt where client_id=p_request;
 if found then
  if prior.organisation_id<>p_org or prior.request<>payload
   then raise exception 'Idempotency conflict' using errcode='23505';end if;
  return prior.result;
 end if;
 if not exists(select 1 from public.organisation where id=p_org and type='group' and status='active')
  or not exists(select 1 from public.group_settings where organisation_id=p_org and writer_device_id=p_device)
 then raise exception 'Active group and registered writer required' using errcode='42501';end if;
 context:=private.closed_share_refund_context(p_org,p_review);
 if context is null or context->>'refund_id' is not null or (context->>'meeting_id')::uuid is distinct from p_meeting
 then raise exception 'Approved refund and current meeting required' using errcode='22023';end if;
 select * into strict original from private.closed_cash_payment
  where journal_id=(select source_id from public.group_review where id=p_review and organisation_id=p_org)
   and organisation_id=p_org;
 if original.refund_id is not null then raise exception 'Payment already refunded' using errcode='23505';end if;

 available:=(private.meeting_snapshot(p_org,p_meeting)->>'expected_cash')::numeric;
 if original.kind='social' then
  if not exists(select 1 from public.membership member
   where member.organisation_id=p_org and member.person_id=original.member_id
    and member.role='member' and member.starts_at<=now() and (member.ends_at is null or member.ends_at>now()))
   then raise exception 'Active Social Fund member required' using errcode='22023';end if;
  if available is null or available<original.amount or private.social_balance(p_org)<original.amount
   then raise exception 'Insufficient Social Fund cash' using errcode='22023';end if;
  select rule.* into social_rule
  from public.social_meeting_policy policy
  join public.social_rule rule on rule.id=policy.rule_id and rule.organisation_id=policy.organisation_id
  where policy.organisation_id=p_org and policy.meeting_id=p_meeting;
  if not found then raise exception 'Current Social Fund rule required' using errcode='22023';end if;
  select approval.officer_id,approval.device_id into social_approver,social_device
  from public.review_resolution resolution
  join public.review_approval approval on approval.proposal_id=resolution.proposal_id
   and approval.review_id=resolution.review_id and approval.organisation_id=resolution.organisation_id
  where resolution.review_id=p_review and resolution.organisation_id=p_org
   and private.officer_eligible(p_org,approval.officer_id)
   and (not social_rule.separate_approver or approval.officer_id<>actor)
   and exists(select 1 from public.membership member
     where member.organisation_id=p_org and member.person_id=approval.officer_id
     and member.role=any(social_rule.approver_roles)
     and member.starts_at<=now() and (member.ends_at is null or member.ends_at>now()))
  order by approval.recorded_at,approval.id limit 1;
  if not found then raise exception 'Current Social Fund approver required' using errcode='42501';end if;
 else
  available:=available-greatest(0,private.social_balance(p_org));
  if available is null or available<original.amount
   then raise exception 'Insufficient unrestricted meeting cash' using errcode='22023';end if;
 end if;
 if (select count(*) from public.journal_line l join public.ledger_account a
    on a.id=l.account_id and a.organisation_id=l.organisation_id
   where l.journal_id=original.journal_id and l.organisation_id=p_org and l.amount=original.amount
    and ((a.code='cash' and l.side='debit') or (a.code=case original.kind when 'fine' then 'fines_income' when 'social' then 'social_fund' else 'share_capital' end and l.side='credit')))<>2
  or (select count(*) from public.journal_line l where l.journal_id=original.journal_id and l.organisation_id=p_org)<>2
 then raise exception 'Original payment journal is inconsistent' using errcode='23514';end if;
 insert into public.journal(id,organisation_id,currency,calc_version)
 values(new_journal,p_org,original.currency,case original.kind when 'fine' then 'groups-fines-v1' when 'social' then 'groups-social-v1' else 'groups-shares-reversal-v1' end);
 insert into public.journal_line(organisation_id,journal_id,account_id,side,amount)
 select p_org,new_journal,account_id,case when side='debit' then 'credit' else 'debit' end,amount
 from public.journal_line where journal_id=original.journal_id and organisation_id=p_org;
 if original.kind='fine' then
  insert into public.fine_event(id,organisation_id,meeting_id,member_id,charge_id,kind,cash,waived,reverses,journal_id,reason,entered_by,device_id,calc_version)
  values(txn,p_org,p_meeting,original.member_id,original.charge_id,'reversal',-original.amount,0,original.id,new_journal,p_reason,actor,p_device,'groups-fines-v1');
 elsif original.kind='social' then
  social_request:=gen_random_uuid();
  insert into public.social_request(id,organisation_id,meeting_id,rule_id,member_id,kind,cash,target_id,reason,entered_by,device_id)
  values(social_request,p_org,p_meeting,social_rule.id,original.member_id,'reversal',-original.amount,original.id,p_reason,actor,p_device);
  insert into public.social_resolution(organisation_id,request_id,outcome,actor_id,device_id)
  values(p_org,social_request,'approved',social_approver,social_device);
  insert into public.social_txn(id,organisation_id,meeting_id,rule_id,member_id,kind,cash,reverses,request_id,journal_id,entered_by,device_id,note,calc_version)
  values(txn,p_org,p_meeting,social_rule.id,original.member_id,'reversal',-original.amount,original.id,social_request,new_journal,actor,p_device,p_reason,'groups-social-v1');
 else
 insert into public.group_txn(id,organisation_id,meeting_id,member_id,client_id,device_id,shares,amount,currency,entered_by,journal_id,note,calc_version,client_calc_version,client_amount,calculation_mismatch,reverses)
 values(txn,p_org,p_meeting,original.member_id,p_request,p_device,-original.shares,-original.amount,original.currency,
  actor,new_journal,p_reason,'groups-shares-reversal-v1','groups-shares-reversal-v1',(-original.amount)::text,false,original.id);
 end if;
 result:=jsonb_build_object('id',txn);
 insert into public.sync_receipt(client_id,organisation_id,request,result) values(p_request,p_org,payload,result);
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value)
 values(p_org,actor,p_device,case original.kind when 'fine' then 'refund_closed_fine' when 'social' then 'refund_closed_social_contribution' else 'refund_closed_shares' end,txn,payload||jsonb_build_object('original_id',original.id,'journal_id',new_journal));
 return result;
end $$;

create or replace function public.review_workspace(p_org uuid) returns jsonb language plpgsql stable security invoker set search_path='' as $$begin
 if not private.is_officer(p_org) then raise exception 'Not permitted' using errcode='42501';end if;
 return jsonb_build_object('actor_id',private.current_person(),'can_decide',private.officer_eligible(p_org,private.current_person()),
 'mismatches',coalesce((select jsonb_agg(jsonb_build_object('type',s.kind,'id',s.id,'member_id',s.member_id,'name',p.display_name,'recorded_at',s.recorded_at,'review_id',(select id from public.group_review r where r.organisation_id=p_org and r.source_type=s.kind and r.source_id=s.id)) order by s.recorded_at,s.id) from (
 select 'share_calculation' kind,t.id,t.member_id,t.recorded_at from public.group_txn t where t.organisation_id=p_org and t.calculation_mismatch union all select 'loan_calculation',l.command_id,l.member_id,l.recorded_at from public.loan_calculation l where l.organisation_id=p_org and l.calculation_mismatch) s join public.person p on p.id=s.member_id),'[]'::jsonb),
 'closed_sources',coalesce((select jsonb_agg(jsonb_build_object('type',s.kind,'id',s.id,'date',s.date) order by s.date desc,s.id) from (
 select 'meeting' kind,m.id,m.meeting_date::text date from public.meeting m where m.organisation_id=p_org and m.status='closed'
 union all select 'journal',t.journal_id,m.meeting_date::text
 from public.group_txn t join public.meeting m on m.id=t.meeting_id and m.organisation_id=t.organisation_id
 join public.cycle c on c.id=m.cycle_id and c.organisation_id=t.organisation_id
 where t.organisation_id=p_org and m.status='closed' and c.status='active' and t.reverses is null
 and not exists(select 1 from public.group_txn correction where correction.reverses=t.id)
 and not exists(select 1 from public.group_review opened where opened.organisation_id=p_org and opened.source_type='journal' and opened.source_id=t.journal_id)
 union all select 'journal',t.journal_id,m.meeting_date::text
 from public.fine_event t join public.meeting m on m.id=t.meeting_id and m.organisation_id=t.organisation_id
 join public.cycle c on c.id=m.cycle_id and c.organisation_id=t.organisation_id
 where t.organisation_id=p_org and m.status='closed' and c.status='active' and t.kind='payment'
 and private.closed_share_refund_candidate(p_org,t.journal_id)
 and not exists(select 1 from public.group_review opened where opened.organisation_id=p_org and opened.source_type='journal' and opened.source_id=t.journal_id)
 union all select 'journal',t.journal_id,m.meeting_date::text
 from public.social_txn t join public.meeting m on m.id=t.meeting_id and m.organisation_id=t.organisation_id
 join public.cycle c on c.id=m.cycle_id and c.organisation_id=t.organisation_id
 where t.organisation_id=p_org and m.status='closed' and c.status='active' and t.kind='contribution'
 and private.closed_share_refund_candidate(p_org,t.journal_id)
 and not exists(select 1 from public.group_review opened where opened.organisation_id=p_org and opened.source_type='journal' and opened.source_id=t.journal_id)
 union all select 'shareout',p.id,f.recorded_at::date::text from public.shareout_plan p join public.shareout_finalization f on f.plan_id=p.id where p.organisation_id=p_org) s),'[]'::jsonb),
 'reviews',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'source_type',r.source_type,'source_id',r.source_id,'source',r.source,'reason',r.reason,'entered_by',r.entered_by,'recorded_at',r.recorded_at,
 'proposal',case when p.id is null then null else jsonb_build_object('id',p.id,'outcome',p.outcome,'reason',p.reason,'entered_by',p.entered_by,'recorded_at',p.recorded_at,'approvals',coalesce((select jsonb_agg(jsonb_build_object('officer_id',a.officer_id,'eligible',private.officer_eligible(p_org,a.officer_id),'recorded_at',a.recorded_at) order by a.recorded_at,a.id) from public.review_approval a where a.proposal_id=p.id),'[]'::jsonb)) end,
 'cash_refundable',r.kind='closed_record' and r.source_type='journal' and private.closed_share_refund_candidate(p_org,r.source_id),
 'refund',case when r.kind='closed_record' and r.source_type='journal' and x.outcome='cash_refund' then private.closed_share_refund_context(p_org,r.id) end,
 'resolution',case when x.id is null then null else jsonb_build_object('outcome',x.outcome,'recorded_at',x.recorded_at,'proposal_id',x.proposal_id) end) order by r.recorded_at desc,r.id) from public.group_review r left join lateral(select * from public.review_proposal p where p.review_id=r.id order by revision desc limit 1) p on true left join public.review_resolution x on x.review_id=r.id where r.organisation_id=p_org),'[]'::jsonb));
end $$;

