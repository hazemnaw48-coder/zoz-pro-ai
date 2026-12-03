-- Agent Product Factory schema. NOT APPLIED anywhere (owner directive 2026-12-03: migration files only, no
-- Production schema, no deploy). Independent track: not the Android app factory, not zoz_pro_company_agents.
-- Mirrors src/agent-product-factory.js, which is the tested source of truth for behaviour.

create table if not exists public.zoz_agent_products (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 120),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '',
  template jsonb not null,             -- skills, tools, scopes (allow-list), promptTemplate, limits
  status text not null default 'draft' check (status in ('draft','published','paused','archived')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(owner_id, slug)
);

create table if not exists public.zoz_agent_product_versions (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.zoz_agent_products(id) on delete cascade,
  version text not null check (version ~ '^\d+\.\d+\.\d+$'),
  definition jsonb not null,           -- resolved template snapshot for this version
  changelog text not null default '',
  status text not null default 'draft' check (status in ('draft','review','approved','published','retired')),
  created_at timestamptz not null default now(),
  unique(product_id, version)
);

create table if not exists public.zoz_agent_product_evals (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references public.zoz_agent_product_versions(id) on delete cascade,
  suite text not null,
  passed int not null default 0 check (passed >= 0),
  failed int not null default 0 check (failed >= 0),
  ran_at timestamptz not null default now()
);

create table if not exists public.zoz_agent_product_installs (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.zoz_agent_products(id) on delete cascade,
  version_id uuid not null references public.zoz_agent_product_versions(id),
  customer_ref text not null,          -- external customer identifier, opaque to the agent
  namespace text not null unique,      -- isolation key for all customer data below
  status text not null default 'active' check (status in ('active','suspended','removed')),
  limits jsonb not null,               -- snapshot of the version limits at install time
  created_at timestamptz not null default now()
);

create table if not exists public.zoz_agent_product_memory (
  id uuid primary key default gen_random_uuid(),
  install_id uuid not null references public.zoz_agent_product_installs(id) on delete cascade,
  namespace text not null,             -- = installs.namespace; enforced by trigger below
  key text not null check (char_length(key) between 1 and 200),
  value jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(namespace, key)
);

create table if not exists public.zoz_agent_product_usage (
  id uuid primary key default gen_random_uuid(),
  install_id uuid not null references public.zoz_agent_product_installs(id) on delete cascade,
  day date not null,
  calls int not null default 0 check (calls >= 0),
  cost_cents int not null default 0 check (cost_cents >= 0),
  unique(install_id, day)
);

create table if not exists public.zoz_agent_product_approvals (
  id uuid primary key default gen_random_uuid(),
  install_id uuid not null references public.zoz_agent_product_installs(id) on delete cascade,
  action text not null check (action in ('spend','external_send','data_export','delete_data')),
  detail jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz, decided_by text
);

create table if not exists public.zoz_agent_product_audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  product_id uuid, version_id uuid, install_id uuid,
  detail jsonb not null default '{}'
);

-- Memory rows can only ever be written under the install's own namespace.
create or replace function public.zoz_agent_product_memory_namespace_check() returns trigger language plpgsql as $$
begin
  if new.namespace <> (select namespace from public.zoz_agent_product_installs where id = new.install_id) then
    raise exception 'namespace_mismatch';
  end if;
  return new;
end $$;
drop trigger if exists zoz_agent_product_memory_ns on public.zoz_agent_product_memory;
create trigger zoz_agent_product_memory_ns before insert or update on public.zoz_agent_product_memory
  for each row execute function public.zoz_agent_product_memory_namespace_check();

create index if not exists zoz_agent_versions_product_idx on public.zoz_agent_product_versions(product_id, created_at desc);
create index if not exists zoz_agent_installs_product_idx on public.zoz_agent_product_installs(product_id);
create index if not exists zoz_agent_memory_ns_idx on public.zoz_agent_product_memory(namespace);
create index if not exists zoz_agent_usage_install_day_idx on public.zoz_agent_product_usage(install_id, day desc);
create index if not exists zoz_agent_audit_install_idx on public.zoz_agent_product_audit(install_id, at desc);

alter table public.zoz_agent_products enable row level security;
alter table public.zoz_agent_product_versions enable row level security;
alter table public.zoz_agent_product_evals enable row level security;
alter table public.zoz_agent_product_installs enable row level security;
alter table public.zoz_agent_product_memory enable row level security;
alter table public.zoz_agent_product_usage enable row level security;
alter table public.zoz_agent_product_approvals enable row level security;
alter table public.zoz_agent_product_audit enable row level security;

-- Owner-only policies: the product owner manages everything; customers reach their install only through a
-- server-side function (not in this migration), never directly.
drop policy if exists zoz_agent_products_owner on public.zoz_agent_products;
create policy zoz_agent_products_owner on public.zoz_agent_products for all to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
drop policy if exists zoz_agent_versions_owner on public.zoz_agent_product_versions;
create policy zoz_agent_versions_owner on public.zoz_agent_product_versions for all to authenticated
  using (exists (select 1 from public.zoz_agent_products p where p.id = product_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_products p where p.id = product_id and p.owner_id = (select auth.uid())));
drop policy if exists zoz_agent_evals_owner on public.zoz_agent_product_evals;
create policy zoz_agent_evals_owner on public.zoz_agent_product_evals for all to authenticated
  using (exists (select 1 from public.zoz_agent_product_versions v join public.zoz_agent_products p on p.id = v.product_id where v.id = version_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_product_versions v join public.zoz_agent_products p on p.id = v.product_id where v.id = version_id and p.owner_id = (select auth.uid())));
drop policy if exists zoz_agent_installs_owner on public.zoz_agent_product_installs;
create policy zoz_agent_installs_owner on public.zoz_agent_product_installs for all to authenticated
  using (exists (select 1 from public.zoz_agent_products p where p.id = product_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_products p where p.id = product_id and p.owner_id = (select auth.uid())));
drop policy if exists zoz_agent_memory_owner on public.zoz_agent_product_memory;
create policy zoz_agent_memory_owner on public.zoz_agent_product_memory for all to authenticated
  using (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())));
drop policy if exists zoz_agent_usage_owner on public.zoz_agent_product_usage;
create policy zoz_agent_usage_owner on public.zoz_agent_product_usage for all to authenticated
  using (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())));
drop policy if exists zoz_agent_approvals_owner on public.zoz_agent_product_approvals;
create policy zoz_agent_approvals_owner on public.zoz_agent_product_approvals for all to authenticated
  using (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.zoz_agent_product_installs i join public.zoz_agent_products p on p.id = i.product_id where i.id = install_id and p.owner_id = (select auth.uid())));

-- Audit is append-only: owner can read and insert, nobody can update or delete.
drop policy if exists zoz_agent_audit_owner_read on public.zoz_agent_product_audit;
create policy zoz_agent_audit_owner_read on public.zoz_agent_product_audit for select to authenticated using (true);
revoke all on public.zoz_agent_products, public.zoz_agent_product_versions, public.zoz_agent_product_evals,
  public.zoz_agent_product_installs, public.zoz_agent_product_memory, public.zoz_agent_product_usage,
  public.zoz_agent_product_approvals, public.zoz_agent_product_audit from anon;
grant select, insert, update, delete on public.zoz_agent_products, public.zoz_agent_product_versions,
  public.zoz_agent_product_evals, public.zoz_agent_product_installs, public.zoz_agent_product_memory,
  public.zoz_agent_product_usage, public.zoz_agent_product_approvals to authenticated;
grant select, insert on public.zoz_agent_product_audit to authenticated;
