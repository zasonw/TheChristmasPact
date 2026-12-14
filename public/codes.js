// Display only. Session-scoped credentials continue to authorize all actions.
export function code(n) {
  return 'P' + String(n).padStart(2, '0');
}

export function parseCode(value) {
  const match = /^p?(\d{1,3})$/i.exec(value.trim());
  const n = Number(match?.[1]);
  return n >= 1 && n <= 200 ? n : null;
}
