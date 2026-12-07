-- A disconnected managed identity is unavailable to every financial RPC. Its
-- sealed credential may be restored only after a fresh individual native login.
create table private.sacco_managed_disconnected (
 organisation_id uuid not null references private.sacco_connection(organisation_id),person_id uuid not null references public.person(id),
 fineract_user_id text not null,username text not null,credential text not null check(length(credential) between 40 and 4000),
 connection_version uuid not null,recorded_at timestamptz not null default now(),primary key(organisation_id,person_id)
);
create index on private.sacco_managed_disconnected(person_id);
alter table private.sacco_managed_disconnected enable row level security;
revoke all on private.sacco_managed_disconnected from public,anon,authenticated;
create function private.archive_managed_staff_link(p_org uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'Current verified staff required' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||private.current_person()::text,104));
 insert into private.sacco_managed_disconnected(organisation_id,person_id,fineract_user_id,username,credential,connection_version)
 select l.organisation_id,l.person_id,l.fineract_user_id,l.username,l.credential,l.connection_version
 from private.fineract_link l join private.sacco_connection c on c.organisation_id=l.organisation_id and c.version=l.connection_version
 where l.organisation_id=p_org and l.person_id=private.current_person() and exists(select 1 from private.sacco_staff_sync j where j.organisation_id=p_org and j.person_id=l.person_id and j.connection_version=l.connection_version and j.native_user=l.fineract_user_id and j.native_username=l.username and j.completed_at is not null and cardinality(j.roles)>0)
 on conflict(organisation_id,person_id) do update set fineract_user_id=excluded.fineract_user_id,username=excluded.username,credential=excluded.credential,connection_version=excluded.connection_version,recorded_at=now();
end $$;
revoke all on function private.archive_managed_staff_link(uuid) from public,anon,authenticated;
grant execute on function private.archive_managed_staff_link(uuid) to yapesa_sacco;
create or replace function private.sacco_unlink(p_org uuid,p_device uuid) returns jsonb language plpgsql security definer set search_path='' as $$begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'SACCO staff required' using errcode='42501';end if;
 perform private.archive_managed_staff_link(p_org);
 delete from private.fineract_link where organisation_id=p_org and person_id=private.current_person();
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,private.current_person(),p_device,'unlink_fineract_staff',private.current_person(),'{}'::jsonb);
 return jsonb_build_object('id',private.current_person());
end $$;
create function private.clear_disconnected_staff_link() returns trigger language plpgsql security definer set search_path='' as $$begin
 delete from private.sacco_managed_disconnected where organisation_id=new.organisation_id and person_id=new.person_id;return new;
end $$;
revoke all on function private.clear_disconnected_staff_link() from public,anon,authenticated;
create trigger clear_saved_link_on_role_change after insert on private.sacco_staff_sync for each row execute function private.clear_disconnected_staff_link();
create trigger clear_saved_link_on_reconnect after insert or update on private.fineract_link for each row execute function private.clear_disconnected_staff_link();
create function private.sacco_managed_reconnect(p_org uuid,p_action text,p_user text default null,p_username text default null,p_version uuid default null,p_device uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare own uuid:=private.current_person();saved private.sacco_managed_disconnected;j private.sacco_staff_sync;v uuid;current_roles text[];begin
 if not private.gateway_allowed() or not private.sacco_staff(p_org) then raise exception 'Current verified staff required' using errcode='42501';end if;
 if p_action is null or p_action not in ('status','context','finish') then raise exception 'Unsupported managed reconnect action' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||own::text,104));
 select c.version into v from private.sacco_connection c join public.organisation o on o.id=c.organisation_id and o.status='active' where c.organisation_id=p_org;
 select d.* into saved from private.sacco_managed_disconnected d join private.fineract_identity i on i.organisation_id=d.organisation_id and i.person_id=d.person_id and i.fineract_user_id=d.fineract_user_id and i.username=d.username where d.organisation_id=p_org and d.person_id=own and d.connection_version=v;
 select * into j from private.sacco_staff_sync where organisation_id=p_org and person_id=own order by recorded_at desc,id desc limit 1;
 select array_agg(role order by role) into current_roles from public.membership where organisation_id=p_org and person_id=own and role in ('manager','accountant','loan_officer','teller','field_officer') and starts_at<=now() and (ends_at is null or ends_at>now());
 if saved.person_id is null or j.id is null or j.completed_at is null or j.connection_version<>v or j.native_user is distinct from saved.fineract_user_id or j.native_username is distinct from saved.username or current_roles is distinct from (select array_agg(r order by r) from unnest(j.roles) r) then
  if p_action='status' then return jsonb_build_object('available',false);end if;
  raise exception 'Current managed identity unavailable' using errcode='42501';
 end if;
 if p_action='status' then return jsonb_build_object('available',true);end if;
 if p_action='context' then return jsonb_build_object('person_id',own,'user_id',saved.fineract_user_id,'username',saved.username,'credential',saved.credential,'version',v,'staff',j.staff_id,'office',j.office_id,'roles',j.roles);end if;
 if p_user is distinct from saved.fineract_user_id or p_username is distinct from saved.username or p_version is distinct from v or p_device is null then raise exception 'Reauthenticated current identity required' using errcode='23505';end if;
 insert into private.fineract_link(organisation_id,person_id,fineract_user_id,username,credential,connection_version) values(p_org,own,saved.fineract_user_id,saved.username,saved.credential,v) on conflict(organisation_id,person_id) do update set fineract_user_id=excluded.fineract_user_id,username=excluded.username,credential=excluded.credential,connection_version=excluded.connection_version,recorded_at=now();
 insert into public.audit_log(organisation_id,actor_id,device_id,action,record_id,after_value) values(p_org,own,p_device,'managed_staff_reconnected',own,jsonb_build_object('native_user',p_user,'connection_version',v));
 return jsonb_build_object('id',own);
end $$;
create function public.sacco_managed_reconnect(p_org uuid,p_action text,p_user text default null,p_username text default null,p_version uuid default null,p_device uuid default null)
returns jsonb language sql security invoker set search_path='' as $$select private.sacco_managed_reconnect(p_org,p_action,p_user,p_username,p_version,p_device)$$;
revoke all on function private.sacco_managed_reconnect(uuid,text,text,text,uuid,uuid),public.sacco_managed_reconnect(uuid,text,text,text,uuid,uuid) from public,anon;
grant execute on function private.sacco_managed_reconnect(uuid,text,text,text,uuid,uuid),public.sacco_managed_reconnect(uuid,text,text,text,uuid,uuid) to authenticated;
