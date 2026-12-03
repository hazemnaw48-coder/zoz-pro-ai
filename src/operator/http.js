// Minimal node:http adapter for local/Preview use. Not mounted in src/server.js.
export function createOperatorHttpHandler(operator) {
  return async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/operator/whatsapp") {
      const r = operator.verifyChallenge(Object.fromEntries(url.searchParams));
      res.writeHead(r.status, { "content-type": "text/plain" }); return res.end(r.body);
    }
    if (req.method === "POST" && url.pathname === "/operator/whatsapp") {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 256_000) { res.writeHead(413); return res.end(); } chunks.push(c); }
      const r = await operator.handleWebhook({ rawBody: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      res.writeHead(r.status, { "content-type": "application/json" }); return res.end(JSON.stringify(r.body));
    }
    res.writeHead(404); res.end();
  };
}
