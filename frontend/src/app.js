const BASE = "/api";

async function handle(res) {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) message = body.error;
    } catch {
      /* ignore parse errors on empty bodies */
    }
    throw new Error(message);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const api = {
  listUrls: () => fetch(`${BASE}/urls`).then(handle),
  addUrl: (payload) =>
    fetch(`${BASE}/urls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then(handle),
  deleteUrl: (id) => fetch(`${BASE}/urls/${id}`, { method: "DELETE" }).then(handle),
  getChecks: (id, limit = 30) => fetch(`${BASE}/urls/${id}/checks?limit=${limit}`).then(handle),
  checkNow: (id) => fetch(`${BASE}/urls/${id}/check-now`, { method: "POST" }).then(handle),
};
