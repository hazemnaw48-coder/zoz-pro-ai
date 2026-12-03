import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");

const readPublic = (relPath) => readFile(path.join(PUBLIC, relPath));
const readPublicText = async (relPath) => (await readPublic(relPath)).toString("utf8");

function pngDimensions(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buffer.subarray(0, 8).equals(signature), "file is not a PNG");
  assert.equal(buffer.subarray(12, 16).toString("ascii"), "IHDR", "PNG has no IHDR chunk");
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const parseSize = (value) => {
  const [width, height] = value.split("x").map(Number);
  return { width, height };
};

async function loadManifest() {
  return JSON.parse(await readPublicText("manifest.webmanifest"));
}

test("manifest declares installable app metadata", async () => {
  const manifest = await loadManifest();
  assert.equal(manifest.name, "ZOZ Pro Control");
  assert.equal(manifest.short_name, "ZOZ Pro");
  assert.equal(manifest.start_url, "/#control");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.match(manifest.theme_color, /^#[0-9a-fA-F]{6}$/);
  assert.match(manifest.background_color, /^#[0-9a-fA-F]{6}$/);
});

test("manifest icons cover 192 and 512 plus a maskable variant", async () => {
  const manifest = await loadManifest();
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3, "icons array is missing or too small");

  const sizes = new Set(manifest.icons.map((icon) => icon.sizes));
  assert.ok(sizes.has("192x192"), "manifest has no 192x192 icon");
  assert.ok(sizes.has("512x512"), "manifest has no 512x512 icon");

  const purposes = manifest.icons.flatMap((icon) => (icon.purpose ?? "any").split(/\s+/));
  assert.ok(purposes.includes("maskable"), "manifest has no maskable icon");

  for (const icon of manifest.icons) {
    assert.equal(icon.type, "image/png", `${icon.src} is not declared as PNG`);
    assert.ok(icon.src.startsWith("/"), `${icon.src} must be an absolute path`);
    const buffer = await readPublic(icon.src.slice(1));
    const actual = pngDimensions(buffer);
    assert.deepEqual(actual, parseSize(icon.sizes), `${icon.src} dimensions do not match ${icon.sizes}`);
  }
});

test("apple touch icon is present at the documented size", async () => {
  const buffer = await readPublic("icons/apple-touch-icon.png");
  assert.deepEqual(pngDimensions(buffer), { width: 180, height: 180 });
});

test("index.html links the manifest, icons and iOS metadata", async () => {
  const html = await readPublicText("index.html");
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png">/);
  assert.match(html, /<link rel="icon" href="\/icons\/favicon-32\.png"/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<meta name="theme-color" content="#111827">/);
});

test("service worker precaches the offline shell and icons", async () => {
  const sw = await readPublicText("sw.js");
  assert.match(sw, /const CACHE = "zoz-pro-shell-v\d+"/);
  for (const asset of ["/offline.html", "/icons/icon-192.png", "/icons/icon-512.png", "/manifest.webmanifest", "/app.js", "/styles.css"]) {
    assert.ok(sw.includes(`"${asset}"`), `service worker does not precache ${asset}`);
  }
});

test("service worker never intercepts the live API", async () => {
  const sw = await readPublicText("sw.js");
  assert.match(sw, /url\.pathname\.startsWith\("\/api\/"\)\)\s*return;/);
  assert.match(sw, /request\.method !== "GET"/);
});

test("offline fallback page is self-contained", async () => {
  const html = await readPublicText("offline.html");
  assert.match(html, /<html lang="ar">/);
  assert.match(html, /id="retry"/);
  assert.doesNotMatch(html, /<link[^>]+stylesheet/, "offline page must not depend on a cached stylesheet");
  assert.doesNotMatch(html, /<script[^>]+src=/, "offline page must not depend on an external script");
});

test("push notifications stay out of scope", async () => {
  const sw = await readPublicText("sw.js");
  assert.doesNotMatch(sw, /addEventListener\("push"/);
  assert.doesNotMatch(sw, /showNotification/);
});
