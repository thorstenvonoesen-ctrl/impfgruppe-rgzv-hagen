import { createAdminSupabase } from '../server/_supabase-admin.js'
import { authorizeMailAdmin } from '../server/mail-workflows.js'
import { clubMailTransporter } from '../server/mail-transport.js'
import {
  parseContact,
  addresses,
  contactMail,
  limits,
  result,
  clean,
} from '../server/contact.js'

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  const fail = (status, error) => res.status(status).json({ error })
  if (req.method !== 'POST') return fail(405, 'POST erforderlich.')
  if (!req.headers['content-type']?.startsWith('application/json'))
    return fail(415, 'JSON erforderlich.')
  const b = req.body || {}
  try {
    const db = createAdminSupabase()
    const { id: club_id } = await result(
      db.from('clubs').select('id').eq('slug', 'rgzv-hagen').single(),
    )
    const table = () => db.from('contact_requests')
    const one = (q) => q.eq('club_id', club_id).eq('id', b.id)
    const settings = async () =>
      (await result(
        db
          .from('contact_settings')
          .select('email,cc')
          .eq('club_id', club_id)
          .maybeSingle(),
      )) || { email: 'kontakt@rgzv-hagen-westfalen.de', cc: [] }
    const send = (...args) => clubMailTransporter.sendMail(contactMail(...args))
    if (b.action === 'submit') {
      const input = parseContact(b)
      if (!input || b.website || b.privacy !== true)
        return fail(400, 'Bitte prüfen Sie Ihre Angaben.')
      if (!(await result(db.rpc('contact_allow', limits(req, input.email)))))
        return fail(
          429,
          'Zu viele Anfragen. Bitte versuchen Sie es später erneut.',
        )
      if (input.appointment) {
        const dates = await result(
          db
            .from('vaccination_dates')
            .select('id')
            .eq('club_id', club_id)
            .eq('date', input.appointment)
            .or('archived.eq.false,archived.is.null')
            .limit(1),
        )
        if (!dates.length)
          return fail(400, 'Bitte wählen Sie den Termin erneut aus.')
      }
      const cfg = await settings()
      const row = await result(
        table()
          .insert({ ...input, club_id })
          .select()
          .single(),
      )
      const [notice, receipt] = await Promise.allSettled([
        send(row, cfg, 'notify'),
        send(row, cfg, 'receipt'),
      ])
      const flags = {
        notified: notice.status === 'fulfilled',
        confirmed: receipt.status === 'fulfilled',
      }
      try {
        await result(
          table().update(flags).eq('club_id', club_id).eq('id', row.id),
        )
      } catch {
        console.error('Kontaktversandstatus konnte nicht gespeichert werden.')
      }
      return res.json({
        number: row.id.slice(0, 8).toUpperCase(),
        confirmed: flags.confirmed,
      })
    }
    if (!(await authorizeMailAdmin(req, db, club_id)))
      return fail(403, 'Kein Zugriff.')
    if (b.action === 'settings') {
      const email = clean(b.email),
        cc = b.cc
      if (!addresses(email, cc))
        return fail(400, 'Bitte gültige, unterschiedliche Adressen eingeben.')
      await result(db.from('contact_settings').upsert({ club_id, email, cc }))
      return res.json({ ok: true })
    }
    if (b.action === 'list') {
      const start = Math.max(0, Number.parseInt(b.offset) || 0)
      let query = table().select('*').eq('club_id', club_id)
      if (b.id) query = query.eq('id', b.id)
      else
        query = b.done
          ? query.eq('status', 'done')
          : query.neq('status', 'done')
      const rows = await result(
        query
          .order('created_at', { ascending: !b.done })
          .range(start, start + 25),
      )
      return res.json({
        rows: rows.slice(0, 25),
        more: rows.length > 25,
        settings: await settings(),
      })
    }
    if (!b.id) return fail(400, 'Anfrage fehlt.')
    if (
      b.action === 'status' &&
      ['processing', 'done', 'new'].includes(b.status)
    ) {
      const row = await result(
        one(table().update({ status: b.status }))
          .eq('status', b.previous)
          .neq('status', 'sending')
          .select('id')
          .maybeSingle(),
      )
      return row
        ? res.json({ ok: true })
        : fail(409, 'Status geändert. Bitte neu laden.')
    }
    const answer = clean(b.answer)
    if (b.action !== 'reply' || !answer || answer.length > 6000)
      return fail(400, 'Bitte Antwort prüfen.')
    const cfg = await settings()
    const row = await result(
      one(table().update({ status: 'sending' }))
        .in('status', ['new', 'processing'])
        .select()
        .maybeSingle(),
    )
    if (!row) return fail(409, 'Bereits in Versand oder erledigt.')
    try {
      await send(row, cfg, 'reply', answer)
    } catch {
      await result(one(table().update({ status: 'processing' })))
      return fail(
        502,
        'Versand nicht bestätigt. Bitte vor erneutem Senden prüfen.',
      )
    }
    try {
      await result(
        one(
          table().update({
            status: 'done',
            reply: answer,
            answered_at: new Date().toISOString(),
          }),
        ),
      )
    } catch {
      return fail(
        500,
        'Antwort versendet, Status nicht gespeichert. Bitte nicht erneut versenden.',
      )
    }
    return res.json({ ok: true })
  } catch {
    return fail(
      503,
      'Kontaktservice derzeit nicht erreichbar. Bitte schreiben Sie an kontakt@rgzv-hagen-westfalen.de.',
    )
  }
}
