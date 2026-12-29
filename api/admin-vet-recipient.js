import { createAdminSupabase, getBearerToken } from '../server/_supabase-admin.js'
import { vetRecipient } from '../server/vet-recipient.js'

function validEmail(email) {
  const [local, domain, extra] = email.split('@')
  return email.length <= 254 && local.length <= 64 && extra === undefined &&
    /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*$/i.test(local) &&
    domain?.includes('.') && domain.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  if (!['GET', 'PUT'].includes(req.method)) return res.status(405).end()
  try {
    const db = createAdminSupabase()
    const token = getBearerToken(req)
    const user = token && (await db.auth.getUser(token)).data?.user
    if (!user) return res.status(401).json({ error: 'Anmeldung erforderlich.' })
    const clubId = req.query.clubId
    if (typeof clubId !== 'string' || !clubId) return res.status(400).json({ error: 'Verein fehlt.' })
    const { data, error } = await db.from('club_admin_memberships')
      .select('club_id, role').eq('user_id', user.id).eq('active', true)
    if (error) throw error
    if (!data.some(m => m.role === 'superadmin' || (m.role === 'clubadmin' && m.club_id === clubId))) {
      return res.status(403).json({ error: 'Keine Berechtigung für diesen Verein.' })
    }
    if (req.method === 'GET') return res.json(await vetRecipient(db, clubId))

    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    if (!validEmail(email)) return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse eingeben.' })
    const { cc = [] } = req.body
    if (!Array.isArray(cc) || !cc.every(address => typeof address === 'string' && validEmail(address))) {
      return res.status(400).json({ error: 'Bitte alle CC-Adressen auf gültiges E-Mail-Format prüfen.' })
    }
    if (new Set([email, ...cc].map(address => address.toLowerCase())).size !== cc.length + 1) {
      return res.status(400).json({ error: 'Bitte jede E-Mail-Adresse nur einmal angeben.' })
    }
    const { error: saveError } = await db.from('club_vet_recipients').upsert({ club_id: clubId, email, cc })
    if (saveError) throw saveError
    return res.json({ email, cc })
  } catch {
    return res.status(500).json({ error: 'Die Praxisadresse konnte nicht geladen oder gespeichert werden.' })
  }
}
