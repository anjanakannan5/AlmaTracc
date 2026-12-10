let csrfToken = "";

export async function apiFetch(url, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const headers = new Headers(options.headers || {});

  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    if (!csrfToken) {
      const response = await fetch("/api/auth/csrf", { credentials: "include" });
      if (response.ok) {
        const data = await response.json();
        csrfToken = data.csrfToken || "";
      }
    }
    if (csrfToken) headers.set("X-CSRF-Token", csrfToken);
  }

  return fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });
}
