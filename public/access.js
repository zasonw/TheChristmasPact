export async function api(role, op, data = {}) {
  const res = await fetch('/api/' + role + '/' + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error('Access unavailable', { cause: res.status });
  return res.json();
}
export async function exchange(role) {
  const key = new URLSearchParams(location.hash.slice(1)).get('key');
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (key !== null) await api(role, 'exchange', { key });
}
addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
