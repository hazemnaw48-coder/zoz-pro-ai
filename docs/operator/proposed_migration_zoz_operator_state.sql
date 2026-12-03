-- PROPOSED, NOT APPLIED. Equivalent to PG_STATE_SQL in src/operator/store-pg.js.
-- Apply only after the owner approves. RLS is on with no policies: only the service role / direct DB connection can read it.
create table if not exists zoz_operator_state (
  id text primary key,
  version bigint not null default 0,
  snapshot jsonb not null,
  updated_at timestamptz not null default now()
);
alter table zoz_operator_state enable row level security;
