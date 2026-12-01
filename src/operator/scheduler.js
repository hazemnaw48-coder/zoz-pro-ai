// ZOZ-owned scheduler: recurring safe jobs, state in store.meta.schedules (durable). Idempotent per slot, so a restart or a
// double tick can never create a duplicate job. Honours the scheduler kill switch. No Instinct dependency.
import { SAFE_KINDS } from "./policy.js";
import { killed } from "./kill.js";

export function createScheduler(store, { tenantId = "zoz-owner" } = {}) {
  const list = () => (store.meta.schedules ??= []);
  return {
    add({ id, kind, text, everyMs, startAt = Date.now() }) {
      if (!/^[\w-]{1,40}$/.test(id) || !SAFE_KINDS.includes(kind) || !(everyMs >= 1000)) throw new Error("invalid_schedule");
      if (list().some((s) => s.id === id)) throw new Error("duplicate_schedule");
      list().push({ id, kind, text: String(text ?? kind).slice(0, 500), everyMs, nextSlot: startAt }); store.touch();
    },
    list: () => list().map((s) => ({ ...s })),
    // Creates at most one job per due slot; returns created job ids. Skips missed slots beyond the latest (no burst).
    tick(now = Date.now()) {
      if (killed.scheduler(store)) return { skipped: "scheduler_killed", created: [] };
      const created = [];
      for (const s of list()) {
        if (s.nextSlot > now) continue;
        const slot = s.nextSlot + Math.floor((now - s.nextSlot) / s.everyMs) * s.everyMs;
        const r = store.create({ tenantId, idempotencyKey: `sched:${s.id}:${slot}`, text: s.text, klass: "safe", kind: s.kind, state: "queued", now });
        if (!r.duplicate) created.push(r.job.id);
        s.nextSlot = slot + s.everyMs;
      }
      if (created.length) store.touch();
      return { created };
    },
  };
}
