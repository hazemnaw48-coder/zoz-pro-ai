// LOCAL budget ledger per provider/tool. Counts only calls made through this process's provider layer.
// IT DOES NOT PREVENT EXTERNAL CHARGES: a provider's own billing, a key used elsewhere, or a call made outside this
// layer is invisible here. Payment cap defaults to 0 cents: any call declaring a cost is refused unless the owner raises it.
// Day boundary is UTC. State in store.meta.budget (durable, exported).
export const DEFAULT_LIMITS = { callsPerDay: 500, unitsPerDay: Infinity, paymentCentsPerDay: 0, alertAt: 0.8 };
const day = (now) => new Date(now).toISOString().slice(0, 10);
const num = (x) => (x === Infinity ? "inf" : x);

export function createBudget(store, { clock = () => Date.now(), defaults = DEFAULT_LIMITS } = {}) {
  const root = () => (store.meta.budget ??= { limits: {}, usage: {} });
  const limitsFor = (id) => (({ ...defaults, ...Object.fromEntries(Object.entries(root().limits[id] ?? {}).filter(([, v]) => v !== null)) }));
  function usageFor(id, now) {
    const u = (root().usage[id] ??= { day: day(now), calls: 0, units: 0, paymentCents: 0, alerted: false, stopped: false });
    if (u.day !== day(now)) Object.assign(u, { day: day(now), calls: 0, units: 0, paymentCents: 0, alerted: false, stopped: false });
    return u;
  }
  return {
    setLimits(id, lim) { root().limits[id] = { ...(root().limits[id] ?? {}), ...lim }; store.event("budget_limits_set", { id }); store.touch(); },
    // Reserve one call before invoking. {ok:false, reason} = refused; the caller must not invoke.
    reserve(id, { units = 0, paymentCents = 0 } = {}) {
      const now = clock(), L = limitsFor(id), u = usageFor(id, now);
      if (paymentCents > 0 && u.paymentCents + paymentCents > L.paymentCentsPerDay) { store.event("budget_refused", { id, reason: "payment_cap" }); return { ok: false, reason: "payment_cap_zero_or_exceeded" }; }
      if (u.stopped || u.calls + 1 > L.callsPerDay || u.units + units > L.unitsPerDay) {
        if (!u.stopped) { u.stopped = true; store.event("budget_stop", { id, calls: u.calls, limit: num(L.callsPerDay) }); }
        store.touch(); return { ok: false, reason: "budget_exhausted" };
      }
      u.calls += 1; u.units += units; u.paymentCents += paymentCents;
      if (!u.alerted && L.callsPerDay !== Infinity && u.calls >= Math.ceil(L.callsPerDay * L.alertAt)) { u.alerted = true; store.event("budget_alert", { id, calls: u.calls, limit: L.callsPerDay }); }
      if (u.calls >= L.callsPerDay) { u.stopped = true; store.event("budget_stop", { id, calls: u.calls, limit: L.callsPerDay }); }   // auto-stop AT the limit
      store.touch();
      return { ok: true, remaining: L.callsPerDay === Infinity ? null : L.callsPerDay - u.calls };
    },
    snapshot() { const r = root(), now = clock(); return Object.fromEntries(Object.keys({ ...r.limits, ...r.usage }).map((id) => [id, { limits: Object.fromEntries(Object.entries(limitsFor(id)).map(([k, v]) => [k, num(v)])), usage: { ...usageFor(id, now) } }])); },
  };
}
