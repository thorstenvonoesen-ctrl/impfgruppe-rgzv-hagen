import React, { useEffect, useState } from 'react'
import { supabase } from './supabase.js'
import { topics } from './contact-topics.js'
import './contact.css'

async function api(action, fields = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (action !== 'submit') {
    const { data } = await supabase.auth.getSession()
    headers.Authorization = 'Bearer ' + data.session?.access_token
  }
  const response = await fetch('/api/contact', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...fields, action }),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error || 'Bitte später erneut versuchen.')
  return data
}

export function Contact() {
  const [dates, setDates] = useState([]),
    [topic, setTopic] = useState(topics[0])
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [receipt, setReceipt] = useState(null)
  useEffect(() => {
    fetch('/api/public-dashboard?slug=rgzv-hagen')
      .then((r) => r.json())
      .then((d) => setDates([...new Set((d.dates || []).map((t) => t.date))]))
      .catch(() => {})
  }, [])
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const values = Object.fromEntries(new FormData(e.currentTarget))
    setBusy(true)
    setError('')
    try {
      setReceipt(
        await api('submit', { ...values, privacy: values.privacy === 'on' }),
      )
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="contact-page">
      <section className="card contact-box">
        <a href="#">← Zur Startseite</a>
        {receipt ? (
          <div role="status">
            <h1>Vielen Dank für Ihre Nachricht</h1>
            <p>
              Ihre Anfrage #{receipt.number} ist beim RGZV Hagen eingegangen.
            </p>
            <p>
              {receipt.confirmed
                ? 'Wir haben Ihnen eine Bestätigung per E-Mail geschickt.'
                : 'Die Bestätigungsmail konnte nicht versendet werden. Ihre Anfrage ist gespeichert.'}
            </p>
          </div>
        ) : (
          <>
            <h1>Kontakt zum RGZV Hagen</h1>
            <div style={{ display: 'grid', gap: '12px' }}>
              <p>Haben Sie Fragen, benötigen Sie Unterstützung oder möchten Sie uns einfach etwas mitteilen? Dann sind Sie hier genau richtig!</p>
              <p>Wählen Sie Ihr Anliegen aus und schreiben Sie uns eine Nachricht. Wir nehmen uns gerne Zeit für Ihr Anliegen und melden uns so schnell wie möglich bei Ihnen zurück.</p>
              <p><strong>Wir freuen uns auf Ihre Nachricht!</strong></p>
            </div>
            <form onSubmit={submit}>
              <div className="contact-pair">
                <label>
                  Vorname
                  <input
                    required
                    name="first"
                    autoComplete="given-name"
                    maxLength={80}
                  />
                </label>
                <label>
                  Nachname
                  <input
                    required
                    name="last"
                    autoComplete="family-name"
                    maxLength={80}
                  />
                </label>
              </div>
              <label>
                E-Mail-Adresse
                <input
                  required
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                />
              </label>
              <label>
                Telefonnummer (optional)
                <input
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  maxLength={40}
                />
              </label>
              <label>
                Anliegen
                <select
                  name="topic"
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                >
                  {topics.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              {topic.startsWith('Anmeldung ') && (
                <small>
                  Mit dem persönlichen Link in Ihrer Bestätigungsmail können Sie
                  die Anmeldung innerhalb der Frist selbst verwalten. Diese
                  Anfrage ändert Ihre Anmeldung nicht.
                </small>
              )}
              {topic === 'Bestätigungsmail fehlt' && (
                <small>Bitte prüfen Sie auch Ihren Spam-Ordner.</small>
              )}
              <label>
                Impftermin (optional)
                <select name="appointment">
                  <option value="">Kein bestimmter Termin</option>
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {d.split('-').reverse().join('.')}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Nachricht
                <textarea name="message" rows={6} required maxLength={4000} />
              </label>
              <input
                hidden
                tabIndex={-1}
                autoComplete="off"
                name="website"
                aria-hidden="true"
              />
              <label className="contact-check">
                <input type="checkbox" name="privacy" required />
                <span>
                  Ich habe die{' '}
                  <a target="_blank" rel="noreferrer" href="#datenschutz">
                    Datenschutzhinweise
                  </a>{' '}
                  zur Bearbeitung meiner Anfrage gelesen.
                </span>
              </label>
              {error && <p role="alert">{error}</p>}
              <button className="primary" disabled={busy}>
                {busy ? 'Wird übermittelt …' : 'Anfrage senden'}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  )
}

function Inquiry({ row, run, busy }) {
  const [answer, setAnswer] = useState('')
  const status = {
    new: 'Neu',
    processing: 'In Bearbeitung',
    sending: 'Versand läuft',
    done: 'Erledigt',
  }
  const change = (s) =>
    run('status', { id: row.id, status: s, previous: row.status })
  return (
    <article className="card contact-box">
      <strong>
        {status[row.status]} · #{row.id.slice(0, 8).toUpperCase()} ·{' '}
        {new Date(row.created_at).toLocaleString('de-DE')}
      </strong>
      <h3>
        {row.topic}{' '}
        {row.appointment &&
          ' · ' + row.appointment.split('-').reverse().join('.')}
      </h3>
      <p>
        {row.name} · {row.email} {row.phone && ' · ' + row.phone}
      </p>
      <p className="contact-message">{row.message}</p>
      {!row.notified && (
        <small>Vorstandsbenachrichtigung nicht bestätigt.</small>
      )}
      {!row.confirmed && <small>Eingangsbestätigung nicht bestätigt.</small>}
      {row.reply && (
        <p className="contact-message">
          <b>Gesendete Antwort</b>
          <br />
          {row.reply}
        </p>
      )}
      {row.status === 'done' ? (
        <button
          className="ghost"
          disabled={busy}
          onClick={() => change('processing')}
        >
          Wieder öffnen
        </button>
      ) : (
        row.status !== 'sending' && (
          <>
            <label>
              Antwort an {row.email}
              <textarea
                rows={4}
                maxLength={6000}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
            </label>
            <div className="contact-actions">
              <button
                className="primary"
                disabled={busy || !answer.trim()}
                onClick={() => run('reply', { id: row.id, answer })}
              >
                Antwort senden und erledigen
              </button>
              {row.status === 'new' && (
                <button
                  disabled={busy}
                  className="ghost"
                  onClick={() => change('processing')}
                >
                  In Bearbeitung
                </button>
              )}
              <button
                disabled={busy || !!answer.trim()}
                className="ghost"
                onClick={() => change('done')}
              >
                Ohne Antwort erledigen
              </button>
            </div>
          </>
        )
      )}
    </article>
  )
}

export function Inbox({ onChange }) {
  const [filter, setFilter] = useState({
    id: location.hash.split('/')[1],
    offset: 0,
  })
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  async function run(action, fields) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (action !== 'list') {
        await api(action, fields)
        setNotice(
          action === 'reply'
            ? 'Antwort versendet und Anfrage erledigt.'
            : 'Gespeichert.',
        )
        onChange()
      }
      setData(await api('list', filter))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    setData(null)
    run('list')
  }, [filter])
  function show(next) {
    if (location.hash.startsWith('#admin-kontakt'))
      history.replaceState(null, '', '#admin')
    setFilter(next)
  }
  return (
    <section className="contact-inbox">
      <div className="contact-actions">
        <button
          disabled={busy}
          className={filter.done || filter.id ? 'ghost' : 'primary'}
          onClick={() => show({ offset: 0 })}
        >
          Offen
        </button>
        <button
          disabled={busy}
          className={filter.done ? 'primary' : 'ghost'}
          onClick={() => show({ offset: 0, done: true })}
        >
          Erledigt
        </button>
        <button disabled={busy} className="ghost" onClick={() => run('list')}>
          Aktualisieren
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Bitte warten …</p>}
      {data && (
        <>
          <details className="card contact-box">
            <summary>Benachrichtigungen an den Vorstand</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                run('settings', {
                  email: f.get('email'),
                  cc: f
                    .get('cc')
                    .split(/[,;]/)
                    .map((v) => v.trim())
                    .filter(Boolean),
                })
              }}
            >
              <label>
                Empfängeradresse
                <input
                  type="email"
                  name="email"
                  required
                  defaultValue={data.settings.email}
                />
              </label>
              <label>
                CC (optional, durch Komma getrennt)
                <input name="cc" defaultValue={data.settings.cc.join(', ')} />
              </label>
              <button disabled={busy} className="primary">
                Empfänger speichern
              </button>
            </form>
          </details>
          {!data.rows.length && <p>Keine Anfragen in dieser Ansicht.</p>}
          {data.rows.map((row) => (
            <Inquiry key={row.id} row={row} busy={busy} run={run} />
          ))}
          {filter.offset > 0 && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => show({ ...filter, offset: filter.offset - 25 })}
            >
              Zurück
            </button>
          )}
          {data.more && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => show({ ...filter, offset: filter.offset + 25 })}
            >
              Weitere Anfragen
            </button>
          )}
        </>
      )}
    </section>
  )
}
