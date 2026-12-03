// Owner-controlled local kill switch. State lives in store.meta.kill (durable, exported). Scopes:
// all (every execution), provider:<id>, agent:<job kind>, scheduler, external_comms.
// Read, export and restore never consult this switch: they stay available while anything is killed.
export const KILL_SCOPES = ["all", "provider", "agent", "scheduler", "external_comms"];
const st = (store) => (store.meta.kill ??= { all: false, scheduler: false, externalComms: false, providers: {}, agents: {} });

export function setKill(store, { scope, target = null, on = true }) {
  if (!KILL_SCOPES.includes(scope)) throw new Error("invalid_scope");
  const k = st(store); const v = Boolean(on);
  if (scope === "all") k.all = v;
  else if (scope === "scheduler") k.scheduler = v;
  else if (scope === "external_comms") k.externalComms = v;
  else {
    if (!target || !/^[\w.:-]{1,60}$/.test(String(target))) throw new Error("target_required");
    const m = scope === "provider" ? k.providers : k.agents;
    if (v) m[target] = true; else delete m[target];
  }
  store.event("kill_changed", { scope, target, on: v });
  store.touch();
  return getKill(store);
}
export const getKill = (store) => JSON.parse(JSON.stringify(st(store)));
export const killed = {
  all: (s) => st(s).all,
  execution: (s) => st(s).all,
  provider: (s, id) => st(s).all || Boolean(st(s).providers[id]),
  agent: (s, kind, assignee = null) => st(s).all || Boolean(st(s).agents[kind]) || Boolean(assignee && st(s).agents[assignee]),
  scheduler: (s) => st(s).all || st(s).scheduler,
  externalComms: (s) => st(s).all || st(s).externalComms,
};
