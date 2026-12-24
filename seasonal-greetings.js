const berlin = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: 'numeric', day: 'numeric',
  hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric'
})

const greetings = [
  {
    theme: 'christmas', month: 12, start: 24, end: 26,
    title: 'Frohe Weihnachten!',
    text: [
      'Wir wünschen allen Teilnehmerinnen und Teilnehmern unserer Impfgruppe sowie ihren Familien ein besinnliches Weihnachtsfest und erholsame Feiertage.',
      'Vielen Dank für Ihr Vertrauen und Ihre Unterstützung im vergangenen Jahr.'
    ]
  },
  {
    theme: 'eve', month: 12, start: 27, end: 31, yearOffset: 1,
    title: 'Einen guten Rutsch ins neue Jahr!',
    text: [
      'Wir bedanken uns bei allen Teilnehmerinnen und Teilnehmern unserer Impfgruppe für das entgegengebrachte Vertrauen und wünschen Ihnen und Ihren Familien einen guten Rutsch sowie Gesundheit, Glück und Erfolg für das kommende Jahr.'
    ]
  },
  {
    theme: 'newyear', month: 1, start: 1, end: 6, yearOffset: 0,
    title: 'Frohes neues Jahr!',
    text: [
      'Wir wünschen allen Teilnehmerinnen und Teilnehmern unserer Impfgruppe sowie ihren Familien ein gesundes, glückliches und erfolgreiches neues Jahr.',
      'Wir freuen uns darauf, Sie auch im neuen Jahr wieder bei unseren Impfterminen begrüßen zu dürfen.'
    ],
    motto: 'Gemeinsam gesund. Gemeinsam geschützt.'
  }
]

export function seasonalState(now = new Date()) {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    berlin.formatToParts(now).map(({ type, value }) => [type, Number(value)])
  )
  const greeting = greetings.find(g => month === g.month && day >= g.start && day <= g.end)
  // Recheck hourly on long days and after daylight saving changes.
  const remaining = ((24 - hour) * 3600 - minute * 60 - second) * 1000 - now.getMilliseconds()
  return {
    greeting,
    displayYear: greeting?.yearOffset == null ? null : year + greeting.yearOffset,
    delay: Math.min(3600000, remaining)
  }
}
