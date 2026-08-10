const BASE = '/api';

function getToken() {
  return localStorage.getItem('wms_token');
}

async function request(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const api = {
  login: (username, password) => request('/auth/login', { method: 'POST', body: { username, password } }),
  getMaterials: () => request('/materials'),
  addMaterial: (name, quantity) => request('/materials', { method: 'POST', body: { name, quantity } }),
  updateMaterial: (id, quantity) => request(`/materials/${id}`, { method: 'PATCH', body: { quantity } }),
  getMolds: () => request('/molds'),
  releaseMold: (id) => request(`/molds/${id}/release`, { method: 'PATCH' }),
  getProducts: () => request('/products'),
  createOrder: (productId, quantity, workerTag) =>
    request('/production/order', { method: 'POST', body: { productId, quantity, workerTag } }),
  getLogs: () => request('/production/logs'),
};

export { getToken };
