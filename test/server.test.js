const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer, state, API_KEY } = require("../server");

let server;
let baseUrl;

test.before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.beforeEach(() => {
  state.events.length = 0;
  state.ordersByIdempotencyKey.clear();
});

test.after(() => new Promise((resolve) => server.close(resolve)));

function createOrder(overrides = {}) {
  return {
    external_order_id: "SHOP-1001",
    customer: { name: "Jordan Lee", email: "jordan@example.com" },
    items: [{ sku: "WIDGET-PRO", quantity: 2 }],
    ...overrides,
  };
}

function sendOrder(body, key = "test-key") {
  return fetch(`${baseUrl}/api/v1/orders`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "idempotency-key": key,
    },
    body: JSON.stringify(body),
  });
}

test("rejects requests without an API key", async () => {
  const response = await fetch(`${baseUrl}/api/v1/orders`, { method: "POST" });
  assert.equal(response.status, 401);
});

test("validates and transforms a partner order", async () => {
  const response = await sendOrder(createOrder());
  const body = await response.json();
  assert.equal(response.status, 202);
  assert.equal(body.data.status, "delivered");
  assert.equal(body.data.transformed.merchantReference, "SHOP-1001");
  assert.deepEqual(body.data.transformed.lineItems, [{ productCode: "WIDGET-PRO", units: 2 }]);
});

test("returns validation details for an invalid order", async () => {
  const response = await sendOrder({ customer: {}, items: [] });
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.error, "validation_failed");
  assert.equal(body.details.length, 3);
});

test("replays an idempotent request without creating a duplicate", async () => {
  const first = await sendOrder(createOrder(), "same-key");
  const second = await sendOrder(createOrder(), "same-key");
  assert.equal(first.status, 202);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-idempotent-replay"), "true");
  assert.equal(state.events.length, 1);
});

test("captures a provider failure and retries successfully", async () => {
  const failedResponse = await sendOrder(createOrder({ simulate_failure: true }));
  const failedBody = await failedResponse.json();
  assert.equal(failedResponse.status, 503);
  assert.equal(failedBody.data.status, "failed");

  const retryResponse = await fetch(`${baseUrl}/api/v1/events/${failedBody.data.id}/retry`, { method: "POST" });
  const retryBody = await retryResponse.json();
  assert.equal(retryResponse.status, 200);
  assert.equal(retryBody.data.status, "delivered");
  assert.equal(retryBody.data.attempts, 2);
});
