let csrfToken = "";

async function fetchCsrfToken(forceRefresh = false) {
  if (csrfToken && !forceRefresh) return csrfToken;
  const response = await fetch("/api/auth/csrf", {
    credentials: "include",
    cache: "no-store",
  });
  if (response.ok) {
    const data = await response.json();
    csrfToken = data.csrfToken || "";
  } else if (forceRefresh) {
    csrfToken = "";
  }
  return csrfToken;
}

export async function apiFetch(url, options = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const isMutating = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  const headers = new Headers(options.headers || {});

  if (isMutating) {
    const token = await fetchCsrfToken(false);
    if (token) headers.set("X-CSRF-Token", token);
  }

  let response = await fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });

  if (isMutating && response.status === 403) {
    const payload = await response.clone().json().catch(() => null);
    if (payload?.error === "Invalid request token.") {
      const refreshedToken = await fetchCsrfToken(true);
      const retryHeaders = new Headers(options.headers || {});
      if (refreshedToken) retryHeaders.set("X-CSRF-Token", refreshedToken);
      response = await fetch(url, {
        ...options,
        headers: retryHeaders,
        credentials: "include",
      });
    }
  }

  if (url === "/api/auth/logout" && response.ok) {
    csrfToken = "";
  } else if (url === "/api/auth/login" && response.ok) {
    const loginPayload = await response.clone().json().catch(() => null);
    csrfToken = loginPayload?.csrfToken || "";
  }

  return response;
}
