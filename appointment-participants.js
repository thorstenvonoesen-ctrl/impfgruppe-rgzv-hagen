const bindingRegistrationStatuses = new Set(['completed', 'bar_registered'])

export function isBindingRegistration(participant) {
  return bindingRegistrationStatuses.has(participant?.registration_status)
}

export function checkedInParticipantsForVaccinationDate(participants, vaccinationDate) {
  if (!vaccinationDate?.id) return []
  return participants.filter(participant =>
    isBindingRegistration(participant) &&
    participant.checked_in === true &&
    String(participant.vaccination_date_id) === String(vaccinationDate.id) &&
    (!vaccinationDate.club_id || String(participant.club_id) === String(vaccinationDate.club_id))
  )
}

export function dashboardStats(rows, clubId, appointmentId) {
  const members = { count: 0, cents: 0 }
  const guests = { count: 0, cents: 0 }
  const seen = new Set()
  let animals = 0
  for (const row of rows) {
    if (!clubId || !appointmentId || row.club_id !== clubId ||
        String(row.vaccination_date_id) !== String(appointmentId) ||
        !isBindingRegistration(row) || seen.has(row.id)) continue
    seen.add(row.id)
    animals += Number(row.animal_count || 0)
    // Registration and tariff corrections persist the quoted fee even before payment.
    const group = row.is_member ? members : guests
    group.count++
    group.cents += Math.round(Number(row.payment_amount || 0) * 100)
  }
  return { total: seen.size, animals, members, guests, revenue: (members.cents + guests.cents) / 100 }
}

export async function fetchAppointmentParticipants(db, { clubId, appointmentId, signal, columns = '*' }) {
  const participants = []
  let cursor

  while (!signal?.aborted) {
    let query = db.from('participants').select(columns)
      .eq('club_id', clubId)
      .eq('vaccination_date_id', appointmentId)
      .order('id')
      .limit(500)
    if (cursor) query = query.gt('id', cursor)
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (error) throw error
    if (!data?.length) break

    const nextCursor = data.at(-1).id
    if (!nextCursor || nextCursor === cursor) throw new Error('Teilnehmerliste konnte nicht vollständig geladen werden.')
    cursor = nextCursor
    participants.push(...data)
  }

  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  return participants.sort((first, second) => String(second.created_at || '').localeCompare(String(first.created_at || '')))
}
