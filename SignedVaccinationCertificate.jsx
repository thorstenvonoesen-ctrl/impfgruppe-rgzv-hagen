import React, { useEffect, useRef, useState } from 'react'
import { supabase } from './supabase.js'

const statusLabels = {
  ready: 'Offen',
  no_email: 'Keine gültige E-Mail-Adresse',
  sent: 'An Mailserver übergeben',
  rejected: 'Versand fehlgeschlagen',
  pending_confirmation: 'Versand nicht bestätigt'
}

const canSend = recipient => recipient.email && ['ready', 'rejected'].includes(recipient.status)

async function certificateRequest(appointmentId, action, payload) {
  const { data: { session } } = await supabase.auth.getSession()
  const response = await fetch('/api/admin-signed-certificate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`
    },
    body: JSON.stringify({ vaccinationDateId: appointmentId, action, ...payload })
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Die Anfrage für die Sammelimpfbescheinigung ist fehlgeschlagen.')
  return result
}

export default function SignedVaccinationCertificate({ appointment, dateLabel, onClose }) {
  const [status, setStatus] = useState(null)
  const [excluded, setExcluded] = useState(new Set())
  const [file, setFile] = useState(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [storedUrl, setStoredUrl] = useState('')
  const [busy, setBusy] = useState(true)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const request = (action, payload) => certificateRequest(appointment.id, action, payload)

  useEffect(() => {
    let active = true
    certificateRequest(appointment.id, 'status')
      .then(result => { if (active) setStatus(result) })
      .catch(error => { if (active) setError(error.message) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [appointment.id])

  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => () => {
    if (storedUrl) URL.revokeObjectURL(storedUrl)
  }, [storedUrl])

  async function run(task) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    setProgress('')
    try {
      await task()
    } catch (error) {
      setError(error.message)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const refresh = async () => setStatus(await request('status'))
  const selected = (status?.recipients || []).filter(recipient => canSend(recipient) && !excluded.has(recipient.id))

  function upload() {
    const reader = new FileReader()
    return run(async () => {
      const base64 = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(new Error('Die Datei konnte nicht gelesen werden.'))
        reader.readAsDataURL(file)
      })
      await request('upload', { pdfBase64: base64 })
      await refresh()
      setFile(null)
    })
  }

  function send() {
    if (!window.confirm(`Die hinterlegte PDF jetzt an ${selected.length} ausgewählte Teilnehmende versenden?`)) return
    return run(async () => {
      let sent = 0
      try {
        for (const recipient of selected) {
          setProgress(`Versand ${sent + 1} von ${selected.length} …`)
          await request('send', { participantId: recipient.id, confirmedEmail: recipient.email })
          sent++
        }
      } finally {
        setProgress(`${sent} von ${selected.length} E-Mails an den Mailserver übergeben.`)
        await refresh()
      }
    })
  }

  return (
    <div className="modal">
      <section className="modal-card vet-send-modal" role="dialog" aria-modal="true" aria-labelledby="signed-certificate-title">
        <h2 id="signed-certificate-title">Unterschriebene Sammelimpfbescheinigung</h2>
        <p>Impftermin am <strong>{dateLabel}</strong></p>
        {error && <p role="alert">{error}</p>}
        {progress && <p role="status">{progress}</p>}
        {status && !status.uploadedAt && !appointment.archived && <>
          <label>
            Unterschriebene PDF auswählen (max. 3 MB)
            <input type="file" accept=".pdf,application/pdf" disabled={busy} onChange={event => {
              const nextFile = event.target.files?.[0]
              setFile(null)
              setError('')
              if (!nextFile) return
              if (nextFile.size > 3 * 1024 * 1024 || !/\.pdf$/i.test(nextFile.name)) {
                setError('Bitte eine PDF mit höchstens 3 MB auswählen.')
                return
              }
              setFile(nextFile)
            }} />
          </label>
          {file && <p><a href={previewUrl} target="_blank" rel="noreferrer">Ausgewählte PDF ansehen</a></p>}
          <button type="button" className="small" disabled={!file || busy} onClick={upload}>PDF verbindlich hinterlegen</button>
        </>}
        {status?.uploadedAt && <p>
          PDF hinterlegt am {new Date(status.uploadedAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}.{' '}
          {storedUrl
            ? <a href={storedUrl} target="_blank" rel="noreferrer">Hinterlegte PDF ansehen</a>
            : <button type="button" className="small" disabled={busy} onClick={() => run(async () => {
              const { pdfBase64 } = await request('download')
              const bytes = Uint8Array.from(atob(pdfBase64), character => character.charCodeAt(0))
              setStoredUrl(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })))
            })}>Hinterlegte PDF laden</button>}
        </p>}
        {status && <>
          <h3>Eingecheckte Teilnehmende ({status.recipients.length})</h3>
          {status.recipients.length === 0 && <p>Für diesen Termin gibt es keine eingecheckten Teilnehmenden.</p>}
          <ul className="signed-certificate-recipients">
            {status.recipients.map(recipient => <li key={recipient.id}>
              <label>
                {!appointment.archived && canSend(recipient) && <input type="checkbox" checked={!excluded.has(recipient.id)} disabled={busy}
                  onChange={event => {
                    const checked = event.target.checked
                    setExcluded(previous => {
                      const next = new Set(previous)
                      if (checked) next.delete(recipient.id)
                      else next.add(recipient.id)
                      return next
                    })
                  }} />}
                {recipient.firstname} {recipient.lastname}{recipient.email && ` · ${recipient.email}`} · {statusLabels[recipient.status]}
              </label>
            </li>)}
          </ul>
        </>}
        <div className="vaccination-modal-actions">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>Schließen</button>
          <button type="button" className="ghost" disabled={busy} onClick={() => run(refresh)}>Neu laden</button>
          {!appointment.archived && <button type="button" className="primary" disabled={!status?.uploadedAt || !selected.length || busy} onClick={send}>
            An Teilnehmende senden ({selected.length})
          </button>}
        </div>
      </section>
    </div>
  )
}
