create table public.first_glance_tests (
  id uuid primary key,
  mime text not null check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  owner_hash text not null check (owner_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

create table public.first_glance_responses (
  id uuid primary key,
  test_id uuid not null references public.first_glance_tests(id) on delete cascade,
  answer text not null check (char_length(btrim(answer)) between 1 and 600),
  created_at timestamptz not null default now()
);

create index first_glance_responses_test_created
  on public.first_glance_responses (test_id, created_at desc, id desc);

alter table public.first_glance_tests enable row level security;
alter table public.first_glance_responses enable row level security;

revoke all on public.first_glance_tests, public.first_glance_responses
  from public, anon, authenticated;
grant select, insert on public.first_glance_tests, public.first_glance_responses
  to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'first-glance-screenshots',
  'first-glance-screenshots',
  false,
  8000000,
  array['image/png', 'image/jpeg', 'image/webp']
);
