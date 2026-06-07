const eventsBody = document.querySelector("#events");
const empty = document.querySelector("#empty");
const details = document.querySelector("#details");
const payload = document.querySelector("#payload");
const toast = document.querySelector("#toast");
let selectedEvent;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  setTimeout(() => toast.classList.remove("show"), 2200);
}

function render({ data, stats }) {
  document.querySelector("#total").textContent = stats.total;
  document.querySelector("#delivered").textContent = stats.delivered;
  document.querySelector("#failed").textContent = stats.failed;
  document.querySelector("#rate").textContent = `${stats.success_rate}%`;
  empty.hidden = data.length > 0;
  eventsBody.innerHTML = data.map((event) => `
    <tr data-id="${event.id}">
      <td><span class="status ${event.status}">${event.status}</span></td>
      <td><strong>${event.type}</strong></td>
      <td>${event.external_order_id || "—"}</td>
      <td>${event.attempts}</td>
      <td>${new Date(event.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
      <td>${event.status === "failed" ? `<button class="retry" data-retry="${event.id}">Retry</button>` : "›"}</td>
    </tr>`).join("");
  window.currentEvents = data;
}

async function refresh() {
  const response = await fetch("/api/v1/events");
  render(await response.json());
}

async function sendOrder(simulateFailure = false) {
  const orderNumber = Math.floor(Math.random() * 90000 + 10000);
  const response = await fetch("/api/v1/orders", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "relay_demo_key", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      external_order_id: `SHOP-${orderNumber}`,
      customer: { name: "Jordan Lee", email: "jordan@example.com" },
      items: [{ sku: "WIDGET-PRO", quantity: 2 }],
      priority: "express",
      simulate_failure: simulateFailure,
    }),
  });
  await refresh();
  showToast(response.ok ? "Order delivered downstream" : "Provider outage captured for retry");
}

function showDetails(event, tab = "input") {
  selectedEvent = event;
  document.querySelector("#detail-title").textContent = event.external_order_id || event.type;
  document.querySelectorAll(".tabs button").forEach((button) => button.classList.toggle("active", button.dataset.tab === tab));
  const values = { input: event.input, transformed: event.transformed, response: event.provider_response };
  payload.textContent = JSON.stringify(values[tab] || { message: "No payload available" }, null, 2);
  if (!details.open) details.showModal();
}

eventsBody.addEventListener("click", async (event) => {
  const retryId = event.target.dataset.retry;
  if (retryId) {
    event.stopPropagation();
    await fetch(`/api/v1/events/${retryId}/retry`, { method: "POST" });
    await refresh();
    return showToast("Request replayed successfully");
  }
  const row = event.target.closest("tr");
  if (row) showDetails(window.currentEvents.find((item) => item.id === row.dataset.id));
});

document.querySelector("#send-order").addEventListener("click", () => sendOrder(false));
document.querySelector("#send-failure").addEventListener("click", () => sendOrder(true));
document.querySelector("#refresh").addEventListener("click", refresh);
document.querySelector("#close").addEventListener("click", () => details.close());
document.querySelectorAll(".tabs button").forEach((button) => button.addEventListener("click", () => showDetails(selectedEvent, button.dataset.tab)));
refresh();
