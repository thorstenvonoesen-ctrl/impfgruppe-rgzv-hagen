export function validVetEmail(email) {
  if (typeof email !== 'string') return false
  const [local, domain, extra] = email.split('@')
  return email.length <= 254 && local.length <= 64 && extra === undefined &&
    /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+)*$/i.test(local) &&
    domain?.includes('.') && domain.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

export async function vetRecipient(db, clubId) {
  const { data, error } = await db.from('club_vet_recipients')
    .select('email, cc').eq('club_id', clubId).maybeSingle()
  if (error) throw error
  return data ?? { email: '', cc: [] }
}
