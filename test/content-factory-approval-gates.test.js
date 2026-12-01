import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createStateStore } from "../src/store.js";

/**
 * Route-level coverage for the Content Factory publishing gates.
 *
 * These tests exercise the full chain in src/server.js:
 *   draft -> pending external_send approval -> owner approve -> submit -> provider queued -> status readback.
 * The Upload-Post provider is replaced with an in-process mock so that no network
 * request and no real publication can happen while the gates are being verified.
 */
test("content factory publication gates hold end to end", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "zoz-pro-factory-gates-"));
  process.env.ZOZ_DATA_DIR = dir;
  process.env.ZOZ_CONTROL_TOKEN = "test-control-token";
  process.env.ZOZ_CONTENT_STUDIO_URL = "https://studio.example.com";
  process.env.UPLOAD_POST_API_KEY = "private-upload-key";
  process.env.UPLOAD_POST_PROFILE = "ZozAI";
  process.env.ZOZ_PRO_PUBLISHING_ENABLED = "true";

  const realFetch = globalThis.fetch;
  const providerCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.startsWith("https://api.upload-post.com/api/uploadposts/me")) {
      providerCalls.push("verify");
      return new Response(JSON.stringify({ success: true, email: "owner@example.com", plan: "pro" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (target.startsWith("https://api.upload-post.com/api/uploadposts/status")) {
      providerCalls.push("status");
      return new Response(JSON.stringify({
        success: true,
        status: "completed",
        results: [{ platform: "youtube", success: true, url: "https://www.youtube.com/watch?v=verified123" }],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.startsWith("https://api.upload-post.com/api/upload")) {
      providerCalls.push("upload");
      return new Response(JSON.stringify({ success: true, request_id: "up-request-1", status: "queued" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(url, init);
  };

  const { server } = await import("../src/server.js");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const headers = { "content-type": "application/json", authorization: "Bearer test-control-token" };
  const draftBody = (overrides = {}) => ({
    taskId: "ZP-001",
    jobId: "render_gate_test_1",
    title: "كيف شُيّدت الأهرامات المصرية؟",
    description: "وثائقي قصير عن بناء الأهرامات.",
    hashtags: ["الأهرامات", "#مصر_القديمة"],
    ...overrides,
  });

  try {
    await t.test("a task that is not ready cannot request a publication", async () => {
      const created = await fetch(base + "/api/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "ZP-900", title: "Planned task with no render" }),
      });
      assert.equal(created.status, 201);
      assert.equal((await created.json()).status, "planned");

      const response = await fetch(base + "/api/content-factory/publications", {
        method: "POST",
        headers,
        body: JSON.stringify(draftBody({ taskId: "ZP-900" })),
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, "task_not_ready_for_publication");
    });

    let publicationId;
    let approvalId;

    await t.test("a draft creates a pending external_send approval and sends nothing", async () => {
      const response = await fetch(base + "/api/content-factory/publications", {
        method: "POST",
        headers,
        body: JSON.stringify(draftBody()),
      });
      assert.equal(response.status, 201);
      const body = await response.json();
      publicationId = body.publication.id;
      approvalId = body.approval.id;
      assert.equal(body.publication.status, "awaiting_approval");
      assert.equal(body.approval.actionType, "external_send");
      assert.equal(body.approval.status, "pending");
      assert.equal(body.approval.publicationId, publicationId);
      assert.equal(body.publication.sourceUrl, "https://studio.example.com/outputs/render_gate_test_1/video.mp4");
      assert.equal(body.publication.privacyStatus, "unlisted");
      assert.deepEqual(body.publication.hashtags, ["الأهرامات", "مصر_القديمة"]);
      assert.equal(providerCalls.length, 0);
      assert.equal(JSON.stringify(body).includes("private-upload-key"), false);
    });

    await t.test("the same task and render cannot be drafted twice", async () => {
      const response = await fetch(base + "/api/content-factory/publications", {
        method: "POST",
        headers,
        body: JSON.stringify(draftBody()),
      });
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.equal(body.error, "publication_already_exists");
      assert.equal(body.publication.id, publicationId);
    });

    await t.test("submission is refused while the owner approval is still pending", async () => {
      const response = await fetch(base + "/api/content-factory/publications/" + encodeURIComponent(publicationId) + "/submit", {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, "owner_approval_required");
      assert.equal(providerCalls.length, 0);
    });

    await t.test("an unknown publication is a 404 and never reaches the provider", async () => {
      const response = await fetch(base + "/api/content-factory/publications/PUB-does-not-exist/submit", {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(response.status, 404);
      assert.equal(providerCalls.length, 0);
    });

    await t.test("owner approval moves the publication to approved without sending", async () => {
      const response = await fetch(base + "/api/approvals/" + encodeURIComponent(approvalId) + "/approve", {
        method: "POST",
        headers,
        body: JSON.stringify({ decidedBy: "Owner" }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).status, "approved");
      const stored = await createStateStore(path.join(dir, "zoz-pro-state.json")).load();
      assert.equal(stored.publications[0].status, "approved");
      assert.equal(providerCalls.length, 0);
    });

    await t.test("an approved submission is queued, then a second submit is refused", async () => {
      const first = await fetch(base + "/api/content-factory/publications/" + encodeURIComponent(publicationId) + "/submit", {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(first.status, 202);
      const firstBody = await first.json();
      assert.equal(firstBody.publication.status, "queued");
      assert.equal(firstBody.publication.providerRequestId, "up-request-1");
      assert.equal(firstBody.publication.postUrl, null);
      assert.deepEqual(providerCalls, ["verify", "upload"]);

      const second = await fetch(base + "/api/content-factory/publications/" + encodeURIComponent(publicationId) + "/submit", {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(second.status, 409);
      assert.equal((await second.json()).error, "publication_already_submitted");
      assert.deepEqual(providerCalls, ["verify", "upload"]);
    });

    await t.test("status readback is what finally proves the YouTube URL", async () => {
      const response = await fetch(base + "/api/content-factory/publications/" + encodeURIComponent(publicationId), { headers });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.publication.status, "published");
      assert.equal(body.publication.postUrl, "https://www.youtube.com/watch?v=verified123");
      assert.deepEqual(providerCalls, ["verify", "upload", "status"]);
    });

    await t.test("a rejected approval keeps the publication unsendable", async () => {
      const draft = await fetch(base + "/api/content-factory/publications", {
        method: "POST",
        headers,
        body: JSON.stringify(draftBody({ jobId: "render_gate_test_2" })),
      });
      assert.equal(draft.status, 201);
      const draftBodyJson = await draft.json();
      const rejectedId = draftBodyJson.publication.id;
      const rejectedApproval = draftBodyJson.approval.id;

      const reject = await fetch(base + "/api/approvals/" + encodeURIComponent(rejectedApproval) + "/reject", {
        method: "POST",
        headers,
        body: JSON.stringify({ decidedBy: "Owner", reason: "Not this render." }),
      });
      assert.equal(reject.status, 200);

      const stored = await createStateStore(path.join(dir, "zoz-pro-state.json")).load();
      const rejected = stored.publications.find((item) => item.id === rejectedId);
      assert.equal(rejected.status, "rejected");

      const submit = await fetch(base + "/api/content-factory/publications/" + encodeURIComponent(rejectedId) + "/submit", {
        method: "POST",
        headers,
        body: "{}",
      });
      assert.equal(submit.status, 409);
      assert.equal((await submit.json()).error, "owner_approval_required");
      assert.deepEqual(providerCalls, ["verify", "upload", "status"]);
    });
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
    delete process.env.ZOZ_DATA_DIR;
    delete process.env.ZOZ_CONTROL_TOKEN;
    delete process.env.ZOZ_CONTENT_STUDIO_URL;
    delete process.env.UPLOAD_POST_API_KEY;
    delete process.env.UPLOAD_POST_PROFILE;
    delete process.env.ZOZ_PRO_PUBLISHING_ENABLED;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
