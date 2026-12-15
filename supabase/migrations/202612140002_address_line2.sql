alter table public.receipt_submissions
  add column if not exists address_line2 text
  check (address_line2 is null or char_length(address_line2) <= 240);