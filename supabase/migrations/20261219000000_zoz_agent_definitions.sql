-- ZOZ Agent Factory: definition registry for produced agents.
-- Additive only. No change to zoz_pro_company_departments, zoz_pro_company_agents,
-- zoz_pro_company_tasks, the engine, or any existing row.
--
-- A produced agent is written twice: one row here (the immutable, hashed definition with its
-- Arabic source request and skill bindings) and one draft row in zoz_pro_company_agents, which
-- is what the engine reads. Writes happen only server-side from zoz-agent-factory with the
-- project service key; authenticated users get read access and no write policy.
--
-- Revisions never delete: a new row is added with version+1 and `supersedes`, and the previous
-- row becomes status='superseded'. Definition rows are the audit record and are kept.
create extension if not exists pgcrypto;

create table if not exists public.zoz_pro_agent_definitions (
  id uuid primary key default gen_random_uuid(),
  request_ar text not null,
  department_key text not null,
  agent_key text not null,
  agent_id uuid references public.zoz_pro_company_agents(id) on delete set null,
  spec jsonb not null,
  spec_hash text not null,
  skill_hash text not null,
  skills jsonb not null default '[]'::jsonb,
  status text not null default 'draft' check (status in ('draft','active','rejected','superseded')),
  version integer not null default 1,
  supersedes uuid references public.zoz_pro_agent_definitions(id),
  superseded_by uuid references public.zoz_pro_agent_definitions(id),
  factory_version text not null,
  approval_ref text,
  created_by text not null default 'agent-factory',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  activated_at timestamptz
);

comment on table public.zoz_pro_agent_definitions is
  'ZOZ Agent Factory output: one row per produced agent definition version (hashed spec + skill bindings + Arabic source request). status=draft until the owner activates it with an approval_ref; a revision adds a row and marks the previous one superseded, so the record is never deleted.';

-- At most one live definition per agent key; superseded and rejected rows are kept as history.
create unique index if not exists zoz_pro_agent_definitions_agent_key_live_uniq
  on public.zoz_pro_agent_definitions (agent_key)
  where status in ('draft','active');

create index if not exists zoz_pro_agent_definitions_department_idx
  on public.zoz_pro_agent_definitions (department_key, created_at desc);

create index if not exists zoz_pro_agent_definitions_agent_idx
  on public.zoz_pro_agent_definitions (agent_key, version desc);

alter table public.zoz_pro_agent_definitions enable row level security;

drop policy if exists "authenticated can read agent definitions" on public.zoz_pro_agent_definitions;
create policy "authenticated can read agent definitions"
  on public.zoz_pro_agent_definitions for select to authenticated using (true);
