import { createHmac, timingSafeEqual } from 'node:crypto'
import { publicBaseUrl } from './mail-rules.js'

function signature(id) {
  const key = process.env.FUTURE_CONSENT_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('Signaturschlüssel fehlt.')
  return createHmac('sha256', key).update('future-consent-revoke:v1:' + id).digest('base64url')
}

export function unsubscribeUrl(id) {
  if (!id) throw new Error('Einwilligung fehlt.')
  return publicBaseUrl() + '/#impftermine-abbestellen=' + id + '.' + signature(id)
}

export async function unsubscribe(req, res, db) {
  res.setHeader('Cache-Control', 'no-store')
  const match = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/.exec(String(req.body.token || ''))
  if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(match[1])))) {
    return res.status(400).json({ error: 'Dieser Abmeldelink ist ungültig.' })
  }
  const { error } = await db.rpc('revoke_future_consent', { consent_id: match[1] })
  if (error) throw error
  return res.status(200).json({ revoked: true })
}
