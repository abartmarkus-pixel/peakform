// Soll/Ist-Gegenüberstellung für das Wochenreview (WeeklyPlan.tsx startReview()) —
// von der App berechnet, damit Claude nicht selbst zählt und zuordnet. Vorher bekam
// das Review nur die Plan-Zusammenfassung plus eine Aktivitätenliste und lag daneben:
// "alle 6 geplanten Einheiten" bei 7 absolvierten (eine ungeplante Zusatzfahrt am
// Kraft-Tag), ein Vergleich mit einer Vorwochen-Einheit, die ausgefallen war, NP der
// Gesamtfahrt gegen den Intervall-Zielbereich, Indoor-Distanz als Kadenz-Indiz.

import type { Activity } from './supabase'
import type { StravaLap } from './strava'
import { dayMatchesSport, type DayPlan, type PlanJson } from './weeklyPlan'
import { formatDayTarget, formatMainSetItem, type MainSetItem } from './cyclingPower'
import { formatDurationHuman } from './dateUtils'

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'] as const
const REST_KEYWORDS = ['ruhetag', 'erholung', 'regeneration']

type Sport = 'running' | 'cycling' | 'strength'

function activitySport(type: string): Sport | null {
  if (['Run', 'VirtualRun', 'TrailRun'].includes(type)) return 'running'
  if (['Ride', 'VirtualRide', 'MountainBikeRide', 'GravelRide'].includes(type)) return 'cycling'
  if (['WeightTraining', 'Workout'].includes(type)) return 'strength'
  return null
}

const SPORT_LABEL: Record<Sport, string> = { running: 'Laufen', cycling: 'Rad', strength: 'Kraft' }

function isRest(d: DayPlan): boolean {
  return REST_KEYWORDS.some(k => d.type.toLowerCase().includes(k))
}

function plannedText(d: DayPlan): string {
  if (isRest(d)) return `Ruhetag${d.description ? ` (${d.description})` : ''}`
  const parts = [d.type]
  if (d.intensity) parts.push(d.intensity)
  if (d.duration_min) parts.push(`${d.duration_min} Min`)
  if (d.type.toLowerCase().includes('kraft') && d.description) parts.push(d.description)
  const sets = d.main_set?.map(s => formatMainSetItem(s, d.targets === 'hr')).join('; ')
  if (sets) parts.push(`Intervalle: ${sets}`)
  const target = formatDayTarget(d)
  if (target) parts.push(`Vorgabe ${target}`)
  return parts.join(', ')
}

/** Strava-Runden, deren Dauer zur geplanten Intervalllänge passt (±20 %) — die
 *  eigentlichen Intervalle, ohne Ein-/Ausfahren und Pausen. */
function intervalLaps(a: Activity, sets: MainSetItem[] | undefined): string | null {
  const laps = (a.laps_json as unknown as StravaLap[] | null) ?? []
  if (!sets?.length || !laps.length) return null
  const found = laps.filter(l => sets.some(s => Math.abs(l.elapsed_time - s.minutes * 60) <= s.minutes * 60 * 0.2))
  if (!found.length) return null
  return found
    .map(l => [l.average_watts ? `${Math.round(l.average_watts)} W` : null, l.average_heartrate ? `Ø ${Math.round(l.average_heartrate)} bpm` : null]
      .filter(Boolean).join(' / '))
    .join(', ')
}

function actualText(a: Activity, planned: DayPlan | null): string {
  const time = new Date(a.date).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  const sport = activitySport(a.type)
  const indoorRide = a.type === 'VirtualRide'
  const parts = [`${time} ${a.name} (${sport ? SPORT_LABEL[sport] : a.type}${indoorRide ? ', indoor' : ''}`]
  if (a.duration_s) parts.push(formatDurationHuman(a.duration_s))
  // Indoor-Distanz ist ein Simulationswert der Trainings-App — nicht zeigen, nicht bewerten
  if (!indoorRide && a.distance_m && a.distance_m > 0) parts.push(`${(a.distance_m / 1000).toFixed(1)} km`)
  if (a.avg_hr) parts.push(`Ø ${Math.round(a.avg_hr)} bpm`)
  if (a.max_hr) parts.push(`max ${Math.round(a.max_hr)} bpm`)
  if (a.np_watts) parts.push(`NP Gesamtfahrt ${Math.round(a.np_watts)} W${a.device_watts === false ? ' (geschätzt)' : ''}`)
  let text = parts.join(', ') + ')'
  const laps = planned ? intervalLaps(a, planned.main_set) : null
  if (laps) text += ` — Intervall-Runden: ${laps}`
  if (a.rpe) text += ` — RPE ${a.rpe}/10`
  return text
}

/** Tag für Tag: geplant vs. absolviert, plus feste Kennzahlen. today: Tage danach
 *  gelten als "noch offen" statt "ausgelassen". */
export function buildWeekReviewComparison(
  planJson: PlanJson | null,
  activities: Activity[],
  monday: Date,
  today: Date = new Date(),
): string {
  const todayStart = new Date(today); todayStart.setHours(0, 0, 0, 0)
  const dayIndex = (a: Activity) => {
    const d = new Date(a.date); d.setHours(0, 0, 0, 0)
    return Math.round((d.getTime() - monday.getTime()) / 86400000)
  }
  // Vorgezogen erledigte Tage (_fulfilledBy): die Aktivität gehört zum Plantag, nicht zum Kalendertag
  const fulfilling = new Map<string, string>()
  for (const day of DAYS) {
    const f = planJson?.days?.[day]?._fulfilledBy
    if (f) fulfilling.set(String(f.stravaId), day)
  }

  let plannedCount = 0, done = 0, missed = 0, open = 0, extra = 0
  const lines: string[] = []
  DAYS.forEach((day, idx) => {
    const planned = planJson?.days?.[day] ?? null
    const date = new Date(monday); date.setDate(date.getDate() + idx)
    const onDay = activities
      .filter(a => dayIndex(a) === idx && !fulfilling.has(String(a.strava_id)))
      .sort((a, b) => a.date.localeCompare(b.date))
    const pulledForward = activities.find(a => fulfilling.get(String(a.strava_id)) === day)

    const items: string[] = []
    let matched: Activity | null = null
    if (planned && !isRest(planned)) {
      plannedCount++
      matched = pulledForward ?? onDay.find(a => {
        const s = activitySport(a.type)
        return s != null && dayMatchesSport(planned, s)
      }) ?? null
      if (matched) {
        done++
        items.push(`erfüllt${pulledForward ? ' (vorgezogen)' : ''}: ${actualText(matched, planned)}`)
      } else if (date < todayStart) {
        missed++
        items.push('AUSGELASSEN')
      } else {
        open++
        items.push('noch offen')
      }
    }
    for (const a of onDay) {
      if (a === matched) continue
      extra++
      items.push(`ZUSÄTZLICH, nicht geplant: ${actualText(a, null)}`)
    }
    const plannedLabel = planned ? plannedText(planned) : 'kein Plan'
    lines.push(`- ${day} ${date.getDate()}.${date.getMonth() + 1}.: geplant ${plannedLabel}${items.length ? `\n    ${items.join('\n    ')}` : ''}`)
  })

  const total = done + extra
  return `SOLL/IST JE TAG (von der App zugeordnet — maßgeblich, NICHT selbst neu zählen oder zuordnen):
${lines.join('\n')}

KENNZAHLEN: ${plannedCount} geplante Trainingstage, davon ${done} erfüllt, ${missed} ausgelassen${open ? `, ${open} noch offen` : ''}; ${extra} zusätzliche ungeplante Einheit${extra === 1 ? '' : 'en'}; ${total} absolvierte Einheit${total === 1 ? '' : 'en'} insgesamt.`
}
