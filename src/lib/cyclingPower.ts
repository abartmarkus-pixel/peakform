// Watt-Vorgaben + Indoor/Outdoor für Rad-Plantage (Regelliste Rad v1: F1 Wattzonen
// immer aus der aktuellen FTP, L9 Indoor nach Watt steuern + Obergrenze). Die Watt-
// zahlen rechnet die App selbst — Claude liefert nur Zone + Intervallstruktur.
// Die berechneten Watt werden beim Erzeugen mit in plan_json gespeichert (wie ein
// ausgedruckter Plan): ändert sich die FTP, gilt sie ab dem nächsten erzeugten Plan.

import type { DayPlan, PlanJson } from './weeklyPlan'

export type CyclingZone = 'Z1' | 'Z2' | 'Z3' | 'SS' | 'Z4' | 'Z5' | 'Z6'

// Coggan-Leistungszonen in % FTP; SS = Sweet Spot (88–94 %, Regelliste L4)
export const POWER_ZONES: Record<CyclingZone, { low: number; high: number; label: string }> = {
  Z1: { low: 0,    high: 0.55, label: 'Erholung' },
  Z2: { low: 0.56, high: 0.75, label: 'Grundlage' },
  Z3: { low: 0.76, high: 0.90, label: 'Tempo' },
  SS: { low: 0.88, high: 0.94, label: 'Sweet Spot' },
  Z4: { low: 0.91, high: 1.05, label: 'Schwelle' },
  Z5: { low: 1.06, high: 1.20, label: 'VO2max' },
  Z6: { low: 1.21, high: 1.50, label: 'anaerob' },
}

// Ohne Wattmessung (athletes.has_power_meter = false): Pulszonen aus Max-HF und Ruhe-HF —
// dieselben Zonengrenzen wie beim Laufen (calculateHRZoneBounds() in coachContext.ts,
// Karvonen bzw. ohne Ruhe-HF % der Max-HF), dazu das Gefühl (RPE 1–10). Kurze harte
// Intervalle (Z5/Z6) nur nach Gefühl — der Puls steigt dafür zu träge.

// Gleiche 1–10-Skala wie die RPE-Abfrage nach dem Training (ActivityDetail.tsx)
export const RPE_TEXT: Record<CyclingZone, string> = {
  Z1: 'Gefühl 1–2/10',
  Z2: 'Gefühl 3–4/10',
  Z3: 'Gefühl 5–6/10',
  SS: 'Gefühl 6–7/10',
  Z4: 'Gefühl 7–8/10',
  Z5: 'Gefühl 8–9/10',
  Z6: 'Gefühl 9–10/10',
}

/** Untergrenzen der HF-Zonen 1–5 (wie calculateHRZoneBounds() liefert). */
export type HRZoneBounds = Record<1 | 2 | 3 | 4 | 5, number>

export type CyclingTargets =
  | { mode: 'power'; ftp: number }
  | { mode: 'hr'; bounds: HRZoneBounds }

/** Wattmessung: explizit im Profil, sonst vorhanden genau dann, wenn eine FTP eingetragen ist. */
export function resolveCyclingTargets(
  athlete: { has_power_meter: boolean | null; ftp_watts: number | null },
  hrBounds: HRZoneBounds,
): CyclingTargets | null {
  const hasPower = athlete.has_power_meter ?? athlete.ftp_watts != null
  if (hasPower) return athlete.ftp_watts ? { mode: 'power', ftp: athlete.ftp_watts } : null
  return { mode: 'hr', bounds: hrBounds }
}

// Sweet Spot = obere Hälfte Z3 bis untere Hälfte Z4 (wie 88–94 % FTP bei Watt)
function hrFor(zone: CyclingZone, b: HRZoneBounds): { low: number; high: number } | undefined {
  switch (zone) {
    case 'Z1': return { low: 0, high: b[2] - 1 }
    case 'Z2': return { low: b[2], high: b[3] }
    case 'Z3': return { low: b[3], high: b[4] }
    case 'SS': return { low: Math.round((b[3] + b[4]) / 2), high: Math.round((b[4] + b[5]) / 2) }
    case 'Z4': return { low: b[4], high: b[5] }
    default:   return undefined
  }
}

// Persönliche Leitplanke (Regelliste L9 nennt 2–2,5 h als Faustregel ohne Studie;
// bewusst auf 3 h gesetzt)
export const INDOOR_MAX_MIN = 180

export type MainSetItem = {
  reps: number
  minutes: number
  zone: CyclingZone
  rest_min: number
  // von der App berechnet (applyCyclingPower), nie von Claude — Watt bzw. ohne
  // Wattmessung Puls (Z5/Z6 ohne Puls: nur Gefühl)
  low?: number
  high?: number
  hr_low?: number
  hr_high?: number
}

export function wattRange(zone: CyclingZone, ftp: number): { low: number; high: number } {
  const z = POWER_ZONES[zone]
  return { low: Math.round(z.low * ftp), high: Math.round(z.high * ftp) }
}

export function isCyclingDay(d: DayPlan): boolean {
  const t = d.type.toLowerCase()
  return ['ride', 'radfahren', 'cycling'].some(k => t.includes(k))
}

function dayZone(d: DayPlan): CyclingZone | null {
  const m = /^(Z[1-6]|SS)/i.exec(d.intensity ?? '')
  return m ? (m[1].toUpperCase() as CyclingZone) : null
}

/** Ergänzt alle Rad-Tage um Vorgaben (Gesamteinheit + Intervalle): Watt aus der FTP
 *  bzw. ohne Wattmessung Puls aus der Schwellen-HF (+ Gefühl in der Anzeige).
 *  Ungültige Intervall-Einträge von Claude werden verworfen statt geraten. Ohne
 *  Vorgaben (null) bleiben nur Zonen stehen. */
export function applyCyclingPower(planJson: PlanJson, targets: CyclingTargets | null): PlanJson {
  const days: Record<string, DayPlan> = {}
  for (const [key, d] of Object.entries(planJson.days)) {
    if (!isCyclingDay(d)) { days[key] = d; continue }
    // FTP-Test: Rampe bis zur Erschöpfung — keine Watt-/Puls-Vorgabe aus der (alten) FTP
    if (d.ftp_test) {
      days[key] = { ...d, targets: targets?.mode, power: undefined, hr: undefined, main_set: undefined }
      continue
    }
    const zone = dayZone(d)
    const mainSet = (Array.isArray(d.main_set) ? d.main_set : [])
      .filter(s => s && s.zone in POWER_ZONES && s.reps > 0 && s.minutes > 0)
      .map(s => {
        const hr = targets?.mode === 'hr' ? hrFor(s.zone, targets.bounds) : undefined
        return {
          reps: Math.round(s.reps),
          minutes: s.minutes,
          zone: s.zone,
          rest_min: s.rest_min > 0 ? s.rest_min : 0,
          ...(targets?.mode === 'power' ? wattRange(s.zone, targets.ftp) : {}),
          ...(hr ? { hr_low: hr.low, hr_high: hr.high } : {}),
        }
      })
    days[key] = {
      ...d,
      location: d.location === 'outdoor' ? 'outdoor' : d.location === 'indoor' ? 'indoor' : undefined,
      targets: targets?.mode,
      power: targets?.mode === 'power' && zone ? wattRange(zone, targets.ftp) : undefined,
      hr: targets?.mode === 'hr' && zone ? hrFor(zone, targets.bounds) : undefined,
      main_set: mainSet.length ? mainSet : undefined,
    }
  }
  return { ...planJson, days }
}

/** Harte Prüfung (wie validateConstraints): Indoor-Einheit länger als die Obergrenze. */
export function checkIndoorCap(planJson: PlanJson): string[] {
  return Object.entries(planJson.days)
    .filter(([, d]) => isCyclingDay(d) && d.location === 'indoor' && (d.duration_min ?? 0) > INDOOR_MAX_MIN)
    .map(([key, d]) => `${key}: Indoor-Einheit ${d.duration_min} Min (max. ${INDOOR_MAX_MIN} Min)`)
}

export function formatWatts(r: { low: number; high: number }): string {
  return r.low > 0 ? `${r.low}–${r.high} W` : `bis ${r.high} W`
}

export function formatBpm(r: { low: number; high: number }): string {
  return r.low > 0 ? `${r.low}–${r.high} bpm` : `bis ${r.high} bpm`
}

/** hrMode: Plan ohne Wattmessung — Gefühl immer, Puls wo sinnvoll (Z4: gegen Ende). */
export function formatMainSetItem(s: MainSetItem, hrMode = false): string {
  const rest = s.rest_min ? `, Pause ${s.rest_min} Min` : ''
  const head = `${s.reps} × ${s.minutes} Min ${POWER_ZONES[s.zone].label}`
  if (hrMode) {
    const hr = s.hr_low != null && s.hr_high != null
      ? ` · ${s.zone === 'Z4' ? 'Puls am Ende ' : ''}${formatBpm({ low: s.hr_low, high: s.hr_high })}`
      : ''
    return `${head} · ${RPE_TEXT[s.zone]}${hr}${rest}`
  }
  const watts = s.low != null && s.high != null ? ` @ ${formatWatts({ low: s.low, high: s.high })}` : ''
  return `${head}${watts}${rest}`
}

/** Vorgabe der Gesamteinheit für die Tageskarte — nur bei Fahrten ohne Intervalle
 *  (bei Intervallen stehen die Vorgaben in den Intervall-Zeilen). */
export function formatDayTarget(d: DayPlan): string | null {
  if (d.main_set?.length) return null
  if (d.targets === 'hr') {
    const zone = dayZone(d)
    return [zone ? RPE_TEXT[zone] : null, d.hr ? formatBpm(d.hr) : null].filter(Boolean).join(' · ') || null
  }
  return d.power ? formatWatts(d.power) : null
}

// Sonntag der Woche entscheidet — die Woche, die in den November reicht, zählt schon als Winter
function isWinterWeek(monday: Date): boolean {
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)
  const month = sunday.getMonth() + 1
  return month >= 11 || month <= 2
}

/** Prompt-Abschnitt für Plan-Generierung — Watt-Tabelle fest berechnet, damit Claude
 *  nicht selbst rechnet; Indoor/Outdoor-Standard nach Monat der Planwoche. */
export function buildCyclingPlanRules(targets: CyclingTargets | null, monday: Date): string {
  const winter = isWinterWeek(monday)
  const zones = Object.keys(POWER_ZONES) as CyclingZone[]
  const zoneTable = targets?.mode === 'power'
    ? zones.map(z => `  ${z} ${POWER_ZONES[z].label}: ${formatWatts(wattRange(z, targets.ftp))}`).join('\n')
    : targets?.mode === 'hr'
      ? zones.map(z => `  ${z} ${POWER_ZONES[z].label}: ${hrFor(z, targets.bounds) ? formatBpm(hrFor(z, targets.bounds)!) + ', ' : ''}${RPE_TEXT[z]}`).join('\n')
      : '  (keine FTP im Profil — nur Zonen angeben)'
  const basis = targets?.mode === 'hr'
    ? 'KEINE Wattmessung vorhanden — Steuerung über Puls (Zonen aus Max-/Ruhe-HF) und Gefühl'
    : `FTP ${targets?.mode === 'power' ? targets.ftp : '–'} W`
  return `
RAD-EINHEITEN — PFLICHT:
9. Jede Rad-Einheit hat "location": "indoor" (Rolle/Zwift) oder "outdoor". ${winter
    ? 'Diese Woche liegt im Winter (Nov–Feb): plane Rad-Einheiten standardmäßig indoor.'
    : 'Außerhalb des Winters: lange Ausfahrten outdoor, Intervalle dürfen indoor sein.'}
10. Indoor-Einheiten dauern maximal ${INDOOR_MAX_MIN} Minuten.
11. Zonen (${basis}; von der App berechnet, NICHT selbst umrechnen):
${zoneTable}
12. "intensity" einer Rad-Einheit beginnt mit der Zone der Gesamteinheit ("Z2 Grundlage", "SS Sweet Spot", "Z4 Schwelle" …).
13. Strukturierte Einheiten (Intervalle ab Z3/SS) bekommen "main_set": Liste der Hauptblöcke, z. B. [{"reps": 3, "minutes": 15, "zone": "SS", "rest_min": 5}]. Erlaubte Zonen: Z1, Z2, Z3, SS, Z4, Z5, Z6. Ein- und Ausfahren NICHT in main_set. Lockere Fahrten: "main_set": null.
14. "description" beschreibt NUR den Ablauf der Einheit (z. B. Einfahren, Intervalle, Ausfahren, Schwerpunkt), kurz. KEINE Watt-, Puls- oder Gefühlsangaben und KEINE Sprechtest-Hinweise ("ganze Sätze", "Unterhaltung möglich" o. ä.) — die App zeigt die Intensitätsvorgaben selbst an.
`
}

// ── Wochenaufbau Rad (Regelliste L3 + F5) ──────────────────────────────────
// Nur wenn das A-Ziel ein Radziel ist (Aufruf in WeeklyPlan.tsx generatePlan()).
// Claude wählt die Inhalte, die App prüft das Gerüst: genau eine lange Ausfahrt am
// Wochenende, 1–2 harte Einheiten, nie hart am Tag nach der langen Ausfahrt,
// Wochenstunden laut Profil (±10 %).

const HOURS_TOLERANCE = 0.1

function isHardRide(d: DayPlan): boolean {
  return /^(Z[3-6]|SS)/i.test(d.intensity ?? '')
}

function rideMinutesTarget(hoursPerWeek: number | null, volumeFactor = 1): number | null {
  return hoursPerWeek ? Math.round((hoursPerWeek * 60 * volumeFactor) / 5) * 5 : null
}

// Steigerungsgrenze: Wochenumfang höchstens +10 % über der stärksten tatsächlich
// gefahrenen Woche der letzten 4 Wochen, bis die Profil-Stunden erreicht sind. Die
// stärkste statt der letzten Woche, damit eine Entlastungs-/Krankheitswoche die
// Steigerung nicht zurückwirft. Ohne Fahrten: Einstieg bei 2 h.
const RAMP_FACTOR = 1.1
const RAMP_LOOKBACK_WEEKS = 4
const RAMP_MIN_MINUTES = 120

export function rampedRideHours(
  rides: { date: string; duration_s: number | null }[],
  monday: Date,
  hoursPerWeek: number,
): number {
  const weekMs = 7 * 86400000
  const minutes = new Map<number, number>()
  for (const r of rides) {
    const weeksBack = Math.floor((monday.getTime() - new Date(r.date).getTime()) / weekMs)
    if (weeksBack < 0 || weeksBack >= RAMP_LOOKBACK_WEEKS) continue
    minutes.set(weeksBack, (minutes.get(weeksBack) ?? 0) + (r.duration_s ?? 0) / 60)
  }
  const allowed = Math.max(RAMP_MIN_MINUTES, Math.max(0, ...minutes.values()) * RAMP_FACTOR)
  return Math.min(hoursPerWeek, allowed / 60)
}

// Minuten-Budget fest vorgerechnet — Claude verteilte die Wochenstunden sonst falsch
// (zu wenig, oder ein zusätzlicher Radtag statt längerer Einheiten). Lange Ausfahrt
// ~45 % (in 15-Min-Schritten, indoor gedeckelt). Vom Rest bekommen die harten Einheiten
// zuerst, was ihre Intervalle samt Ein-/Ausfahren brauchen (hardNeeds, mind. aber den
// gleichmäßigen Anteil), die lockeren Fahrten teilen sich den Rest — vorher wurde alles
// gleichmäßig verteilt, und bei niedrigem Umfang wurden die Intervalle dann gekürzt
// (2×15 SS → 2×10), obwohl Zeit von den lockeren Fahrten hätte kommen können.
// Lockere Fahrten nie unter 30 Min (bzw. dem gleichmäßigen Anteil, falls der kleiner ist).
const MIN_EASY_RIDE_MIN = 30

type RideBudget = { long: number; hard: number[]; easy: number }

function rideBudget(rideDays: number, target: number, indoor: boolean, hardNeeds: number[] = []): RideBudget {
  const longRaw = Math.round((target * 0.45) / 15) * 15
  const long = indoor ? Math.min(longRaw, INDOOR_MAX_MIN) : longRaw
  const rest = target - long
  const others = rideDays - 1
  const needs = hardNeeds.slice(0, others)
  const easyCount = others - needs.length
  const equal = rest / others
  let hard = needs.map(n => Math.max(equal, n))
  // Mehr als der gleichmäßige Anteil geht zulasten der lockeren Fahrten — reicht es
  // nicht, wird der Zuschlag der harten Einheiten anteilig gekürzt.
  const maxHardTotal = rest - easyCount * Math.min(MIN_EASY_RIDE_MIN, equal)
  const hardTotal = hard.reduce((a, b) => a + b, 0)
  if (hardTotal > maxHardTotal) {
    const extra = hardTotal - needs.length * equal
    const factor = extra > 0 ? Math.max(0, (maxHardTotal - needs.length * equal) / extra) : 0
    hard = hard.map(h => equal + (h - equal) * factor)
  }
  hard = hard.map(h => Math.round(h))
  const easy = easyCount > 0
    ? Math.round((rest - hard.reduce((a, b) => a + b, 0)) / easyCount / 5) * 5
    : 0
  return { long, hard, easy }
}

/** Minuten, die eine harte Einheit für ihre Intervalle samt Ein-/Ausfahren braucht. */
function sessionNeed(item: Pick<MainSetItem, 'reps' | 'minutes' | 'rest_min'>): number {
  return item.reps * item.minutes + (item.reps - 1) * item.rest_min + WARMUP_COOLDOWN_MIN
}

/** Zeitbedarf der harten Einheiten einer Blockwoche (Eingabe für den Wochenaufbau-Prompt). */
export function blockSessionNeeds(week: CyclingBlockWeek | null): number[] {
  return week ? week.sessions.map(s => sessionNeed(s.item)) : []
}

export function buildCyclingWeekStructureRules(
  rideDays: number,
  hoursPerWeek: number | null,
  monday: Date,
  volumeFactor = 1,
  profileHours: number | null = hoursPerWeek,
  hardNeeds: number[] = [],
): string {
  if (rideDays < 2) return ''
  const target = rideMinutesTarget(hoursPerWeek, volumeFactor)
  const maxHard = rideDays >= 3 ? 2 : 1
  const budget = target ? rideBudget(rideDays, target, isWinterWeek(monday), hardNeeds) : null
  const durationRule = !budget
    ? ''
    : budget.hard.length === 0
      ? `Die übrigen ${rideDays - 1} Rad-Einheiten dauern je ca. ${budget.easy} Min (inkl. Ein-/Ausfahren).`
      : `Die harte(n) Einheit(en) dauern ${budget.hard.map((m, i) => `${budget.hard.length > 1 ? `Nr. ${i + 1}: ` : ''}${m} Min`).join(', ')}`
        + (rideDays - 1 > budget.hard.length ? `, die lockeren Fahrten je ca. ${budget.easy} Min` : '')
        + ' (jeweils inkl. Ein-/Ausfahren).'
  const ramping = hoursPerWeek != null && profileHours != null && hoursPerWeek < profileHours
  const sumNote = ramping
    ? ` (schrittweise Steigerung um max. 10 % pro Woche, Endziel ${profileHours} h laut Profil — diese Woche NICHT mehr)`
    : volumeFactor === 1
      ? ` = ${hoursPerWeek} h laut Profil`
      : ` (${Math.round(volumeFactor * 100)} % von ${hoursPerWeek} h laut Profil)`
  return `
RAD-WOCHENAUFBAU (fest, wird technisch geprüft):
15. Genau ${rideDays} Rad-Tage — mehr Umfang NIE über zusätzliche Tage, nur über die Dauer.
16. Genau EINE lange Ausfahrt: am Samstag oder Sonntag, Z2, die längste Rad-Einheit der Woche${budget ? ` — ${budget.long} Min` : ''}.
17. ${maxHard === 2 ? '1–2' : 'Genau 1'} harte Rad-Einheit(en) (SS/Z3 oder höher), nie am Tag direkt nach der langen Ausfahrt. Alle übrigen Rad-Einheiten Z1/Z2.${budget ? `
18. ${durationRule} Summe ≈ ${target} Min${sumNote}.` : ''}
`
}

export function checkCyclingWeekStructure(
  planJson: PlanJson,
  hoursPerWeek: number | null,
  skipVolumeCheck: boolean,
  volumeFactor = 1,
  expectedHard: number | null = null,
): string[] {
  const order = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
  const rides = order
    .map(key => ({ key, d: planJson.days[key] }))
    .filter((r): r is { key: string; d: DayPlan } => !!r.d && isCyclingDay(r.d))
  if (rides.length < 2) return []

  const issues: string[] = []
  const longest = rides.reduce((a, b) => ((b.d.duration_min ?? 0) > (a.d.duration_min ?? 0) ? b : a))
  if (!['Sa', 'So'].includes(longest.key) || isHardRide(longest.d)) {
    issues.push('Rad: keine lange, lockere Ausfahrt am Wochenende')
  } else {
    const next = planJson.days[order[order.indexOf(longest.key) + 1]]
    if (next && isCyclingDay(next) && isHardRide(next)) issues.push(`Rad: harte Einheit am Tag nach der langen Ausfahrt`)
  }

  const hard = rides.filter(r => isHardRide(r.d)).length
  const maxHard = rides.length >= 3 ? 2 : 1
  if (expectedHard != null ? hard !== Math.min(expectedHard, maxHard) : (hard < 1 || hard > maxHard)) {
    const expected = expectedHard != null ? String(Math.min(expectedHard, maxHard)) : maxHard === 2 ? '1–2' : '1'
    issues.push(`Rad: ${hard} harte Einheiten (vorgesehen: ${expected})`)
  }

  const target = rideMinutesTarget(hoursPerWeek, volumeFactor)
  if (target && !skipVolumeCheck) {
    const total = rides.reduce((sum, r) => sum + (r.d.duration_min ?? 0), 0)
    if (Math.abs(total - target) > target * HOURS_TOLERANCE) {
      const fmt = (min: number) => (min / 60).toLocaleString('de-DE', { maximumFractionDigits: 1 })
      issues.push(`Rad: ${fmt(total)} h statt ${fmt(target)} h geplant`)
    }
  }
  return issues
}

// ── Blockplanung Rad (Regelliste L1, L2, L4–L6, F2/F3) ─────────────────────
// Blöcke rückwärts vom A-Event: Taper 2 Wo., Spezifisch 7, Aufbau 10, davor Grundlage
// (nominal 12 Wo.). Durchgehender 3:1-Rhythmus vor dem Taper (3 Belastungs-, 1 Ent-
// lastungswoche), so gezählt, dass die letzten 3 Wochen vor dem Taper Belastung sind.
// Die Intervall-Inhalte stehen fest pro Block + Stufe; die App setzt sie nach der
// Generierung selbst in die harten Rad-Einheiten ein (wie applyWorkoutRotation()).

export type CyclingPhase = 'readaptation' | 'base' | 'race' | 'taper'

const BLOCK_START: Record<CyclingPhase, number> = { readaptation: 30, base: 18, race: 8, taper: 1 }

// FTP-Test (Rampentest) in festen Entlastungswochen — ausgeruht testen, und jeder neue
// Block rechnet mit frischer FTP: 29/21 in der Grundlage, 13 Mitte Aufbau, 9 Ende Aufbau
// (vor der spezifischen Phase), 5 als Pacing-Basis fürs Rennen; danach keiner mehr (ein
// Test kostet in den letzten Wochen nur Frische). Alle 8 Wochen plus der Blockwechsel —
// persönliche Festlegung, keine Studie. Nur mit Wattmessung (Aufrufer entscheidet).
export const FTP_TEST_WEEKS = new Set([29, 21, 13, 9, 5])
const FTP_TEST_LABEL = 'FTP-Test'
// Rampe ca. 20–25 Min + Ein-/Ausfahren (sessionNeed: 25 + 15 = 40 Min)
const FTP_TEST_ITEM: MainSetItem = { reps: 1, minutes: 25, rest_min: 0, zone: 'Z5' }
export const FTP_TEST_DESCRIPTION = 'Rampentest (z. B. in MyWhoosh): Einfahren, Rampe bis zur Erschöpfung, Ausfahren. Immer dasselbe Testprotokoll verwenden.'
const DELOAD_FACTOR = 0.7
const TAPER_FACTOR = [0.45, 0.6] // Index = Wochen bis Event (Bosquet 2007: −41–60 %)

/** Wochen bis zum Event ab dem Montag der Planwoche (Eventwoche = 0) — fürs Rad die
 *  maßgebliche Zählung für Phase, Entlastung und Stufe. */
export function weeksUntilEventFrom(eventDate: string, monday: Date): number {
  const [y, m, d] = eventDate.split('-').map(Number)
  // erst auf ganze Tage runden (Zeitumstellung = ±1 h), dann in Wochen
  const days = Math.round((new Date(y, m - 1, d).getTime() - monday.getTime()) / 86400000)
  return Math.max(0, Math.floor(days / 7))
}

export function cyclingPhaseFor(weeksUntilEvent: number): CyclingPhase {
  return weeksUntilEvent >= 19 ? 'readaptation' : weeksUntilEvent >= 9 ? 'base' : weeksUntilEvent >= 2 ? 'race' : 'taper'
}

function isDeloadSlot(weeksUntilEvent: number): boolean {
  const k = weeksUntilEvent - 2
  return k >= 0 && k % 4 === 3
}

type Prescription = { label: string; zone: CyclingZone; steps: Omit<MainSetItem, 'zone' | 'low' | 'high'>[] }

const S = (reps: number, minutes: number, rest_min: number) => ({ reps, minutes, rest_min })

// Pro Block die harten Einheiten der Woche (in dieser Reihenfolge auf die harten
// Rad-Tage verteilt) mit ihren Steigerungsstufen
const BLOCK_SESSIONS: Record<CyclingPhase, Prescription[]> = {
  readaptation: [
    { label: 'Sweet Spot', zone: 'SS', steps: [S(2, 15, 5), S(3, 12, 5), S(3, 15, 5), S(2, 20, 5), S(3, 20, 5)] },
  ],
  base: [
    { label: 'Schwelle', zone: 'Z4', steps: [S(3, 10, 5), S(3, 12, 5), S(2, 20, 10), S(3, 15, 5), S(2, 25, 10)] },
    { label: 'VO2max', zone: 'Z5', steps: [S(4, 4, 4), S(5, 4, 4), S(4, 5, 5), S(5, 5, 5), S(4, 6, 6), S(4, 8, 8)] },
  ],
  race: [
    { label: 'Kletterintervalle', zone: 'Z4', steps: [S(3, 8, 5), S(4, 10, 5), S(3, 15, 5), S(3, 20, 5)] },
    { label: 'VO2max (Erhalt)', zone: 'Z5', steps: [S(4, 5, 5)] },
  ],
  taper: [
    { label: 'kurze VO2max-Reize', zone: 'Z5', steps: [S(3, 3, 3)] },
  ],
}

export type CyclingBlockWeek = {
  phase: CyclingPhase
  weeksUntilEvent: number
  deload: boolean
  ftpTest: boolean
  // ftpTest: diese "harte Einheit" ist der FTP-Test (ersetzt die Intervalle der Woche)
  sessions: { label: string; item: MainSetItem; ftpTest?: boolean }[]
  volumeFactor: number
}

/** loadedWeeks: Wochen (als "Wochen bis Event"), in denen wirklich trainiert wurde
 *  (siehe loadedWeeksFromRides). Die Stufe steigt nur mit absolvierten Belastungswochen,
 *  und eine Entlastungswoche gibt es nur nach 3 absolvierten Wochen — sonst gibt es
 *  nichts zu entlasten. null (keine Wochenstunden im Profil): rein kalendarisch.
 *  withFtpTest (nur mit Wattmessung): in den FTP_TEST_WEEKS ersetzt ein FTP-Test die
 *  harten Einheiten der Woche — kalendarisch, auch wenn die Entlastung mangels
 *  absolvierter Wochen ausfällt (die FTP braucht der nächste Block trotzdem). */
export function cyclingBlockWeek(
  weeksUntilEvent: number,
  loadedWeeks: Set<number> | null,
  withFtpTest = false,
): CyclingBlockWeek {
  const phase = cyclingPhaseFor(weeksUntilEvent)
  const loaded = (w: number) => loadedWeeks == null || loadedWeeks.has(w)
  const recentlyLoaded = [1, 2, 3].every(i => loaded(weeksUntilEvent + i))
  const deload = phase !== 'taper' && isDeloadSlot(weeksUntilEvent) && recentlyLoaded

  // Stufe = absolvierte Belastungswochen seit Blockbeginn; Entlastungs-Slots zählen nicht
  let step = 0
  for (let w = BLOCK_START[phase]; w > weeksUntilEvent; w--) if (!isDeloadSlot(w) && loaded(w)) step++

  const ftpTest = withFtpTest && FTP_TEST_WEEKS.has(weeksUntilEvent)
  const prescriptions = deload ? BLOCK_SESSIONS[phase].slice(0, 1) : BLOCK_SESSIONS[phase]
  const sessions = ftpTest
    ? [{ label: FTP_TEST_LABEL, item: FTP_TEST_ITEM, ftpTest: true }]
    : prescriptions.map(p => {
        const s = p.steps[deload ? 0 : Math.min(step, p.steps.length - 1)]
        return { label: p.label, item: { ...s, zone: p.zone } }
      })
  const volumeFactor = phase === 'taper' ? TAPER_FACTOR[weeksUntilEvent] ?? 0.6 : deload ? DELOAD_FACTOR : 1
  return { phase, weeksUntilEvent, deload, ftpTest, sessions, volumeFactor }
}

/** Gruppiert Radfahrten nach Woche ("Wochen bis Event") und liefert die Wochen mit
 *  ≥ 70 % der Profil-Stunden. */
export function loadedWeeksFromRides(
  rides: { date: string; duration_s: number | null }[],
  eventDate: string,
  hoursPerWeek: number,
): Set<number> {
  const minutes = new Map<number, number>()
  for (const r of rides) {
    const d = new Date(r.date)
    const day = (d.getDay() + 6) % 7
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day)
    const w = weeksUntilEventFrom(eventDate, monday)
    minutes.set(w, (minutes.get(w) ?? 0) + (r.duration_s ?? 0) / 60)
  }
  return new Set([...minutes].filter(([, min]) => min >= 0.7 * hoursPerWeek * 60).map(([w]) => w))
}

/** Harte Einheiten auf die verfügbaren Radtage begrenzen — ein Tag bleibt immer für
 *  die lange Ausfahrt (bei 2 Radtagen also nur die erste harte Einheit). */
export function fitBlockToRideDays(week: CyclingBlockWeek, rideDays: number): CyclingBlockWeek {
  return { ...week, sessions: week.sessions.slice(0, Math.max(1, rideDays - 1)) }
}

const WARMUP_COOLDOWN_MIN = 15
const MIN_INTERVAL_MIN = 5

/** Intervalle kürzen, wenn sie samt Ein-/Ausfahren nicht in die geplante Einheit passen —
 *  bei niedrigem Umfang (Steigerungsphase) sind die Einheiten dafür sonst zu kurz. */
export function fitBlockToBudget(
  week: CyclingBlockWeek,
  rideDays: number,
  hoursPerWeek: number | null,
  monday: Date,
): CyclingBlockWeek {
  const target = rideMinutesTarget(hoursPerWeek, week.volumeFactor)
  if (!target || rideDays < 2) return week
  const { hard } = rideBudget(rideDays, target, isWinterWeek(monday), blockSessionNeeds(week))
  return {
    ...week,
    sessions: week.sessions.map((s, i) => {
      if (i >= hard.length || s.ftpTest) return s
      const available = hard[i] - WARMUP_COOLDOWN_MIN
      const { reps, minutes, rest_min } = s.item
      const pauses = (reps - 1) * rest_min
      if (reps * minutes + pauses <= available) return s
      const fit = Math.max(MIN_INTERVAL_MIN, Math.floor((available - pauses) / reps))
      return { ...s, item: { ...s.item, minutes: Math.min(minutes, fit) } }
    }),
  }
}

export function buildCyclingBlockRules(week: CyclingBlockWeek, rideDays: number): string {
  const easy = rideDays - 1 - week.sessions.length
  const lines = week.sessions.map((s, i) => s.ftpTest
    ? `- Harte Einheit ${i + 1}: ${s.label} (Rampentest, ca. ${sessionNeed(s.item)} Min inkl. Ein-/Ausfahren) — intensity "${s.item.zone} ${s.label}", "main_set": null. Am Tag davor keine harte Einheit und kein Krafttraining.`
    : `- Harte Einheit ${i + 1}: ${s.label} — ${s.item.reps} × ${s.item.minutes} Min ${s.item.zone}, Pause ${s.item.rest_min} Min (intensity "${s.item.zone} ${s.label}")`)
  const note = week.phase === 'taper'
    ? 'TAPER-WOCHE: Umfang deutlich reduziert, die kurzen harten Reize bleiben (nicht streichen).'
    : week.deload
      ? 'ENTLASTUNGSWOCHE: ca. 30 % weniger Umfang, nur EINE harte Einheit auf der niedrigsten Stufe.'
      : 'Belastungswoche.'
  const testNote = week.ftpTest
    ? '\nFTP-TEST-WOCHE: Die einzige harte Einheit ist ein FTP-Test (ersetzt die Intervalle). Möglichst ausgeruht, nicht am Tag nach der langen Ausfahrt.'
    : ''
  return `
RAD-BLOCKPLAN (fest, von der App berechnet — ${week.weeksUntilEvent} Wochen bis zum Event):
${note}${testNote}
Die ${rideDays} Rad-Tage dieser Woche sind GENAU: 1× lange Ausfahrt (Z2, Sa/So) + ${week.sessions.length}× harte Einheit${easy > 0 ? ` + ${easy}× lockere Fahrt (Z1/Z2)` : ' (keine weitere lockere Fahrt)'} — keine weiteren Rad-Tage.
Harte Einheiten, in dieser Reihenfolge über die Woche verteilt:
${lines.join('\n')}
Übernimm Zone und Intervallstruktur exakt als "main_set" — die App setzt sie nach der Generierung ohnehin fest ein.
`
}

/** Setzt die fest vorgegebenen Intervalle der Reihe nach in die harten Rad-Tage ein
 *  (Claude legt nur fest, AN WELCHEN Tagen). Watt berechnet danach applyCyclingPower(). */
export function applyCyclingBlock(planJson: PlanJson, week: CyclingBlockWeek): PlanJson {
  const order = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']
  const days = { ...planJson.days }
  const hardKeys = order.filter(k => days[k] && isCyclingDay(days[k]) && isHardRide(days[k]))
  hardKeys.slice(0, week.sessions.length).forEach((k, i) => {
    const { label, item, ftpTest } = week.sessions[i]
    if (ftpTest) {
      // Test-Dauer fest (Rampe dauert, so lange sie dauert) — Claudes Dauer wird ignoriert
      days[k] = {
        ...days[k], intensity: `${item.zone} ${label}`, main_set: undefined,
        duration_min: sessionNeed(item), description: FTP_TEST_DESCRIPTION, ftp_test: true,
      }
      return
    }
    // Dauer nie kürzer als die Intervalle samt Ein-/Ausfahren (falls Claude sie zu knapp setzt)
    const duration_min = Math.max(days[k].duration_min ?? 0, sessionNeed(item))
    days[k] = { ...days[k], intensity: `${item.zone} ${label}`, main_set: [item], duration_min, ftp_test: undefined }
  })
  return { ...planJson, days }
}
