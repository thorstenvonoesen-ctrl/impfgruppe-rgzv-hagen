export async function fetchAppointmentParticipants(db, { clubId, appointmentId, signal }) {
  const participants = []
  let cursor

  while (!signal?.aborted) {
    let query = db.from('participants').select('*')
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
