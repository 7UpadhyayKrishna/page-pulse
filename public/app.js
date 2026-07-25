const form = document.getElementById("audit-form");
const input = document.getElementById("url-input");
const submitBtn = document.getElementById("submit-btn");
const statusLine = document.getElementById("status-line");
const resultSection = document.getElementById("result");
const resultMeta = document.getElementById("result-meta");
const summary = document.getElementById("summary");
const rawJson = document.getElementById("raw-json");

function setStatus(message, isError = false) {
  statusLine.textContent = message;
  statusLine.classList.toggle("is-error", isError);
}

function row(label, value) {
  const dt = document.createElement("dt");
  dt.textContent = label;
  const dd = document.createElement("dd");
  dd.textContent = value ?? "—";
  summary.append(dt, dd);
}

function renderSuccess(payload) {
  const { data, meta } = payload;
  resultSection.hidden = false;
  resultMeta.textContent = `request ${meta.requestId} · ${meta.cached ? "cache hit" : "fresh"} · ${meta.tookMs}ms`;
  summary.replaceChildren();
  row("Status", String(data.statusCode));
  row("Final URL", data.finalUrl);
  row("TTFB", `${data.timings.ttfbMs} ms`);
  row("Total fetch", `${data.timings.totalMs} ms`);
  row("Title", data.seo.title);
  row("Description", data.seo.description);
  row("H1 count", String(data.seo.h1Count));
  row("Links", `${data.links.internal} internal / ${data.links.external} external`);
  rawJson.textContent = JSON.stringify(payload, null, 2);
}

function renderError(payload) {
  resultSection.hidden = false;
  resultMeta.textContent = payload?.meta?.requestId
    ? `request ${payload.meta.requestId}`
    : "";
  summary.replaceChildren();
  row("Error", payload?.error?.code ?? "ERROR");
  row("Message", payload?.error?.message ?? "Request failed");
  rawJson.textContent = JSON.stringify(payload, null, 2);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const url = input.value.trim();
  if (!url) return;

  submitBtn.disabled = true;
  setStatus("Auditing…");
  resultSection.hidden = true;

  try {
    const res = await fetch("/api/audit", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ url }),
    });
    const payload = await res.json();
    if (!res.ok || !payload.success) {
      setStatus(payload?.error?.message ?? `Request failed (${res.status})`, true);
      renderError(payload);
      return;
    }
    setStatus(payload.meta.cached ? "Served from cache." : "Audit complete.");
    renderSuccess(payload);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Network error", true);
  } finally {
    submitBtn.disabled = false;
  }
});
