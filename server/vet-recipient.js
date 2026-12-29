const TEST_RECIPIENT = 'thorsten-von-oesen@t-online.de'

export async function vetRecipient(db, clubId) {
  const { data, error } = await db.from('club_vet_recipients')
    .select('email').eq('club_id', clubId).maybeSingle()
  if (error) throw error
  return data ? data.email : process.env.VET_RECIPIENT_EMAIL || TEST_RECIPIENT
}
