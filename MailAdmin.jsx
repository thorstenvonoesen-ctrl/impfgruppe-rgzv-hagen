import React, { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase.js'

async function requestVetRecipient(clubId, email, cc) {
  const { data: { session } } = await supabase.auth.getSession()
  const response = await fetch('/api/admin-vet-recipient?clubId=' + encodeURIComponent(clubId), {
    method: email === undefined ? 'GET' : 'PUT',
    headers: { Authorization: `Bearer ${session?.access_token || ''}`, 'Content-Type': 'application/json' },
    body: email === undefined ? undefined : JSON.stringify({ email, cc })
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

export function VetRecipientSettings({ clubId, onSaved }) {
  const [email, setEmail] = useState(null)
  const [cc, setCc] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let active = true
    requestVetRecipient(clubId).then(value => {
      if (active) {
        setCc(value.cc.join(', '))
        setEmail(value.email)
      }
    }).catch(() => {
      if (active) setMessage('Praxisadresse konnte nicht geladen werden.')
    })
    return () => { active = false }
  }, [clubId])

  async function save(event) {
    event.preventDefault()
    setSaving(true)
    setMessage('')
    try {
      const addresses = cc.split(/[,;]/).map(value => value.trim()).filter(Boolean)
      const saved = await requestVetRecipient(clubId, email, addresses)
      setEmail(saved.email)
      setCc(saved.cc.join(', '))
      onSaved()
      setMessage('Empfänger der Tierarztmail gespeichert.')
    } catch (error) {
      setMessage(error.message || 'Speichern fehlgeschlagen.')
    } finally {
      setSaving(false)
    }
  }

  return <section id="vet-settings" className="card">
    <h2>Tierarztpraxis</h2>
    <form onSubmit={save}>
      <label>E-Mail-Adresse der Tierarztpraxis
        <input type="email" required maxLength={254} value={email ?? ''} disabled={email === null || saving}
          onChange={event => { setEmail(event.target.value); setMessage('') }} />
      </label>
      <label>CC-Adressen (optional)
        <input type="text" inputMode="email" value={cc} disabled={email === null || saving}
          aria-describedby="vet-cc-hint" onChange={event => { setCc(event.target.value); setMessage('') }} />
      </label>
      <p id="vet-cc-hint">Mehrere Adressen mit Komma oder Semikolon trennen. Alle Empfänger sehen die CC-Adressen und erhalten die Sammelimpfbescheinigung als PDF.</p>
      <button className="primary" type="submit" disabled={email === null || saving}>Speichern</button>
      {message && <p role="status">{message}</p>}
    </form>
  </section>
}

async function mailRequest(body) {
  const { data: { session } } = await supabase.auth.getSession()
  const response = await fetch('/api/send-reminder-emails', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` }, body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({ error: 'Die E-Mail-API hat keine gültige Antwort geliefert. Bei einem Zeitlimit zuerst den Versandstatus prüfen.' }))
  if (!response.ok) throw new Error(result.error || 'Versand fehlgeschlagen.')
  return result
}

export function MailCampaign({ appointment, kind, onClose }) {
  const [changes, setChanges] = useState([])
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const isNew = kind === 'new-appointment'
  const history = preview?.previousBatch || (preview?.alreadyQueued ? preview : null)
  useEffect(() => {
    if (!isNew) return
    let active = true
    setBusy(true)
    setPreview(null)
    setMessage('')
    mailRequest({ action: 'preview-campaign', vaccinationDateId: appointment.id, kind })
      .then(result => { if (active) setPreview(result) })
      .catch(error => { if (active) setMessage(error.message) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [appointment.id, isNew, kind])
  async function run(action) {
    const confirmRepeat = action === 'send-campaign' && Boolean(preview?.previousBatch)
    if (confirmRepeat && !window.confirm(`Anmeldeerinnerung für „${appointment.title}“ erneut an ${preview.count} Empfänger senden? Auch Personen, die schon eine Erinnerung erhalten haben, können dabei sein.`)) return
    setBusy(true)
    setMessage('')
    try {
      const result = await mailRequest({ action, vaccinationDateId: appointment.id, kind, changes, confirmRepeat, previewToken: preview?.previewToken })
      if (action === 'preview-campaign') setPreview(result)
      else { setPreview(null); setMessage(`${result.queued} Nachrichten neu vorgemerkt, ${result.sent} an den Mailserver übergeben, ${result.failed || 0} fehlgeschlagen, ${result.uncertain || 0} unklar. Versandstatus prüfen; offene Zustellungen können dort fortgesetzt werden.`) }
    } catch (e) { setMessage(e.message); setPreview(null) } finally { setBusy(false) }
  }
  return <div className="modal"><section className="card" style={isNew ? { maxHeight: '90vh', overflowY: 'auto', width: 'min(640px, 100%)' } : undefined} role="dialog" aria-modal="true" aria-labelledby="mail-campaign-title">
    <h2 id="mail-campaign-title">{isNew ? 'Noch nicht angemeldete Teilnehmer erinnern' : 'Teilnehmer über Änderung informieren'}</h2>
    <p>{appointment.title} · {appointment.date?.split('-').reverse().join('.')}</p>
    <p>Es werden die aktuell gespeicherten Termindaten versendet. Das Bearbeiten eines Termins allein löst keinen Versand aus.</p>
    {!isNew && <fieldset disabled={busy}><legend>Was wurde geändert?</legend>{['Datum','Uhrzeit','Treffpunkt'].map(label => <label key={label} style={{ display: 'block' }}><input type="checkbox" checked={changes.includes(label)} onChange={e => { setChanges(e.target.checked ? [...changes,label] : changes.filter(c => c !== label)); setPreview(null) }}/>{label}</label>)}</fieldset>}
    {isNew && preview && !preview.alreadyQueued && <>
      <h3>Aktuelle Empfängervorschau</h3>
      <dl>
        <dt>Frühere Teilnehmer</dt><dd>{preview.previous}</dd>
        <dt>Davon bereits angemeldet</dt><dd>{preview.registered}</dd>
        <dt>Ohne Einwilligung oder mit Widerruf ausgeschlossen</dt><dd>{preview.withoutConsent}</dd>
        <dt>Ausgeschlossene doppelte Einträge</dt><dd>{preview.duplicates}</dd>
        <dt>Noch nicht angemeldet und mit Einwilligung erreichbar</dt><dd>{preview.count}</dd>
      </dl>
      {preview.count > 0 && <ul aria-label="Vorgesehene Empfänger" tabIndex={0} style={{ maxHeight: '25vh', overflowY: 'auto' }}>
        {preview.names.map((name, index) => <li key={index}>{name}</li>)}
      </ul>}
    </>}
    {history && <div role="status">
      <strong>{isNew ? 'Letzte Anmeldeerinnerung' : 'Terminänderung'} vom {new Date(history.createdAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'medium', timeStyle: 'short' })} Uhr</strong>
      <p>{history.count ? `Nachrichten insgesamt: ${history.count}` : 'Zu diesem Auftrag sind keine Zustelldaten verfügbar.'}</p>
      {Object.entries(history.counts || {}).map(([status, count]) => <div key={status}>{deliveryLabels[status] || status}: {count}</div>)}
      {(history.counts?.pending || history.counts?.failed) ? <p>Im Versandstatus kannst du offene Zustellungen fortsetzen oder fehlgeschlagene erneut versuchen.</p> : null}
    </div>}
    {preview && !preview.alreadyQueued && <p role="status">{!preview.count ? 'Keine passenden Empfänger vorhanden.' : `${preview.count} Empfänger erhalten diese Nachricht. Bitte bestätigen Sie den Versand.`}</p>}
    <p role="status">{message}</p>
    {!preview && <button className="primary" disabled={busy || (!isNew && !changes.length)} onClick={() => run('preview-campaign')}>Empfänger prüfen</button>}
    {preview && !preview.alreadyQueued && <button className="primary" disabled={busy || !preview.count} onClick={() => run('send-campaign')}>{busy ? 'Wird verarbeitet …' : preview.previousBatch ? 'Erneut erinnern' : `Versand an ${preview.count} Empfänger bestätigen`}</button>}
    <button className="ghost" disabled={busy} onClick={onClose}>Schließen</button>
  </section></div>
}

const deliveryLabels = { pending: 'Vorgemerkt', sending: 'Wird versendet', sent: 'An Mailserver übergeben', failed: 'Fehlgeschlagen', uncertain: 'Zustellung unklar', skipped: 'Übersprungen' }
const types = [['registration','Anmeldebestätigung'],['changed','Änderungsbestätigung'],['cancelled','Stornierungsbestätigung'],['reminder-7d','7-Tage-Erinnerung'],['reminder-24h','24-Stunden-Erinnerung'],['receipt','Quittung mit PDF'],['appointment-change','Terminänderung'],['vet','Tierarztmail mit PDF'],['new-appointment','Anmeldeerinnerung']]
export function MailTestPanel({ clubId }) {
  const [open, setOpen] = useState(false)
  const [recipient, setRecipient] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [deliveries, setDeliveries] = useState([])
  const [deliveryRetry, setDeliveryRetry] = useState(null)
  const [deliverySearch, setDeliverySearch] = useState('')
  const [reminderDate, setReminderDate] = useState('')
  const visibleDeliveries = deliveries.filter(row => [row.participantName,row.recipient,row.appointmentTitle,row.appointmentDate].join(' ').toLocaleLowerCase('de').includes(deliverySearch.trim().toLocaleLowerCase('de')))
  const confirmationWarning = result => [
    result.pendingConfirmations ? `${result.pendingConfirmations >= 100 ? 'Mindestens ' : ''}${result.pendingConfirmations} Bestätigungen warten auf die Erstellung eines Versandauftrags. Nach Datenbankreparatur „Offene Zustellungen fortsetzen“ verwenden.` : '',
    result.confirmationQueueWarning || '', result.reconcileError || ''
  ].filter(Boolean).join(' ')
  const run = useCallback(async (action, kind, extra = {}) => {
    const retryId = action === 'retry-delivery' ? kind : null
    if (retryId) setDeliveryRetry({ id: retryId, message: 'Wird erneut versucht …' })
    setBusy(true)
    try {
      const result = await mailRequest({ action, clubId, ...(action === 'retry-delivery' ? { deliveryId: kind } : { kind }), ...extra })
      if (retryId) {
        const message = result.sent ? 'An Mailserver übergeben.' : result.failed ? 'Erneuter Versand fehlgeschlagen.' : result.uncertain ? 'Zustellung unklar. Bitte Versandstatus prüfen.' : 'Kein Versand bestätigt. Bitte Versandstatus prüfen.'
        setDeliveryRetry({ id: retryId, message })
      }
      if (action === 'test-config') { setRecipient(result.recipient); setOpen(true) }
      else if (action === 'mail-status') {
        setDeliveries(result.deliveries)
        setMessage([result.deliveries.length ? 'Versandstatus aktualisiert.' : 'Keine Versandaufträge für diesen Verein vorhanden.', confirmationWarning(result)].filter(Boolean).join(' '))
      }
      else {
        setMessage(action === 'test-mail' ? `Testmail versendet an ${result.recipient}.` : action === 'send-due-reminders' ? `${result.appointmentTitle} · ${result.appointmentDate.split('-').reverse().join('.')}: ${result.sent} Erinnerungen an den Mailserver übergeben, ${result.failed || 0} fehlgeschlagen, ${result.uncertain || 0} unklar.` : `${result.sent} an den Mailserver übergeben, ${result.failed || 0} fehlgeschlagen, ${result.uncertain || 0} unklar.`)
        if (action === 'retry-delivery' || action === 'retry-pending') {
          const status=await mailRequest({ action: 'mail-status', clubId })
          setDeliveries(status.deliveries)
          const warning=confirmationWarning({...status,reconcileError:result.reconcileError})
          if(warning)setMessage(message=>`${message} ${warning}`)
        }
      }
    } catch (e) {
      if (retryId) setDeliveryRetry({ id: retryId, message: e.message })
      setMessage(e.message)
    } finally { setBusy(false) }
  }, [clubId])
  useEffect(() => { void run('mail-status') }, [run])

  return <section className="card mail-test-panel" aria-label="Versandstatus">
    <div className="mail-test-actions">
      <label>Anmeldung suchen<input type="search" placeholder="Name, E-Mail oder Impftermin" value={deliverySearch} onChange={event=>setDeliverySearch(event.target.value)} /></label>
      <button className="small" disabled={busy} onClick={() => run('mail-status')}>Aktualisieren</button>
    </div>
    <p role="status">{message || (busy ? 'Versandstatus wird geladen …' : '')}</p>
    {deliveries.length > 0 && <>
        <p>Bis zu 100 aktuelle Versandaufträge. Archivierte Impftermine sind ausgeblendet.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Anmeldung / Impftermin</th><th>Mailtyp</th><th>Empfänger</th><th>Status</th><th>Versuche</th><th>Zeitpunkt</th></tr></thead>
          <tbody>{visibleDeliveries.map(row => <tr key={row.id}>
            <td>{row.participantName || (row.participant_id ? 'Anmeldung nicht mehr vorhanden' : 'Ohne einzelne Anmeldung')}<br/>{row.appointmentTitle}{row.appointmentDate ? ` · ${row.appointmentDate.split('-').reverse().join('.')}` : ''}</td>
            <td>{types.find(([kind]) => kind === row.kind)?.[1] || row.kind}</td><td>{row.recipient}</td>
            <td>{deliveryLabels[row.status] || row.status}{row.error ? ` – ${row.error}` : ''}{row.status === 'failed' && <button type="button" className="small" disabled={busy} onClick={() => run('retry-delivery', row.id)}>Erneut versuchen</button>}
              <div role="status">{deliveryRetry?.id === row.id ? deliveryRetry.message : ''}</div>
            </td>
            <td>{row.attempts}</td><td>{new Date(row.sent_at || row.created_at).toLocaleString('de-DE')}</td>
          </tr>)}{!visibleDeliveries.length && <tr><td colSpan={6}>Keine passenden Versandaufträge gefunden.</td></tr>}</tbody>
        </table></div>
    </>}
    <details className="admin-mail-tools" onToggle={event => {
      if (event.currentTarget.open && !open) void run('test-config')
    }}>
      <summary>Testmails und Versandwerkzeuge</summary>
      {open && <>
        <p>{recipient ? `Testmails mit Musterdaten gehen an ${recipient}.` : 'Für Testmails muss eine Testadresse konfiguriert sein.'}</p>
        <details className="mail-test-menu">
          <summary>Testmail auswählen</summary>
          <div className="mail-test-menu-popup" role="group" aria-label="Verfügbare Testmails">
            {types.map(([kind,label]) => <button className="small" key={kind} disabled={busy || !recipient} onClick={() => { if (window.confirm(`Diese Testmail an ${recipient} senden?`)) run('test-mail', kind) }}>{label} testen</button>)}
          </div>
        </details>
      </>}
      <p><button className="small" disabled={busy} onClick={() => run('retry-pending')}>Offene Zustellungen fortsetzen</button></p>
      <div className="mail-test-actions">
        <label>Impftermin für fällige Erinnerungen<input type="date" value={reminderDate} onChange={event => setReminderDate(event.target.value)} /></label>
        <button className="small" disabled={busy || !reminderDate} onClick={() => { if (window.confirm(`Fällige Erinnerungen für den Impftermin am ${reminderDate.split('-').reverse().join('.')} senden?`)) run('send-due-reminders', null, { appointmentDate: reminderDate }) }}>Fällige Erinnerungen senden</button>
      </div>
      <p>Bei unklarer Zustellung zuerst das SMTP-Protokoll prüfen.</p>
    </details>
  </section>
}
