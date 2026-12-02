-- Review only. NOT applied to any database.
-- Returns only the accepted completed tasks that still have at least one handoff (index 1..4) without a
-- created task, so zoz-company-agent can replace 200-row blob reads and up to ~576 per-handoff lookups per
-- run_next with a single call. Read-only (STABLE), executable by service_role only.
create or replace function public.zoz_pending_handoff_parents(p_owner uuid, p_limit integer default 200)
returns table (
  id uuid, title text, objective text, department_id uuid, assigned_agent_id uuid,
  priority integer, handoffs jsonb, summary text, depth integer
)
language sql
stable
security invoker
set search_path = public
as $$
  select t.id, t.title, t.objective, t.department_id, t.assigned_agent_id, t.priority,
         h.list as handoffs, t.result->>'summary' as summary,
         coalesce(nullif(t.input->>'handoff_depth','')::integer, 0) as depth
  from public.zoz_pro_company_tasks t
  cross join lateral (
    select case
      when jsonb_typeof(t.result->'handoffs') = 'array' then t.result->'handoffs'
      when jsonb_typeof(t.result->'collaboration'->'handoffs') = 'array' then t.result->'collaboration'->'handoffs'
      else '[]'::jsonb end as list
  ) h
  where t.owner_id = p_owner
    and t.status = 'completed'
    and t.result->'owner_review'->>'decision' = 'accepted'
    and coalesce(nullif(t.input->>'handoff_depth','')::integer, 0) < 2
    and exists (
      select 1 from generate_series(1, least(4, jsonb_array_length(h.list))) i
      where not exists (
        select 1 from public.zoz_pro_company_tasks x
        where x.owner_id = t.owner_id and x.input->>'handoff_key' = t.id::text || ':' || i
      )
    )
  order by t.created_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 200));
$$;

revoke all on function public.zoz_pending_handoff_parents(uuid, integer) from public, anon, authenticated;
grant execute on function public.zoz_pending_handoff_parents(uuid, integer) to service_role;
