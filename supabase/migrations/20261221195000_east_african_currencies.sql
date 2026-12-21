insert into public.currency_reference (code, minor_digits)
values ('KES', 2), ('TZS', 2), ('RWF', 0)
on conflict (code) do nothing;
