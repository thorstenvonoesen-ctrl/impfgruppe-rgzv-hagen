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

export async function saveCheckin({ auth, body, participantId, fetchRequest = fetch }) {
  let response
  try {
    response = await requestCheckin({ auth, body, fetchRequest })
    const result = await response.json()
    if (response.ok && result.participant) return { ok: true, result }
    if (!response.ok && response.status < 500 && response.status !== 409) {
      return { ok: false, status: response.status, result }
    }
  } catch {
    // The write may already have reached the server. Read its status before offering another write.
  }

  try {
    const status = await requestCheckin({
      auth, fetchRequest, readOnly: true,
      body: { action: 'participant-status', participantId, vaccinationDateId: body.vaccinationDateId }
    })
    const { participant } = await status.json()
    if (status.ok && participant?.id === participantId) {
      const expectedCheckin = body.action === 'qr-checkin' ? (body.checkedIn ?? true) : body.checkIn ? true : undefined
      const checkinMatches = expectedCheckin === undefined || participant.checked_in === expectedCheckin
      const paymentMatches = !body.markPaid || participant.payment_status === 'bezahlt'
      if (checkinMatches && paymentMatches) return { ok: true, result: { participant } }
      return { ok: false, result: { participant, error: 'Der aktuelle Status wurde geladen. Bitte prüfen Sie Zahlung und Check-in und führen Sie bei Bedarf die passende Aktion aus.' } }
    }
  } catch {
    // Keep the participant visible when the status cannot be read either.
  }
  return { ok: false, result: { error: 'Speicherstatus unklar. Bitte Teilnehmer erneut prüfen, bevor Sie die Aktion wiederholen.' } }
}
