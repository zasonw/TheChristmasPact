export const supabaseUrl = 'https://piycsxltklqtkottkzta.supabase.co';
export const publishableKey = 'sb_publishable_zL3wf2c0LfFIujxnBsL6wA_vXR3IgzI';

export async function request(path, body, token) {
  const headers = { apikey: publishableKey, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;

  const response = await fetch(supabaseUrl + path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Request failed', { cause: response.status });
  return response.json();
}
