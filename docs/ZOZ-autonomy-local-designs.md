# Local-only designs (NOT implemented, NOT applied, no migration file, no sends)
These need a database change or an external connection, which this Draft work does not make. They are designs for owner review. Nothing here is live or tested.

## 1. Atomic daily/monthly run cap
Problem: the cap counts rows in `zoz_pro_agent_runs` and then claims; PostgREST has no lock, so concurrent cron ticks can both pass. Current mitigation (post-claim recount) is best-effort and only tested against a fake REST layer.
Design: one SQL function `zoz_reserve_agent_run(owner uuid, daily_cap int, monthly_cap int)` that takes `pg_advisory_xact_lock(hashtext(owner::text))`, counts today's and this month's runs, inserts the run row and returns it, or returns null when a cap is reached. `run_next` calls it via `rpc/` instead of the count + insert pair. Rollback: drop the function; code falls back to the current path behind a flag.
Needs: a migration (DB change) approved by the owner, plus a live concurrency test on a non-production copy. Until then the cap stays BEST-EFFORT.

## 2. Currency budget
Problem: `budget_monthly` is only displayed and runs write `estimated_cost: 0`; provider cost is not measured.
Design: (a) record tokens in/out per model call from the provider response into `zoz_pro_agent_runs.metadata`; (b) a price table in code per model with a "free tier" flag; (c) `monthly_budget` in the controls row; (d) `run_next` sums estimated cost for the UTC month and refuses when the budget is reached. Free-tier providers would count as 0 only if the owner confirms the plan.
Needs: knowing the real provider plans (owner), and a decision on whether estimates are acceptable. Until then only the usage cap (runs per month) is enforced.

## 3. Dead-letter alert
Current: in-system `company_task_dead_lettered` event rows and `dead_lettered_today` in `autonomy_status`. Nothing delivers them.
Design: an outbox row per dead-letter (`pending` -> `sent`) plus a reviewer that the owner sees in the existing dashboard. A push (WhatsApp/email) needs a send action, so it needs the owner's explicit approval, a recipient, a rate limit (for example one digest per hour) and a kill switch that this same pause row controls.
Needs: owner approval for any external send. NOT BUILT.
