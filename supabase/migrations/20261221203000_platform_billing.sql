create table private.platform_invoice (
  id uuid primary key,
  organisation_id uuid not null references public.organisation(id),
  currency text not null references public.currency_reference(code),
  minor_digits integer not null check (minor_digits between 0 and 4),
  amount_minor bigint not null check (amount_minor > 0),
  description text not null check (length(description) between 1 and 400),
  due_on date not null,
  issued_at timestamptz not null default now(),
  issued_by uuid not null references public.person(id),
  payment_reference text,
  paid_at timestamptz,
  paid_by uuid references public.person(id),
  unique (organisation_id, payment_reference),
  check ((payment_reference is null and paid_at is null and paid_by is null)
      or (payment_reference is not null and paid_at is not null and paid_by is not null))
);
alter table private.platform_invoice enable row level security;
revoke all on private.platform_invoice from public, anon, authenticated;

create function public.platform_billing()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Verified platform administrator required' using errcode='42501';
  end if;
  return jsonb_build_object(
    'organisations', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name,
        'currency', o.currency, 'minor_digits', c.minor_digits) order by o.name, o.id)
      from public.organisation o join public.currency_reference c on c.code=o.currency
      where o.type<>'fencher' and o.status='active'
    ), '[]'::jsonb),
    'invoices', coalesce((
      select jsonb_agg(to_jsonb(i) - 'issued_by' - 'paid_by' ||
        jsonb_build_object('amount_minor', i.amount_minor::text, 'organisation', o.name)
        order by i.issued_at desc, i.id)
      from private.platform_invoice i join public.organisation o on o.id=i.organisation_id
    ), '[]'::jsonb)
  );
end $$;

create function public.platform_invoice_issue(
  p_id uuid, p_org uuid, p_amount text, p_description text, p_due date
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  invoice private.platform_invoice;
  actor uuid;
begin
  if not private.is_platform_admin() then
    raise exception 'Verified platform administrator required' using errcode='42501';
  end if;
  actor := private.current_person();
  if p_amount is null or p_amount !~ '^[1-9][0-9]{0,18}$'
     or p_description is null or length(btrim(p_description)) not between 1 and 400
     or p_due is null then
    raise exception 'Invalid invoice' using errcode='22023';
  end if;
  insert into private.platform_invoice
    (id, organisation_id, currency, minor_digits, amount_minor, description, due_on, issued_by)
  select p_id, o.id, o.currency, c.minor_digits, p_amount::bigint, btrim(p_description), p_due, actor
  from public.organisation o join public.currency_reference c on c.code=o.currency
  where o.id=p_org and o.type<>'fencher' and o.status='active'
  on conflict (id) do nothing returning * into invoice;
  if found then return invoice.id; end if;
  select * into invoice from private.platform_invoice where id=p_id;
  if found and invoice.organisation_id=p_org and invoice.amount_minor=p_amount::bigint
     and invoice.description=btrim(p_description) and invoice.due_on=p_due
     and invoice.issued_by=actor then return invoice.id; end if;
  raise exception 'Invoice reference conflict or organisation unavailable' using errcode='23505';
end $$;

create function public.platform_invoice_settle(p_id uuid, p_reference text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  invoice private.platform_invoice;
begin
  if not private.is_platform_admin() then
    raise exception 'Verified platform administrator required' using errcode='42501';
  end if;
  if p_reference is null or length(btrim(p_reference)) not between 1 and 150 then
    raise exception 'Payment reference required' using errcode='22023';
  end if;
  select * into invoice from private.platform_invoice where id=p_id for update;
  if not found then raise exception 'Invoice unavailable' using errcode='22023'; end if;
  if invoice.payment_reference=btrim(p_reference) then return invoice.id; end if;
  if invoice.paid_at is not null then
    raise exception 'Invoice already paid' using errcode='23505';
  end if;
  update private.platform_invoice
     set payment_reference=btrim(p_reference), paid_at=now(), paid_by=private.current_person()
   where id=invoice.id;
  return invoice.id;
end $$;

revoke all on function public.platform_billing(),
  public.platform_invoice_issue(uuid, uuid, text, text, date),
  public.platform_invoice_settle(uuid, text) from public, anon;
grant execute on function public.platform_billing(),
  public.platform_invoice_issue(uuid, uuid, text, text, date),
  public.platform_invoice_settle(uuid, text) to authenticated;
