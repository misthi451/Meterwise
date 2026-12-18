create table if not exists reports (id text primary key, payload jsonb not null, created_at timestamptz default now());
create table if not exists leads (id uuid primary key default gen_random_uuid(), report_id text references reports(id), email text not null, consent boolean not null, created_at timestamptz default now());
alter table reports enable row level security;
alter table leads enable row level security;
-- No policies on purpose: anon/public keys can read nothing. Only the server's service-role key can access these tables.
