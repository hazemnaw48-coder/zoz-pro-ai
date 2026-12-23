# Agent Product Factory (independent track)

Owner directive 2026-12-03 03:18: an independent track that turns agents into reusable, versioned, distributable
products for customers. It is NOT the Android app factory (zoz-factory-build / zoz-app-factory-intake) and NOT
zoz_pro_company_agents; nothing here touches them.

Shipped in this branch only: `src/agent-product-factory.js` (domain logic), `test/agent-product-factory.test.js`
(proof), `supabase/migrations/20261203010000_zoz_agent_product_factory.sql` (schema, NOT applied anywhere), this doc.
No deploy, no Production schema, no edge function, no customer traffic.

Coverage of the required areas:
1. Product definition and template: `defineProduct` + `validateTemplate` (name/slug rules, template validation).
2. Skills/tools/scopes: the template declares them; scopes are a required closed allow-list.
3. Memory and customer data isolation: every install gets a unique `namespace`; all memory keys are namespaced; the
   migration adds a trigger that rejects any memory row whose namespace is not the install's own. There is no
   cross-install read API.
4. Setup and delivery: `installProduct` creates a customer's running copy from a PUBLISHED version only, with the
   version's limits snapshotted at install time.
5. Tests and evaluation: `recordEval` stores suite results per version; `transitionVersion` refuses `published`
   until an eval with zero failures exists for that version.
6. Versions and updates: semver, draft -> review -> approved -> published -> retired; publishing a new version
   retires the previous published one.
7. Usage and cost limits: `recordUsage` enforces per-install per-day call caps and a cost cap that defaults to 0
   (any declared cost is refused).
8. Approval permissions: sensitive actions (spend, external_send, data_export, delete_data) run only after a
   matching approved decision; `mayRunSensitive` is the gate.
9. Audit log: `FactoryStore.log` appends every mutation; the migration grants select+insert only on the audit table
   (no update/delete), making it append-only at the database level too.

Labels: module behaviour VERIFIED by node --test (6 suites, local + CI). Schema NOT TESTED against a live Postgres
(file only, by directive). Delivery to customers NOT TESTED (no function, no deploy).
