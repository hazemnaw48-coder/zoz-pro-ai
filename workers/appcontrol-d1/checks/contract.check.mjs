/**
 * Cross-plane contract: the exact bytes the Android forwarder emits, posted to the Worker handler.
 *
 * The payload below is the literal that `NotifEvent.json()` builds for
 * ("com.whatsapp.w4b", 42, 1700000000000L). `NotifEventTest.jsonIsByteForByteTheWorkerContractPayload`
 * asserts the same literal on the Kotlin side, so the two sides cannot drift without one of the two
 * tests failing.
 *
 * This is the answer to "is the Android forwarder talking to the same contract the Worker serves?":
 * the same string is the wire body, and it is posted here through the real router and the real D1
 * schema, with the clock frozen at the instant it was produced so the seven-day freshness window is
 * exact. No phone and no network: the handler is called in process.
 */
import { createHash } from "node:crypto";
import { openDb, counter } from "./d1-shim.mjs";
import { createWorker } from "../src/router.mjs";

const { sqlite, db } = openDb();
const NOW = "2023-11-14T22:13:20.000Z";
const worker = createWorker({ db, now: () => NOW });
const { check, summary } = counter();

const GOLDEN =
  '{"v":1,"event":"posted","package":"com.whatsapp.w4b","postedAt":"2023-11-14T22:13:20Z","key":"102ff6f49e2520c75d8ca90848e42f88"}';

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const post = (path, body, headers = {}) => worker.fetch({ method: "POST", path, body, headers });

// 1. The literal is the one the Kotlin side produces, and its dedupe key is the hash of the three
//    metadata fields, truncated to 32 hex chars.
const parsed = JSON.parse(GOLDEN);
check("golden payload parses", parsed !== null);
check("golden has exactly five fields", Object.keys(parsed).length === 5, JSON.stringify(Object.keys(parsed)));
check(
  "golden key is sha256(package|id|postTime)[0:32]",
  parsed.key === sha256("com.whatsapp.w4b|42|1700000000000").slice(0, 32),
);
check("golden carries no content field", !/"(text|title|from|sender|phone|chat|preview|media|body)"/.test(GOLDEN));

// 2. Both planes enroll on the same database, each with its own code and its own table.
sqlite.prepare("INSERT INTO zoz_pro_notif_enroll_codes (id, code_hash, expires_at, created_at) VALUES (?,?,?,?)")
  .run("cc-1", sha256("CONTRACT"), "2023-11-14T22:20:00.000Z", NOW);
sqlite.prepare("INSERT INTO zoz_pro_device_pairing_challenges (id, owner_id, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)")
  .run("cc-2", "11111111-1111-4111-8111-111111111111", sha256("b".repeat(32)), "2023-11-14T22:20:00.000Z", NOW);

let r = await post("/device/enroll", { code: "contract", device_id: "dev-contract-0000000000000001" });
check("notification plane enrolls the contract device", r.status === 200 && typeof r.body.credential === "string", JSON.stringify(r.body));
const notifHeaders = { "x-zoz-device-credential": r.body.credential };

r = await post("/functions/v1/zoz-pro-device-agent", { action: "pair_exchange", pairing_code: "b".repeat(32), device_name: "contract", app_version: "0.9.10" });
check("device plane pairs on the same D1", r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
const deviceHeaders = { "x-zoz-device-token": r.body.device_token };

// 3. The kill switch gates the golden payload before anything is written.
r = await post("/ingest/appcontrol-notify", GOLDEN, notifHeaders);
check("golden payload is refused while the kill switch is off", r.status === 503 && r.body.error === "kill_switch");
check("nothing was stored", Number(sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_events").get().n) === 0);
sqlite.prepare("INSERT INTO zoz_pro_engine_settings (key, value) VALUES ('notif_ingest_enabled','1')").run();

// 4. The exact bytes the Android forwarder sends are accepted by the Worker handler.
r = await post("/ingest/appcontrol-notify", GOLDEN, notifHeaders);
check("the Android wire body is accepted end to end", r.status === 200 && r.body.duplicate === false, JSON.stringify(r.body));
r = await post("/ingest/appcontrol-notify", GOLDEN, notifHeaders);
check("the same body again is a duplicate", r.status === 200 && r.body.duplicate === true);
check("one row for two deliveries", Number(sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_events").get().n) === 1);

// 5. What landed is metadata only: the stored row and the table itself.
const cols = sqlite.prepare("PRAGMA table_info(zoz_pro_notif_events)").all().map((c) => c.name);
const contentish = cols.filter((c) => /text|body|title|from|sender|preview|media|attach|chat|jid|phone|content/.test(c));
check("the events table has no column that could hold content", contentish.length === 0, contentish.join(","));
const row = sqlite.prepare("SELECT device_id, key, event, package, posted_at FROM zoz_pro_notif_events").get();
check("the stored row is the metadata we sent", row.key === parsed.key && row.package === "com.whatsapp.w4b" && row.event === "posted", JSON.stringify(row));

// 6. The two planes do not open each other's door, on the same path and on each other's path.
r = await post("/ingest/appcontrol-notify", GOLDEN, deviceHeaders);
check("a device token cannot post the notification body", r.status === 401);
r = await post("/functions/v1/zoz-pro-device-agent", GOLDEN, notifHeaders);
check("a notification credential cannot act on the device plane", r.status !== 200, String(r.status));
r = await post("/functions/v1/zoz-pro-device-agent", { action: "heartbeat" }, deviceHeaders);
check("the device plane still works with its own header", r.status === 200 && r.body.ok === true, JSON.stringify(r.body));

// 7. A future client that tried to add content would be refused by the server, not stored.
const withText = GOLDEN.replace('{"v":1,', '{"v":1,"text":"hello",');
r = await post("/ingest/appcontrol-notify", withText, notifHeaders);
check("a content-bearing body is refused", r.status === 400 && r.body.error === "content_field_rejected", JSON.stringify(r.body));
check("still one row after the refused body", Number(sqlite.prepare("SELECT count(*) AS n FROM zoz_pro_notif_events").get().n) === 1);

r = await worker.fetch({ method: "GET", path: "/health" });
check("health reports the switch as on", r.status === 200 && r.body.kill_switch === true);

process.exit(summary() === 0 ? 0 : 1);
