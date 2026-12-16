alter table public.receipt_submissions
  drop constraint if exists receipt_submissions_status_check;

alter table public.receipt_submissions
  add constraint receipt_submissions_status_check
  check (status in ('pending', 'verified', 'printed', 'rejected'));
