const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.API_KEY || "relay_demo_key";
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "relay_webhook_secret";
const PUBLIC_DIR = path.join(__dirname, "public");

const state = {
  events: [],
  ordersByIdempotencyKey: new Map(),
};

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function validateOrder(body) {
  const errors = [];
  if (!body.external_order_id) errors.push("external_order_id is required");
  if (!body.customer?.email) errors.push("customer.email is required");
  if (!Array.isArray(body.items) || body.items.length === 0) {
    errors.push("items must contain at least one item");
  }
  if (body.items?.some((item) => !item.sku || !Number.isInteger(item.quantity) || item.quantity < 1)) {
    errors.push("each item requires a sku and positive integer quantity");
  }
  return errors;
}

function transformOrder(body) {
  return {
    merchantReference: body.external_order_id,
    recipient: {
      emailAddress: body.customer.email,
      displayName: body.customer.name || "Guest",
    },
    lineItems: body.items.map((item) => ({
      productCode: item.sku,
      units: item.quantity,
    })),
    priority: body.priority || "standard",
  };
}

function addEvent(type, status, data) {
  const event = {
    id: crypto.randomUUID(),
    type,
    status,
    created_at: new Date().toISOString(),
    attempts: 1,
    ...data,
  };
  state.events.unshift(event);
  return event;
}

function deliver(event) {
  const shouldFail = event.input.simulate_failure === true && event.attempts < 2;
  event.status = shouldFail ? "failed" : "delivered";
  event.updated_at = new Date().toISOString();
  event.provider_response = shouldFail
    ? { status: 503, message: "Fulfillment provider temporarily unavailable" }
    : { status: 202, fulfillment_id: `ful_${event.id.slice(0, 8)}` };
  return event;
}

function stats() {
  const total = state.events.length;
  const delivered = state.events.filter((event) => event.status === "delivered").length;
  const failed = state.events.filter((event) => event.status === "failed").length;
  return {
    total,
    delivered,
    failed,
    success_rate: total ? Math.round((delivered / total) * 1000) / 10 : 100,
  };
}

function requireApiKey(req, res) {
  if (req.headers["x-api-key"] !== API_KEY) {
    json(res, 401, { error: "unauthorized", message: "Provide a valid x-api-key header" });
    return false;
  }
  return true;
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/v1/events") {
    return json(res, 200, { data: state.events, stats: stats() });
  }

  if (req.method === "POST" && url.pathname === "/api/v1/orders") {
    if (!requireApiKey(req, res)) return;
    const idempotencyKey = req.headers["idempotency-key"];
    if (!idempotencyKey) {
      return json(res, 400, { error: "missing_idempotency_key", message: "Provide an idempotency-key header" });
    }
    if (state.ordersByIdempotencyKey.has(idempotencyKey)) {
      return json(res, 200, state.ordersByIdempotencyKey.get(idempotencyKey), { "x-idempotent-replay": "true" });
    }

    const body = await readBody(req);
    const errors = validateOrder(body);
    if (errors.length) return json(res, 422, { error: "validation_failed", details: errors });

    const event = addEvent("order.created", "processing", {
      idempotency_key: idempotencyKey,
      external_order_id: body.external_order_id,
      input: body,
      transformed: transformOrder(body),
    });
    deliver(event);
    const response = { data: event };
    state.ordersByIdempotencyKey.set(idempotencyKey, response);
    return json(res, event.status === "delivered" ? 202 : 503, response);
  }

  const retryMatch = url.pathname.match(/^\/api\/v1\/events\/([^/]+)\/retry$/);
  if (req.method === "POST" && retryMatch) {
    const event = state.events.find((item) => item.id === retryMatch[1]);
    if (!event) return json(res, 404, { error: "not_found" });
    event.attempts += 1;
    deliver(event);
    return json(res, 200, { data: event });
  }

  if (req.method === "POST" && url.pathname === "/api/v1/webhooks/fulfillment") {
    const rawBody = await new Promise((resolve) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => resolve(body));
    });
    const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
    if (req.headers["x-relay-signature"] !== expected) {
      return json(res, 401, { error: "invalid_signature" });
    }
    const body = JSON.parse(rawBody);
    addEvent("fulfillment.updated", "received", {
      external_order_id: body.external_order_id,
      input: body,
      transformed: body,
    });
    return json(res, 202, { received: true });
  }

  return json(res, 404, { error: "not_found" });
}

function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "forbidden" });
  fs.readFile(filePath, (error, file) => {
    if (error) return json(res, 404, { error: "not_found" });
    const extension = path.extname(filePath);
    const contentTypes = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
    res.writeHead(200, { "content-type": contentTypes[extension] || "application/octet-stream" });
    res.end(file);
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
      return serveStatic(req, res, url);
    } catch (error) {
      return json(res, error.message === "Invalid JSON" ? 400 : 500, {
        error: "request_failed",
        message: error.message,
      });
    }
  });
}

if (require.main === module) {
  createServer().listen(PORT, () => {
    console.log(`Relay control center running at http://localhost:${PORT}`);
  });
}

module.exports = { createServer, state, API_KEY, WEBHOOK_SECRET };
