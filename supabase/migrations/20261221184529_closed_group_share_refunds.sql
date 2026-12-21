-- A reviewed cash refund posts to a later meeting in the same cycle.
-- The original purchase, closing receipt and review remain immutable.
alter table public.review_proposal
 drop constraint review_proposal_outcome_check,
 add constraint review_proposal_outcome_check check(outcome in ('confirmed','correction_required','cash_refund'));
alter table public.review_resolution
 drop constraint review_resolution_outcome_check,
 add constraint review_resolution_outcome_check check(outcome in ('confirmed','correction_required','cash_refund'));

create function private.closed_share_refund_candidate(p_org uuid,p_journal uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select private.is_officer(p_org) and exists(
  select 1 from public.group_txn t
  join public.meeting m on m.id=t.meeting_id and m.organisation_id=t.organisation_id
  join public.cycle c on c.id=m.cycle_id and c.organisation_id=m.organisation_id
  where t.organisation_id=p_org and t.journal_id=p_journal and t.reverses is null
   and m.status='closed' and c.status='active'
   and not exists(select 1 from public.group_txn correction where correction.reverses=t.id)
 )
$$;
revoke all on function private.closed_share_refund_candidate(uuid,uuid) from public,anon,authenticated;
grant execute on function private.closed_share_refund_candidate(uuid,uuid) to authenticated,yapesa_reviews;

create function private.closed_share_refund_context(p_org uuid,p_review uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
  'original_id',t.id,'original_date',origin.meeting_date,'amount',t.amount::text,
  'currency',t.currency,'refund_id',refund.id,'meeting_id',destination.id,
  'meeting_date',destination.meeting_date,'can_record',private.can_record(p_org))
 from public.group_review r
 join public.review_resolution decision on decision.review_id=r.id and decision.organisation_id=r.organisation_id
 join public.group_txn t on t.journal_id=r.source_id and t.organisation_id=r.organisation_id
 join public.meeting origin on origin.id=t.meeting_id and origin.organisation_id=t.organisation_id
 join public.cycle c on c.id=origin.cycle_id and c.organisation_id=r.organisation_id
 left join public.group_txn refund on refund.reverses=t.id and refund.organisation_id=t.organisation_id
 left join lateral (
  select m.id,m.meeting_date from public.meeting m
  join public.meeting_session s on s.meeting_id=m.id and s.organisation_id=p_org
  where m.organisation_id=p_org and m.cycle_id=c.id and m.status='open'
    and m.meeting_date>origin.meeting_date and c.status='active'
    and not exists(select 1 from public.meeting newer
      where newer.organisation_id=p_org and newer.meeting_date>m.meeting_date
       and (newer.status='closed' or exists (
         select 1 from public.meeting_session active where active.meeting_id=newer.id)))
  order by m.meeting_date desc limit 1
 ) destination on refund.id is null
 where private.is_officer(p_org) and r.organisation_id=p_org and r.id=p_review
  and r.kind='closed_record' and r.source_type='journal'
  and decision.outcome='cash_refund'
  and t.reverses is null and origin.status='closed'
  and (refund.id is not null or (
   select count(*) from public.review_approval approval
   where approval.review_id=r.id and approval.proposal_id=decision.proposal_id
    and approval.organisation_id=p_org and private.officer_eligible(p_org,approval.officer_id)
  )>=2)
$$;

create function private.record_closed_share_refund(
 p_org uuid,p_review uuid,p_meeting uuid,p_request uuid,p_device uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 context jsonb; payload jsonb; prior public.sync_receipt; original public.group_txn;
 actor uuid; txn uuid:=gen_random_uuid(); new_journal uuid:=gen_random_uuid();
 available numeric; result jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 if not private.can_record(p_org) then raise exception 'Group share recorder required' using errcode='42501';end if;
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
 select * into strict original from public.group_txn where id=(context->>'original_id')::uuid and organisation_id=p_org;
 available:=(private.meeting_snapshot(p_org,p_meeting)->>'expected_cash')::numeric-greatest(0,private.social_balance(p_org));
 if available is null or available<original.amount then raise exception 'Insufficient unrestricted meeting cash' using errcode='22023';end if;
 if (select count(*) from public.journal_line l join public.ledger_account a
    on a.id=l.account_id and a.organisation_id=l.organisation_id
   where l.journal_id=original.journal_id and l.organisation_id=p_org and l.amount=original.amount
    and ((a.code='cash' and l.side='debit') or (a.code='share_capital' and l.side='credit')))<>2
  or (select count(*) from public.journal_line l where l.journal_id=original.journal_id and l.organisation_id=p_org)<>2
 then raise exception 'Original share journal is inconsistent' using errcode='23514';end if;
 insert into public.journal(id,organisation_id,currency,calc_version)
 values(new_journal,p_org,original.currency,'groups-shares-reversal-v1');
 insert into public.journal_line(organisation_id,journal_id,account_id,side,amount)
 select p_org,new_journal,account_id,case when side='debit' then 'credit' else 'debit' end,amount
 from public.journal_line where journal_id=original.journal_id and organisation_id=p_org;
 insert into public.group_txn(id,organisation_id,meeting_id,member_id,client_id,device_id,shares,amount,currency,entered_by,journal_id,note,calc_version,client_calc_version,client_amount,calculation_mismatch,reverses)
 values(txn,p_org,p_meeting,original.member_id,p_request,p_device,-original.shares,-original.amount,original.currency,
  actor,new_journal,p_reason,'groups-shares-reversal-v1','groups-shares-reversal-v1',(-original.amount)::text,false,original.id);
 result:=jsonb_build_object('id',txn);
 insert into public.sync_receipt(client_id,organisation_id,request,result) values(p_request,p_org,payload,result);
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value)
 values(p_org,actor,p_device,'refund_closed_shares',txn,payload||jsonb_build_object('original_id',original.id,'journal_id',new_journal));
 return result;
end $$;

revoke all on function private.closed_share_refund_context(uuid,uuid), private.record_closed_share_refund(uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function private.closed_share_refund_context(uuid,uuid), private.record_closed_share_refund(uuid,uuid,uuid,uuid,uuid,text) to authenticated;

create or replace function private.review_command(p_org uuid,p_action text,p_request uuid,p_device uuid,p_kind text,p_source_type text,p_source uuid,p_review uuid,p_proposal uuid,p_outcome text,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid;payload jsonb;prior public.sync_receipt;review public.group_review;proposal public.review_proposal;record_uuid uuid:=gen_random_uuid();result jsonb;source jsonb;begin
 if not private.is_officer(p_org) or not private.officer_eligible(p_org,private.current_person()) then raise exception 'Current group officer required' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 if not private.is_officer(p_org) or not private.officer_eligible(p_org,private.current_person()) then raise exception 'Authority changed' using errcode='42501';end if;actor:=private.current_person();
 if p_request is null or p_request::text !~ '^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' or p_device is null or p_action is null or p_action not in ('open','propose','approve') or p_reason is null or length(p_reason)>500 or (p_action<>'approve' and p_reason !~ '[^[:space:]]') or (p_action='approve' and p_reason<>'') then raise exception 'Invalid review command' using errcode='22023';end if;
 if (p_action='open' and (p_kind is null or p_kind not in ('calculation','closed_record') or p_source_type is null or p_source is null or p_review is not null or p_proposal is not null or p_outcome is not null)) or
 (p_action='propose' and (p_review is null or p_outcome is null or p_outcome not in ('confirmed','correction_required','cash_refund') or p_kind is not null or p_source_type is not null or p_source is not null or p_proposal is not null)) or
 (p_action='approve' and (p_review is null or p_proposal is null or p_kind is not null or p_source_type is not null or p_source is not null or p_outcome is not null)) then raise exception 'Invalid review fields' using errcode='22023';end if;
 payload:=jsonb_build_object('feature','group_review','actor',actor,'action',p_action,'device',p_device,'kind',p_kind,'source_type',p_source_type,'source',p_source,'review',p_review,'proposal',p_proposal,'outcome',p_outcome,'reason',p_reason);
 select * into prior from public.sync_receipt where client_id=p_request;
 if found then if prior.organisation_id<>p_org or prior.request<>payload then raise exception 'Idempotency conflict' using errcode='23505';end if;return prior.result;end if;
 if not exists(select 1 from public.organisation where id=p_org and type='group' and status='active') then raise exception 'Active group required' using errcode='22023';end if;
 if not exists(select 1 from public.device where id=p_device and organisation_id=p_org) then insert into public.device(id,organisation_id,registered_by) values(p_device,p_org,actor);end if;
 if p_action='open' then
  source:=private.review_source(p_org,p_source_type,p_source);
  insert into public.group_review(id,organisation_id,kind,source_type,source_id,source,reason,entered_by,device_id) values(record_uuid,p_org,p_kind,p_source_type,p_source,source,p_reason,actor,p_device);
 else
  select * into strict review from public.group_review where id=p_review and organisation_id=p_org;
  if exists(select 1 from public.review_resolution where review_id=review.id) then raise exception 'Review already decided' using errcode='22023';end if;
  if p_action='propose' then
   if p_outcome='cash_refund' and (review.kind<>'closed_record' or review.source_type<>'journal'
      or not private.closed_share_refund_candidate(p_org,review.source_id)) then
    raise exception 'Eligible closed share purchase required' using errcode='22023';
   end if;
   insert into public.review_proposal(id,organisation_id,review_id,outcome,reason,entered_by,device_id) values(record_uuid,p_org,review.id,p_outcome,p_reason,actor,p_device);
  else
   select * into strict proposal from public.review_proposal where id=p_proposal and review_id=review.id and organisation_id=p_org;
   if proposal.id is distinct from (select id from public.review_proposal where review_id=review.id order by revision desc limit 1) then raise exception 'Review proposal is stale' using errcode='22023';end if;
   insert into public.review_approval(id,organisation_id,review_id,proposal_id,officer_id,device_id) values(record_uuid,p_org,review.id,proposal.id,actor,p_device);
   if (select count(*) from public.review_approval a where a.proposal_id=proposal.id and private.officer_eligible(p_org,a.officer_id))>=2 then insert into public.review_resolution(organisation_id,review_id,proposal_id,outcome,entered_by) values(p_org,review.id,proposal.id,proposal.outcome,actor);end if;
  end if;
 end if;
 result:=jsonb_build_object('id',record_uuid);
 insert into public.sync_receipt(client_id,organisation_id,request,result) values(p_request,p_org,payload,result);
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,actor,p_device,'review_'||p_action,record_uuid,payload||result);
 return result;
end $$;

create or replace function public.review_command(p_org uuid,p_action text,p_request uuid,p_device uuid,p_kind text default null,p_source_type text default null,p_source uuid default null,p_review uuid default null,p_proposal uuid default null,p_outcome text default null,p_reason text default '')
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 if p_action='refund_share' then
  if p_kind is not null or p_source_type is not null or p_proposal is not null or p_outcome is not null then
   raise exception 'Invalid refund fields' using errcode='22023';
  end if;
  return private.record_closed_share_refund(p_org,p_review,p_source,p_request,p_device,p_reason);
 end if;
 return private.review_command(p_org,p_action,p_request,p_device,p_kind,p_source_type,p_source,p_review,p_proposal,p_outcome,p_reason);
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
 union all select 'shareout',p.id,f.recorded_at::date::text from public.shareout_plan p join public.shareout_finalization f on f.plan_id=p.id where p.organisation_id=p_org) s),'[]'::jsonb),
 'reviews',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'source_type',r.source_type,'source_id',r.source_id,'source',r.source,'reason',r.reason,'entered_by',r.entered_by,'recorded_at',r.recorded_at,
 'proposal',case when p.id is null then null else jsonb_build_object('id',p.id,'outcome',p.outcome,'reason',p.reason,'entered_by',p.entered_by,'recorded_at',p.recorded_at,'approvals',coalesce((select jsonb_agg(jsonb_build_object('officer_id',a.officer_id,'eligible',private.officer_eligible(p_org,a.officer_id),'recorded_at',a.recorded_at) order by a.recorded_at,a.id) from public.review_approval a where a.proposal_id=p.id),'[]'::jsonb)) end,
 'cash_refundable',r.kind='closed_record' and r.source_type='journal' and private.closed_share_refund_candidate(p_org,r.source_id),
 'refund',case when r.kind='closed_record' and r.source_type='journal' and x.outcome='cash_refund' then private.closed_share_refund_context(p_org,r.id) end,
 'resolution',case when x.id is null then null else jsonb_build_object('outcome',x.outcome,'recorded_at',x.recorded_at,'proposal_id',x.proposal_id) end) order by r.recorded_at desc,r.id) from public.group_review r left join lateral(select * from public.review_proposal p where p.review_id=r.id order by revision desc limit 1) p on true left join public.review_resolution x on x.review_id=r.id where r.organisation_id=p_org),'[]'::jsonb));
end $$;

create or replace function private.post_share_purchase(p_org uuid,p_member uuid,p_date date,p_shares text,p_client uuid,p_device uuid,p_client_amount text,p_client_version text,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare org public.organisation; cyc public.cycle; settings public.group_settings; prior public.sync_receipt; request_data jsonb; result_data jsonb; meeting_row public.meeting;
 amount_value bigint; share_count bigint; already_bought numeric; journal_uuid uuid:=gen_random_uuid(); txn_uuid uuid:=gen_random_uuid(); actor uuid; mismatch boolean;
begin
 if not private.can_record(p_org) then raise exception 'Not permitted' using errcode='42501'; end if;
 actor:=private.current_person();
 if p_client::text !~ '^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then raise exception 'UUID v7 required' using errcode='22023'; end if;
 if p_note is null or length(p_note)>240 or p_client_version is null or length(p_client_version) not between 1 and 64 or p_client_amount !~ '^(0|[1-9][0-9]{0,18})$' then raise exception 'Invalid request' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 request_data:=jsonb_build_object('organisation_id',p_org,'member_id',p_member,'meeting_date',p_date,'shares',p_shares,'device_id',p_device,'client_amount',p_client_amount,'client_calc_version',p_client_version,'note',p_note);
 select * into prior from public.sync_receipt where client_id=p_client;
 if found then
   if prior.organisation_id<>p_org or prior.request<>request_data then raise exception 'Idempotency conflict' using errcode='23505'; end if;
   return prior.result;
 end if;
 select * into strict org from public.organisation where id=p_org and type='group' and status='active';
 select * into strict cyc from public.cycle where organisation_id=p_org and status='active' and p_date between starts_on and ends_on;
 select * into strict settings from public.group_settings where organisation_id=p_org;
 if not exists(select 1 from public.membership where person_id=p_member and organisation_id=p_org and role='member' and starts_at<=now() and (ends_at is null or ends_at>now())) then raise exception 'Invalid member' using errcode='22023'; end if;
 amount_value:=private.share_amount(cyc.share_price::text,p_shares); share_count:=p_shares::bigint;
 if settings.writer_device_id is not null and settings.writer_device_id<>p_device then raise exception 'Writer device transfer required' using errcode='42501'; end if;
 if not exists(select 1 from public.device where id=p_device and organisation_id=p_org) then insert into public.device(id,organisation_id,registered_by) values(p_device,p_org,actor); end if;
 if settings.writer_device_id is null then update public.group_settings set writer_device_id=p_device where organisation_id=p_org; end if;
 select * into meeting_row from public.meeting where cycle_id=cyc.id and meeting_date=p_date;
 if not found then insert into public.meeting(organisation_id,cycle_id,meeting_date) values(p_org,cyc.id,p_date) returning * into meeting_row; end if;
 if meeting_row.status<>'open' then raise exception 'Meeting is closed' using errcode='22023'; end if;
 -- Only an ordinary same-meeting reversal restores that meeting's purchase allowance.
 select coalesce(sum(t.shares),0) into already_bought from public.group_txn t
 left join public.group_txn source on source.id=t.reverses and source.organisation_id=t.organisation_id
 where t.meeting_id=meeting_row.id and t.member_id=p_member
  and (t.reverses is null or source.meeting_id=t.meeting_id);
 if already_bought+share_count>settings.max_shares_per_meeting then raise exception 'Meeting share limit exceeded' using errcode='22023'; end if;
 mismatch:=(p_client_amount<>amount_value::text or p_client_version<>'groups-shares-v1');
 insert into public.journal(id,organisation_id,currency,calc_version) values(journal_uuid,p_org,org.currency,'groups-shares-v1');
 insert into public.journal_line(organisation_id,journal_id,account_id,side,amount)
 select p_org,journal_uuid,id,case when code='cash' then 'debit' else 'credit' end,amount_value from public.ledger_account where organisation_id=p_org and code in ('cash','share_capital');
 if (select count(*) from public.journal_line where journal_id=journal_uuid)<>2 then raise exception 'Chart of accounts incomplete' using errcode='23514'; end if;
 insert into public.group_txn(id,organisation_id,meeting_id,member_id,client_id,device_id,shares,amount,currency,entered_by,journal_id,note,calc_version,client_calc_version,client_amount,calculation_mismatch)
 values(txn_uuid,p_org,meeting_row.id,p_member,p_client,p_device,share_count,amount_value,org.currency,actor,journal_uuid,p_note,'groups-shares-v1',p_client_version,p_client_amount,mismatch);
 result_data:=jsonb_build_object('transaction_id',txn_uuid,'journal_id',journal_uuid,'client_id',p_client,'amount',amount_value::text,'currency',org.currency,'calculation_mismatch',mismatch,'calc_version','groups-shares-v1');
 insert into public.sync_receipt(client_id,organisation_id,request,result) values(p_client,p_org,request_data,result_data);
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,actor,p_device,'record_shares',txn_uuid,request_data||result_data);
 return result_data;
end $$;
