export function uid(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('X-WiPi', '1')
  if (init.body) headers.set('Content-Type', 'application/json')
  const result = await fetch(path, { ...init, headers, cache: 'no-store' })
  if (!result.ok) {
    if (result.status === 401 && path !== '/api/login') window.dispatchEvent(new Event('expired'))
    const body = await result.json().catch(() => null)
    throw Object.assign(new Error(body?.detail || `Request failed (${result.status})`), {
      status: result.status,
    })
  }
  return result.json()
}
