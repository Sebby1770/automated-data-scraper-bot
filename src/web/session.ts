let credential = "";
export function setCredential(value: string) {
  credential = value;
}
export function apiFetch(path: string, init: RequestInit = {}) {
  if (!path.startsWith("/api/")) throw new Error("Invalid dashboard address.");
  const headers = new Headers(init.headers);
  if (credential) headers.set("x-dashboard-secret", credential);
  return fetch(path, { ...init, headers, cache: "no-store", redirect: "error", mode: "same-origin" });
}
export async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await apiFetch(
    path,
    body === undefined
      ? {}
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
  const payload = await response.json();
  if (!response.ok || !payload.ok) throw new Error(payload.error || "Unable to complete this request.");
  return payload.data;
}
