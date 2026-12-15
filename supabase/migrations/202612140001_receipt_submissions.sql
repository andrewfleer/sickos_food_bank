create extension if not exists pgcrypto;

create table if not exists public.receipt_submissions (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 160),
  address text not null check (char_length(address) between 1 and 240),
  address_line2 text check (address_line2 is null or char_length(address_line2) <= 240),
  city text not null check (char_length(city) between 1 and 120),
  state text not null check (char_length(state) between 1 and 120),
  zip text not null check (char_length(zip) between 1 and 24),
  country text not null check (char_length(country) between 1 and 100),
  email text not null check (char_length(email) between 3 and 254),
  receipt_path text not null,
  status text not null default 'pending' check (status in ('pending', 'verified', 'printed')),
  purchase_amount numeric(10, 2) check (purchase_amount is null or purchase_amount >= 0),
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  constraint receipt_path_matches_id check (receipt_path = id::text || '/receipt'),
  constraint verified_submission_has_amount check (
    status <> 'verified' or (purchase_amount is not null and verified_at is not null)
  )
);

alter table public.receipt_submissions enable row level security;
revoke all on table public.receipt_submissions from anon, authenticated;
grant insert on table public.receipt_submissions to anon, authenticated;
grant select, update on table public.receipt_submissions to authenticated;

drop policy if exists "Public can submit pending receipts" on public.receipt_submissions;
create policy "Public can submit pending receipts"
  on public.receipt_submissions for insert to anon, authenticated
  with check (status = 'pending' and purchase_amount is null and verified_at is null);

drop policy if exists "Admins can read receipt submissions" on public.receipt_submissions;
create policy "Admins can read receipt submissions"
  on public.receipt_submissions for select to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins can update receipt submissions" on public.receipt_submissions;
create policy "Admins can update receipt submissions"
  on public.receipt_submissions for update to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = false,
  file_size_limit = 8388608,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Public can upload receipt images" on storage.objects;
create policy "Public can upload receipt images"
  on storage.objects for insert to anon, authenticated
  with check (
    bucket_id = 'receipts'
    and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/receipt$'
  );

drop policy if exists "Admins can view receipt images" on storage.objects;
create policy "Admins can view receipt images"
  on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');