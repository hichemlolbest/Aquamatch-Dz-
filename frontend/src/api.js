import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || `${window.location.protocol}//${window.location.hostname}:8000/api`,
  timeout: 10000,
  headers: { "Content-Type": "application/json" },
});

const GET_TTL_MS = 15_000;
const cache = new Map();
const pending = new Map();

export async function getCached(url) {
  const cached = cache.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (pending.has(url)) return pending.get(url);

  const request = api.get(url).then(({ data }) => {
    cache.set(url, { data, expiresAt: Date.now() + GET_TTL_MS });
    return data;
  }).finally(() => pending.delete(url));

  pending.set(url, request);
  return request;
}

export function invalidateCache() {
  cache.clear();
}

export async function post(url, data) {
  const response = await api.post(url, data);
  invalidateCache();
  return response.data;
}

export async function put(url, data) {
  const response = await api.put(url, data);
  invalidateCache();
  return response.data;
}

export function errorMessage(error) {
  const detail = error.response?.data?.detail;
  if (Array.isArray(detail)) return detail.map((item) => item.msg || JSON.stringify(item)).join("; ");
  return detail || error.message || "Unexpected API error";
}

export default api;
