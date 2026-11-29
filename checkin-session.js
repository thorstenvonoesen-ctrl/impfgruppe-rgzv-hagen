import { parseCheckinToken } from './checkin-links.js'

export async function previewCheckin(options) {
  const { body } = options
  const token = parseCheckinToken(body.token)
  if (!token || !['qr-preview', 'qr-resolve'].includes(body.action)) throw new Error('Ungültige Check-in-Vorschau.')
  return requestCheckin({ ...options, body: { ...body, token }, readOnly: true })
}

export async function requestCheckin({ auth, body, signal, fetchRequest = fetch, readOnly = false }) {
  const send = session => fetchRequest('/api/checkin', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify(body)
  })
  // For writes, renew only when the API explicitly rejected authentication before any write.
  const rejectedSession = response => response?.status === 401 &&
    (readOnly || response.headers?.get('X-Checkin-Auth') === 'rejected')
  const { data: { session } } = await auth.getSession()
  let response = session ? await send(session) : null
  if (!response || rejectedSession(response)) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const refreshed = await auth.refreshSession()
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (!refreshed.error && refreshed.data?.session) response = await send(refreshed.data.session)
    if (!response || rejectedSession(response)) {
      throw new Error('Die Anmeldung konnte nicht erneuert werden. Bitte versuchen Sie es erneut. Falls der Fehler bleibt, laden Sie die Seite neu und melden Sie sich an.')
    }
  }
  return response
}
