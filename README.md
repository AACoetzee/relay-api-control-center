# Relay API Control Center

Relay is a full-stack API integration demo built for an API Solutions Engineer interview. It shows how a partner order moves through authentication, validation, idempotency, payload transformation, downstream delivery, failure handling, observability, and replay.

It uses only the Node.js standard library, so there are no dependencies to install.

## Run it

```bash
node server.js
```

Open [http://localhost:3000](http://localhost:3000).

Run the tests:

```bash
node --test
```

## Live interview demo

1. Click **Send test order** and explain the boundary between the partner contract and fulfillment-provider contract.
2. Open the request and compare **Partner input** with **Transformed payload**.
3. Click **Simulate outage** to capture a downstream `503` without losing the original request.
4. Click **Retry** to replay it successfully and show the updated delivery metrics.
5. Use the curl examples below to demonstrate validation and idempotency.

## API examples

Create an order:

```bash
curl -i http://localhost:3000/api/v1/orders \
  -H 'content-type: application/json' \
  -H 'x-api-key: relay_demo_key' \
  -H 'idempotency-key: interview-demo-1' \
  -d '{
    "external_order_id": "SHOP-2048",
    "customer": {"name": "Jordan Lee", "email": "jordan@example.com"},
    "items": [{"sku": "WIDGET-PRO", "quantity": 2}],
    "priority": "express"
  }'
```

Send the same request again with the same idempotency key. Relay returns the original response and adds `x-idempotent-replay: true`.

Trigger a validation error:

```bash
curl -i http://localhost:3000/api/v1/orders \
  -H 'content-type: application/json' \
  -H 'x-api-key: relay_demo_key' \
  -H 'idempotency-key: invalid-demo' \
  -d '{"items":[]}'
```

## Architecture

```mermaid
flowchart LR
  Partner[Partner system] -->|API key + idempotency key| Relay[Relay integration API]
  Relay --> Validate[Validate and transform]
  Validate --> Provider[Mock fulfillment provider]
  Provider -->|202 or 503| Relay
  Relay --> Dashboard[Operations dashboard]
  Dashboard -->|Replay failed request| Relay
  Provider -->|Signed webhook| Relay
```

## Good interview discussion points

- **Why idempotency?** Partners retry when networks fail. Without an idempotency key, one logical order can create several fulfillments.
- **Why preserve input and transformed payloads?** It makes mapping problems debuggable without asking a partner to reproduce them.
- **Why return `422` vs `400`?** The JSON can be syntactically valid while violating the order contract.
- **What would production need?** Durable storage, encrypted secrets, OAuth or scoped keys, a queue and dead-letter queue, exponential backoff with jitter, rate limiting, distributed tracing, PII retention controls, and role-based dashboard access.
- **How would this scale?** Acknowledge accepted requests quickly, place normalized events on a queue, process asynchronously, and make consumers idempotent.

## Current intentional tradeoffs

This demo stores events in memory and simulates the downstream provider. Those constraints keep the interview demo easy to run while leaving clear production-hardening topics to discuss.
