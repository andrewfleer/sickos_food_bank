revoke insert on table public.receipt_submissions from anon, authenticated;
drop policy if exists "Public can submit pending receipts" on public.receipt_submissions;

revoke insert on table storage.objects from anon, authenticated;
drop policy if exists "Public can upload receipt images" on storage.objects;