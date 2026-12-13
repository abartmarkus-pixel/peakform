import { supabase, type Activity, type Athlete, type FixedRestDay, type SportConfig, type EquipmentConfig, type AestheticGoals } from './supabase'
import { activeFixedRestDay, fixedRestDayRule } from './weeklyPlan'
import { getISOMonday, toDateStr, toLocalDateStr, toLocalWeekdayDateStr, toLocalWeekdayDateTimeStr, relativeDayLabel } from './dateUtils'
import { cyclingPhaseFor, weeksUntilEventFrom } from './cyclingPower'
import { fetchRelevantIllness, illnessPromptLine } from './illness'
import { buildOuraContextSection } from './oura'

const WEEKDAY_ORDER = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']

/** Ergänzt die Mo–So-Tageskürzel im plan_json.days-Objekt um das jeweilige Kalenderdatum,
 *  damit Claude Wochentag↔Datum nicht selbst umrechnen muss. */
export function planJsonWithDates(planJson: unknown, monday: Date): unknown {
  if (!planJson || typeof planJson !== 'object') return planJson
  const pj = planJson as Record<string, unknown>
  const days = pj.days as Record<string, unknown> | undefined
  if (!days || typeof days !== 'object') return planJson

  const datedDays: Record<string, unknown> = {}
  for (const [label, value] of Object.entries(days)) {
    const idx = WEEKDAY_ORDER.indexOf(label)
    if (idx === -1) {
      datedDays[label] = value
      continue
    }
    const d = new Date(monday)
    d.setDate(d.getDate() + idx)
    datedDays[`${label} ${toLocalDateStr(d)}`] = value
  }
  return { ...pj, days: datedDays }
}

// ── helpers ────────────────────────────────────────────────────────────────

/** Returns the local YYYY-MM-DD string for the Monday of the given date. */
function mondayOf(date: Date): string {
  const d = getISOMonday(date)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** Returns a human-readable countdown string (e.g. "17 Wochen 3 Tage"). */
function countdown(dateStr: string): string {
  const totalDays = Math.ceil((new Date(dateStr).getTime() - Date.now()) / (24 * 60 * 60 * 1000))
  if (totalDays <= 0) return 'vergangen'
  return `${totalDays} ${totalDays === 1 ? 'Tag' : 'Tage'}`
}

function fmt(n: number | null | undefined, decimals = 0): string {
  return n != null ? n.toFixed(decimals) : '—'
}

function avg(arr: number[]): number {
  return arr.reduce((a, b) => a + b, 0) / arr.length
}

// ── exported coach-prompt helpers ─────────────────────────────────────────

export type PhaseResult = { phase: string; label: string; description: string; progressPct: number | null }

const PHASE_LABELS: Record<string, Omit<PhaseResult, 'progressPct'>> = {
  readaptation: {
    phase: 'readaptation',
    label: 'Phase 1 — Readaptation',
    description: 'Sehnen, Gelenke und Laufmuskulatur readaptieren',
  },
  base: {
    phase: 'base',
    label: 'Phase 2 — Grundlagenaufbau',
    description: 'Kilometerzahl aufbauen, aerobe Effizienz verbessern',
  },
  race: {
    phase: 'race',
    label: 'Phase 3 — Wettkampfvorbereitung',
    description: 'Wettkampfspezifisches Training, Zieltempo',
  },
  taper: {
    phase: 'taper',
    label: 'Phase 4 — Taper',
    description: 'Frische aufbauen, Wettkampfbereitschaft maximieren',
  },
}

/** [Wochen-bis-Event bei Phasenbeginn, bei Phasenende] — dieselben Schwellen wie in
 *  calculateSeasonPhase() unten, hier zusätzlich als Intervall für die Fortschrittsanzeige.
 *  readaptation hat rechnerisch keinen fixen Start (alles ab 10 Wochen); nutzt hier
 *  dieselbe 4-Wochen-Breite wie die Nachbarphasen als Anzeige-Konvention. */
const PHASE_WEEK_BOUNDS: Record<string, [start: number, end: number]> = {
  readaptation: [14, 10],
  base: [10, 6],
  race: [6, 2],
  taper: [2, 0],
}

// Rad: Grundlage nominal 12 Wo. / Aufbau 10 / Spezifisch 7 / Taper 2 (Regelliste L1)
const PHASE_WEEK_BOUNDS_CYCLING: Record<string, [start: number, end: number]> = {
  readaptation: [31, 19],
  base: [19, 9],
  race: [9, 2],
  taper: [2, 0],
}

/** Rad-Variante von PHASE_LABELS — dieselben 4 Phasen-Keys (identische Zeitgrenzen,
 *  identisch mit season_phase_override-Werten), aber ohne die lauf-spezifische
 *  Wortwahl ("Sehnen/Laufmuskulatur readaptieren" o.ä.), die bei einem reinen Rad-Ziel
 *  inhaltlich nicht passt. Nur genutzt, wenn das A-Ziel sport_type "Radfahren" ist
 *  (siehe calculateSeasonPhase()-Aufrufer). */
const PHASE_LABELS_CYCLING: Record<string, Omit<PhaseResult, 'progressPct'>> = {
  readaptation: {
    phase: 'readaptation',
    label: 'Phase 1 — Grundlage',
    description: 'Aerobe Basis aufbauen, überwiegend lockeres Fahren (Z2)',
  },
  base: {
    phase: 'base',
    label: 'Phase 2 — Aufbau',
    description: 'Schwellen-/VO2max-Intervalle einführen, Formaufbau',
  },
  race: {
    phase: 'race',
    label: 'Phase 3 — Wettkampfvorbereitung',
    description: 'Renn-spezifische Belastung (z. B. Kletterintervalle bei Höhenmeter-Events)',
  },
  taper: {
    phase: 'taper',
    label: 'Phase 4 — Taper',
    description: 'Volumen reduzieren, Frische aufbauen, Intensität beibehalten',
  },
}

/** Wochen bis zum Event als Eingabe für calculateSeasonPhase() — einzige Stelle, an der
 *  diese Zählung festgelegt ist. Rad: ganze Wochen vom Montag der Woche (Default: aktuelle
 *  Woche) bis zur Eventwoche, identisch mit dem Rad-Blockplan in generatePlan() — sonst
 *  nannten Coach/Badge in der Übergangswoche eine andere Phase als der Plan (realer Fall:
 *  Plan "Aufbau" mit Schwelle/VO2max, Coach-Analyse am Mo/Di derselben Woche noch
 *  "Grundlage", weil gerundet ab jetzt gezählt). Andere Sportarten: unverändert gerundet
 *  ab jetzt (monday wird ignoriert). */
export function weeksUntilEventForPhase(
  eventDate: string,
  sportType: string | null | undefined,
  monday: Date = getISOMonday(new Date()),
): number {
  if (sportType === 'Radfahren') return weeksUntilEventFrom(eventDate, monday)
  return Math.round((new Date(eventDate).getTime() - Date.now()) / (7 * 24 * 60 * 60 * 1000))
}

/** Bestimmt die aktuelle Saison-Phase aus Wochen bis A-Event oder manuellem Override.
 *  progressPct: wie weit die Phase bereits durchlaufen ist (0-100), rein aus dem
 *  Wochen-Countdown berechnet. Bei manuellem Override gibt es keine Zeitbasis dafür → null.
 *  sportType: season_goals.sport_type des A-Ziels (z. B. "Radfahren", "Laufen") — wählt
 *  nur den Beschreibungstext (PHASE_LABELS vs. PHASE_LABELS_CYCLING), die Zeitgrenzen
 *  selbst sind sportartunabhängig identisch. Ohne Angabe (oder jeder andere Wert als
 *  "Radfahren") bleibt das bisherige, ursprünglich für Laufen geschriebene Wording. */
export function calculateSeasonPhase(
  weeksUntilEvent: number,
  override: string | null,
  sportType?: string | null,
): PhaseResult {
  const labels = sportType === 'Radfahren' ? PHASE_LABELS_CYCLING : PHASE_LABELS
  if (override && labels[override]) return { ...labels[override], progressPct: null }

  // Rad: längere Blöcke aus der Regelliste (siehe cyclingPhaseFor() in cyclingPower.ts)
  if (sportType === 'Radfahren') {
    const key = cyclingPhaseFor(weeksUntilEvent)
    const [start, end] = PHASE_WEEK_BOUNDS_CYCLING[key]
    const progressPct = Math.min(100, Math.max(0, ((start - weeksUntilEvent) / (start - end)) * 100))
    return { ...labels[key], progressPct }
  }

  const key =
    weeksUntilEvent >= 10 ? 'readaptation' :
    weeksUntilEvent >= 6  ? 'base' :
    weeksUntilEvent >= 2  ? 'race' :
    'taper'
  const [start, end] = PHASE_WEEK_BOUNDS[key]
  const progressPct = Math.min(100, Math.max(0, ((start - weeksUntilEvent) / (start - end)) * 100))
  return { ...labels[key], progressPct }
}

// ── Trainingsphilosophie aus verfügbarer Wochenstundenzahl ─────────────────

export type TrainingPhilosophy = {
  key: 'polarized' | 'efficiency'
  label: string
  description: string
}

/** Stundenschwelle, ab der genug Zeit für einen polarisierten Ansatz (viel lockeres
 *  Volumen + wenig, dafür harte Intervalle) da ist — darunter ist ein effizienzfokussierter
 *  Ansatz (mehr Tempo-/Schwellenarbeit bei weniger Gesamtvolumen) je Zeiteinheit wirksamer.
 *  Laufen niedriger angesetzt als Rad: höhere Gelenk-/Sehnenbelastung pro Stunde erlaubt
 *  bei begrenzter Zeit weniger zusätzliches lockeres Volumen als beim (Impact-freien) Rad. */
const PHILOSOPHY_HOURS_THRESHOLD: Record<'cycling' | 'running', number> = {
  cycling: 8,
  running: 5,
}

const PHILOSOPHY_TEXT: Record<'cycling' | 'running', Record<'polarized' | 'efficiency', TrainingPhilosophy>> = {
  cycling: {
    polarized: {
      key: 'polarized',
      label: 'Polarisiert (80/20)',
      description: '~80% der Trainingszeit locker (Z1/Z2), ~20% hart (Z4/Z5) — Tempo/Sweet-Spot (Z3) bewusst minimieren.',
    },
    efficiency: {
      key: 'efficiency',
      label: 'Sweet-Spot-Base',
      description: 'Gezielte Sweet-Spot-/Tempo-Blöcke (oberer Z3-Bereich) statt hohem Grundlagenvolumen — mehr Trainingsreiz pro Zeiteinheit bei begrenzter Wochenstundenzahl.',
    },
  },
  running: {
    polarized: {
      key: 'polarized',
      label: 'Polarisiert (80/20)',
      description: '~80% der Laufzeit locker (Z1/Z2), ~20% hart (Z4/Z5) — wenig Tempo im Schwellenbereich (Z3).',
    },
    efficiency: {
      key: 'efficiency',
      label: 'Schwellen-fokussiert',
      description: 'Mehr Tempo-/Schwellenläufe (Z3/Z4) bei begrenztem Wochenumfang statt hohem lockerem Kilometervolumen.',
    },
  },
}

/** Wählt die Trainingsphilosophie aus der vom Athleten angegebenen Wochenstundenzahl
 *  (SportConfig.hours_per_week) für die jeweilige Sportart. Gibt null zurück, wenn keine
 *  Stundenzahl hinterlegt ist — Aufrufer injiziert dann keine philosophie-spezifische Regel
 *  in den Plan-Prompt, statt aus fehlender Information zu raten. */
export function determineTrainingPhilosophy(
  sportType: 'cycling' | 'running',
  hoursPerWeek: number | null | undefined,
): TrainingPhilosophy | null {
  if (hoursPerWeek == null) return null
  const threshold = PHILOSOPHY_HOURS_THRESHOLD[sportType]
  const key = hoursPerWeek >= threshold ? 'polarized' : 'efficiency'
  return PHILOSOPHY_TEXT[sportType][key]
}

export type PhaseProgressNarrative = { text: string }

/** Datenbasierte Beschreibung des Trainingsfortschritts aus echten Läufen, als Ersatz für
 *  die rein kalenderbasierte progressPct aus calculateSeasonPhase() (die nichts über das
 *  tatsächliche Training aussagt, nur über die verstrichene Zeit bis zum Event). Gibt null
 *  zurück, wenn zu wenig Trainingsdaten vorhanden sind — Aufrufer fällt dann auf die
 *  Kalender-Prozentzahl zurück. 'taper' liefert bewusst immer null: die Taper-Phase wird in
 *  der Trainingslehre kalendarisch VOR dem Rennen geplant (Trainingsreduktion), es gibt kein
 *  echtes Datensignal, das sie sinnvoll ersetzen könnte. Nur für Laufen (wie Zonen/Pace-
 *  Referenzen anderswo im Projekt). */
export function calculatePhaseProgressNarrative(
  phaseKey: string,
  runningActivities: Activity[],
  effectiveMaxHR: number,
  restingHR: number | null | undefined,
): PhaseProgressNarrative | null {
  const now = Date.now()
  const DAY = 24 * 60 * 60 * 1000

  if (phaseKey === 'base') {
    const recent = runningActivities.filter(a => now - new Date(a.date).getTime() <= 28 * DAY)
    const earlier = runningActivities.filter(a => {
      const age = now - new Date(a.date).getTime()
      return age > 28 * DAY && age <= 56 * DAY
    })
    if (recent.length < 2 || earlier.length < 2) return null
    const recentKmPerWeek = Math.round(recent.reduce((s, a) => s + (a.distance_m ?? 0), 0) / 1000 / 4)
    const earlierKmPerWeek = Math.round(earlier.reduce((s, a) => s + (a.distance_m ?? 0), 0) / 1000 / 4)
    if (recentKmPerWeek > earlierKmPerWeek * 1.05) {
      return { text: `Dein Laufvolumen ist in den letzten 4 Wochen von ${earlierKmPerWeek} auf ${recentKmPerWeek} km pro Woche gestiegen.` }
    }
    if (recentKmPerWeek < earlierKmPerWeek * 0.95) {
      return { text: `Dein Laufvolumen ist in den letzten 4 Wochen von ${earlierKmPerWeek} auf ${recentKmPerWeek} km pro Woche gesunken.` }
    }
    return { text: `Dein Laufvolumen ist mit rund ${recentKmPerWeek} km pro Woche stabil geblieben.` }
  }

  if (phaseKey === 'race') {
    const recent = runningActivities.filter(a => now - new Date(a.date).getTime() <= 28 * DAY && a.avg_hr != null)
    if (recent.length < 3) return null
    const bounds = calculateHRZoneBounds(effectiveMaxHR, restingHR)
    const tempoCount = recent.filter(a => (a.avg_hr ?? 0) >= bounds[3]).length
    return { text: `In den letzten 4 Wochen liefst du ${tempoCount} von ${recent.length} Läufen im Tempo- oder Schwellenbereich.` }
  }

  if (phaseKey === 'readaptation') {
    const sorted = [...runningActivities].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    let longestGapDays = 0
    let gapEndDate: string | null = null
    for (let i = 1; i < sorted.length; i++) {
      const gapDays = (new Date(sorted[i].date).getTime() - new Date(sorted[i - 1].date).getTime()) / DAY
      if (gapDays > longestGapDays) { longestGapDays = gapDays; gapEndDate = sorted[i].date }
    }
    if (longestGapDays < 14 || !gapEndDate) return null
    const daysSinceReturn = Math.round((now - new Date(gapEndDate).getTime()) / DAY)
    if (daysSinceReturn > 30) return null
    return {
      text: `Du bist vor ${daysSinceReturn} ${daysSinceReturn === 1 ? 'Tag' : 'Tagen'} nach einer ${Math.round(longestGapDays)}-tägigen Trainingspause wieder eingestiegen.`,
    }
  }

  return null
}

/** Berechnet die Z2-HF-Grenzen als Zahlen. Karvonen-Methode wenn restingHR vorhanden. */
export function calculateZ2HRRange(maxHR: number, restingHR?: number | null): { min: number; max: number } {
  if (restingHR) {
    const hrr = maxHR - restingHR
    return { min: Math.round(hrr * 0.60 + restingHR), max: Math.round(hrr * 0.75 + restingHR) }
  }
  return { min: Math.round(maxHR * 0.70), max: Math.round(maxHR * 0.81) }
}

/** Untere bpm-Grenze jeder HF-Zone (1-5). Gemeinsame Basis für calculateHRZones()
 *  (Text fürs Coach-Prompt) und den Stimulus-Check (Ist-HF vs. Soll-Zone einer
 *  geplanten Einheit) — beide dürfen nicht divergierende Formeln verwenden. */
export function calculateHRZoneBounds(maxHR: number, restingHR?: number | null): Record<1 | 2 | 3 | 4 | 5, number> {
  const z2 = calculateZ2HRRange(maxHR, restingHR)
  if (restingHR) {
    const hrr = maxHR - restingHR
    return {
      1: 0,
      2: z2.min,
      3: z2.max,
      4: Math.round(hrr * 0.85 + restingHR),
      5: Math.round(hrr * 0.92 + restingHR),
    }
  }
  return {
    1: 0,
    2: z2.min,
    3: z2.max,
    4: Math.round(maxHR * 0.90),
    5: Math.round(maxHR * 0.96),
  }
}

/** Berechnet HF-Zonen-Text aus Max HF. Karvonen-Methode wenn restingHR vorhanden. */
export function calculateHRZones(maxHR: number, restingHR?: number | null): string {
  const b = calculateHRZoneBounds(maxHR, restingHR)
  const karvonenNote = restingHR ? `\n(Karvonen-Methode, Ruhe-HF ${restingHR} bpm)` : ''
  return [
    `Z1 Regeneration:    < ${b[2]} bpm`,
    `Z2 Grundlage:       ${b[2]}–${b[3]} bpm`,
    `Z3 Tempo:           ${b[3]}–${b[4]} bpm`,
    `Z4 Schwelle:        ${b[4]}–${b[5]} bpm`,
    `Z5 VO2max:          > ${b[5]} bpm`,
  ].join('\n') + karvonenNote
}

/** Löst effektive Max-HF (gemessen ODER Tanaka-Schätzung aus Geburtsjahr, Default
 *  182 bpm) und Ruhe-HF eines Athleten auf. Gemeinsame Basis für buildCoachSystemPrompt()
 *  (Prompt-Text) und den Stimulus-Check (Zonen-Grenzen für Ist/Soll-Vergleich) — vorher
 *  nur inline in buildCoachSystemPrompt() dupliziert. */
export function resolveHRProfile(
  athlete: Pick<Athlete, 'max_hr' | 'resting_hr' | 'birth_year'>,
): { effectiveMaxHR: number; restingHR: number | null } {
  const age = athlete.birth_year ? new Date().getFullYear() - athlete.birth_year : null
  // Tanaka et al. (2001), präziser für Ausdauersportler als 220-Alter
  const estimatedMaxHR = age ? Math.round(208 - (0.7 * age)) : null
  const effectiveMaxHR = (athlete.max_hr ?? estimatedMaxHR) ?? 182
  const restingHR = athlete.resting_hr ?? null
  return { effectiveMaxHR, restingHR }
}

/**
 * Berechnet die tatsächliche Z2-Pace aus echten Läufen mit HF im Z2-Bereich —
 * distanzgewichteter Durchschnitt (nicht Mittelwert der Einzel-Paces), damit
 * längere Läufe stärker einfließen. Mindestens 3 qualifizierende Läufe nötig,
 * sonst Fallback auf die formelbasierte Berechnung (siehe calculatePaceReference()).
 */
export function calculateDynamicZ2Pace(
  runningActivities: Activity[],
  hrZoneMin: number,
  hrZoneMax: number,
): { paceSecPerKm: number; basedOnRuns: number } | null {
  const qualifying = runningActivities
    .filter(a => a.avg_hr != null && a.avg_hr <= hrZoneMax + 3 && a.avg_hr >= hrZoneMin - 5)
    .filter(a => a.distance_m && a.duration_s)
    .slice(0, 8)

  if (qualifying.length < 3) return null

  const totalDistanceKm = qualifying.reduce((sum, a) => sum + a.distance_m! / 1000, 0)
  const totalDurationSec = qualifying.reduce((sum, a) => sum + a.duration_s!, 0)
  const paceSecPerKm = totalDurationSec / totalDistanceKm

  return { paceSecPerKm, basedOnRuns: qualifying.length }
}

/**
 * Berechnet Pace-Referenz aus 5k-Bestzeit (Sekunden) und Event-Distanz (km).
 * Zielpace und Schwellenpace sind Zielwerte für ein zukünftiges Event und
 * bleiben immer formelbasiert aus der 5k-PB. Die Z2-Trainingspace nutzt
 * stattdessen `dynamicZ2` (aus `calculateDynamicZ2Pace()`), sobald genug
 * echte Läufe vorliegen — sonst Fallback auf dieselbe Formel wie bisher.
 * `best5kSource`: kennzeichnet Zielpace/Schwellenpace, wenn `best5kSeconds` nicht aus
 * der manuell im Profil eingetragenen PB stammt — 'strava' (Stravas eigener
 * best_efforts/pr_rank-Wert, siehe saveStravaPrsIfPresent() in strava.ts) oder
 * 'estimated' (Riegel-Schätzung aus estimateBest5kFromActivities(), nur wenn Strava
 * selbst keinen 5k-Effort liefert).
 */
export function calculatePaceReference(
  best5kSeconds: number | null,
  targetEventKm: number,
  dynamicZ2?: { paceSecPerKm: number; basedOnRuns: number } | null,
  best5kSource?: 'estimated' | 'strava',
): string {
  if (!best5kSeconds) return 'Noch keine 5k Bestzeit hinterlegt.'
  const pacePerKm = best5kSeconds / 5
  const formatPace = (s: number) =>
    `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`

  const z2Line = dynamicZ2
    ? `Z2 Trainingspace:   ${formatPace(dynamicZ2.paceSecPerKm - 15)}–${formatPace(dynamicZ2.paceSecPerKm + 15)} min/km (aus deinen letzten ${dynamicZ2.basedOnRuns} Läufen berechnet, nicht aus 5k-PB geschätzt)`
    : `Z2 Trainingspace:   ${formatPace(Math.round(pacePerKm * 1.15))}–${formatPace(Math.round(pacePerKm * 1.30))} min/km (deutlich langsamer als gefühlt nötig)`

  const estimateNote = best5kSource === 'strava'
    ? ' (Strava-PR, keine eigene 5k-Bestzeit im Profil hinterlegt)'
    : best5kSource === 'estimated'
    ? ' (geschätzt aus deinen letzten Läufen, keine eigene 5k-Bestzeit hinterlegt)'
    : ''

  return [
    `Zielpace ${targetEventKm}k:    ${formatPace(Math.round(pacePerKm * 0.98))}–${formatPace(Math.round(pacePerKm * 1.05))} min/km${estimateNote}`,
    z2Line,
    `Schwellenpace:      ${formatPace(Math.round(pacePerKm * 0.92))}–${formatPace(Math.round(pacePerKm * 0.97))} min/km${estimateNote}`,
  ].join('\n')
}

// Peter Riegel (1977): "Athletic Records and Human Endurance" — Standardformel, um eine
// Zeit über eine Distanz auf eine andere Distanz hochzurechnen. Je größer der Abstand
// zwischen den beiden Distanzen, desto unsicherer die Hochrechnung (siehe gapRatio in
// estimateGoalFinishTime()) — das ist eine Eigenschaft der Sportwissenschaft, keine
// Modellierungsschwäche hier.
function riegelProject(seconds: number, fromKm: number, toKm: number): number {
  return seconds * Math.pow(toKm / fromKm, 1.06)
}

// Von Strava selbst erkannte Bestzeiten (best_efforts/pr_rank, siehe strava.ts) je
// Standarddistanz → Kilometer. Namen exakt wie von der Strava-API geliefert
// (lowercased). Gemeinsame Basis für saveStravaPrsIfPresent() (strava.ts, was beim
// Speichern akzeptiert wird) und estimateGoalFinishTime() (welche Distanz als
// Rechen-Anker in Frage kommt).
export const STANDARD_DISTANCES_KM: Record<string, number> = {
  '1k': 1,
  '1 mile': 1.60934,
  '2 mile': 3.21869,
  '5k': 5,
  '10k': 10,
  '15k': 15,
  '10 mile': 16.0934,
  '20k': 20,
  'half-marathon': 21.0975,
  '30k': 30,
  'marathon': 42.195,
}

/**
 * Schätzt eine 5k-Äquivalenzzeit aus echten Lauf-Aktivitäten (Riegel-Formel),
 * für Athleten ohne eigene `best_5k_seconds`-Angabe. Ab 3 qualifizierenden
 * Läufen (gleiche Mindestanzahl wie `calculateDynamicZ2Pace()`); wählt den Lauf
 * mit der höchsten relativen Anstrengung als Referenz (höchste Ø-HF, falls
 * vorhanden — sonst kürzeste Distanz ≥ 2 km als Anstrengungs-Proxy). Cappt auf
 * Läufe zwischen 2 km und 25 km, um absurde Extrapolationen zu vermeiden.
 */
export function estimateBest5kFromActivities(
  runningActivities: Activity[],
): { estimatedSeconds: number; basedOnRunId: string; basedOnDate: string } | null {
  const qualifying = runningActivities
    .filter(a => a.distance_m && a.duration_s)
    .filter(a => a.distance_m! / 1000 >= 2 && a.distance_m! / 1000 <= 25)

  if (qualifying.length < 3) return null

  const withHr = qualifying.filter(a => a.avg_hr != null)
  const ref = withHr.length
    ? withHr.reduce((best, a) => (a.avg_hr! > best.avg_hr! ? a : best))
    : qualifying.reduce((best, a) => (a.distance_m! < best.distance_m! ? a : best))

  const refKm = ref.distance_m! / 1000
  const estimatedSeconds = Math.round(riegelProject(ref.duration_s!, refKm, 5))

  return { estimatedSeconds, basedOnRunId: ref.id, basedOnDate: ref.date }
}

export type GoalFinishEstimate = {
  estimatedSeconds: number
  method: 'efficiency' | 'distance_anchor'
  confidence: 'hoch' | 'mittel' | 'niedrig'
  basisText: string
}

// Schätzt die Zielzeit für eine beliebige Renndistanz (z.B. das season_goals-Ziel) rein
// aus real erbrachten Leistungen — nie erfunden, nie über einen Claude-Call geschätzt.
// Kandidaten sind (a) von Strava selbst erkannte Bestzeiten je Standarddistanz
// (strava_prs, siehe strava.ts) und (b) echte Trainingsläufe ≥ 3 km. Gewählt wird IMMER
// der Kandidat, dessen Distanz der Zieldistanz am nächsten kommt (kleinstes gapRatio) —
// unabhängig davon, ob es eine Bestzeit oder ein normaler Trainingslauf war; welche
// Quelle es war, steht transparent im Ergebnis, damit sich niemand auf einen
// Trainingstempo-Lauf verlässt, der wie ein Maximaleffort aussieht. Riegel-Formel
// überbrückt nur die verbleibende Distanz-Lücke zum Ziel — je kleiner die Lücke, desto
// zuverlässiger. Ist der nächstgelegene Kandidat mehr als 6x von der Zieldistanz
// entfernt, ist die Hochrechnung nicht mehr aussagekräftig — dann lieber gar keinen
// Wert zeigen als eine Zahl, die faktisch geraten wäre.
//
// Nur der Fallback, wenn estimateGoalFinishTimeFromEfficiency() (weiter unten) keine
// verlässliche Schätzung liefern kann — die nimmt gar nicht erst nur die nächstgelegene
// Distanz, sondern rechnet über die Tempo-Puls-Effizienz, was auch aus einem bewusst
// ruhig gelaufenen Grundlagenlauf eine belastbare Schätzung macht.
export function estimateGoalFinishTime(
  goalKm: number,
  stravaPrs: Record<string, { seconds: number; at: string }> | null,
  runningActivities: Activity[],
): GoalFinishEstimate | null {
  type Candidate = { km: number; seconds: number; source: 'strava_pr' | 'training_run'; label: string; date: string }
  const candidates: Candidate[] = []

  for (const [name, pr] of Object.entries(stravaPrs ?? {})) {
    const km = STANDARD_DISTANCES_KM[name.toLowerCase()]
    if (km && pr?.seconds) candidates.push({ km, seconds: pr.seconds, source: 'strava_pr', label: name, date: pr.at })
  }
  for (const a of runningActivities) {
    if (!a.distance_m || !a.duration_s || a.distance_m / 1000 < 3) continue
    candidates.push({ km: a.distance_m / 1000, seconds: a.duration_s, source: 'training_run', label: 'Trainingslauf', date: a.date })
  }

  if (candidates.length === 0) return null

  const withGap = candidates.map(c => ({ ...c, gapRatio: Math.max(c.km, goalKm) / Math.min(c.km, goalKm) }))
  const anchor = withGap.sort((a, b) => a.gapRatio - b.gapRatio || (a.source === 'strava_pr' ? -1 : 1))[0]

  if (anchor.gapRatio > 6) return null

  const estimatedSeconds = Math.round(riegelProject(anchor.seconds, anchor.km, goalKm))
  const confidence: GoalFinishEstimate['confidence'] =
    anchor.gapRatio <= 1.5 ? 'hoch' : anchor.gapRatio <= 3 ? 'mittel' : 'niedrig'

  const dateStr = new Date(anchor.date).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })
  const kmStr = anchor.km % 1 === 0 ? `${anchor.km} km` : `${anchor.km.toFixed(1)} km`
  const basisText = anchor.source === 'strava_pr'
    ? `Basierend auf deiner ${kmStr}-Bestzeit vom ${dateStr}`
    : `Basierend auf deinem ${kmStr}-Trainingslauf vom ${dateStr}`

  return { estimatedSeconds, method: 'distance_anchor', confidence, basisText }
}

// ── Tempo-Puls-Effizienz-Schätzung (VO2max-Modell) ─────────────────────────
//
// Löst genau das Problem der reinen Distanz-Hochrechnung oben: die nimmt den
// nächstgelegenen echten Lauf, egal wie hart er gelaufen wurde — in einer bewusst
// ruhig gehaltenen Grundlagenphase liefert das systematisch zu langsame Schätzungen,
// weil dort kein Lauf ein echter Maximaleinsatz war. Diese Methode braucht KEINEN
// Maximaleinsatz: aus dem Verhältnis von Tempo zu Herzfrequenz während eines ganz
// normalen, durchgehenden Laufs lässt sich die aktuelle aerobe Fitness ablesen (exakt
// das Prinzip, das Garmin/COROS für ihre Fitness-Schätzung nutzen) — unabhängig davon,
// wie hart gelaufen wurde, solange der Puls dabei in einem aussagekräftigen Bereich lag.
//
// Zwei unabhängig veröffentlichte, nicht selbst hergeleitete Formeln:
// (1) Daniels & Gilbert (1979, "Oxygen Power"): Sauerstoffkosten-Kurve, wandelt Tempo
//     in benötigten Sauerstoffverbrauch (VO2, ml/kg/min) um.
// (2) ACSM (American College of Sports Medicine): %Herzfrequenzreserve (Karvonen)
//     entspricht im Bereich 30–90% HFR näherungsweise %VO2-Reserve — daraus lässt sich
//     aus EINEM submaximalen Lauf (Tempo + Ø-Puls) auf die VO2max zurückrechnen, ohne
//     dass der Lauf selbst ein Maximaleinsatz gewesen sein muss.
// Danach wird (2. Formel von Daniels & Gilbert) die für die Zieldauer durchhaltbare
// %VO2max bestimmt und daraus per Sauerstoffkosten-Kurve rückwärts das Zieltempo
// berechnet (iterative Suche, da die Zieldauer selbst vom gesuchten Tempo abhängt —
// gleiches Prinzip wie öffentliche VDOT-Rechner).

function danielsVO2(vMPerMin: number): number {
  return -4.6 + 0.182258 * vMPerMin + 0.000104 * vMPerMin * vMPerMin
}

function danielsPctVO2Max(tMin: number): number {
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * tMin) + 0.2989558 * Math.exp(-0.1932605 * tMin)
}

const REST_VO2 = 3.5 // ml/kg/min — 1 MET, Ruheumsatz

// Schätzt die aktuelle VO2max aus mehreren echten, durchgehenden Läufen (≥10 Min,
// %HFR zwischen 30–90%, der von der ACSM validierte Bereich für die %HFR≈%VO2R-
// Beziehung). Nimmt den Median der 3 höchsten Einzelschätzungen: ein schlechter Tag
// (Hitze, Schlafmangel, Stress) drückt die HF bei gleichem Tempo nach oben und damit
// die implizierte VO2max fälschlich nach unten — die besseren Tage liegen näher an der
// wahren Fitness. Ein einzelner Ausreißer nach oben (Sensor-Glitch) trägt durch den
// Median nicht allein das Ergebnis. Mindestens 3 qualifizierende Läufe nötig.
function estimateVO2MaxFromRuns(
  effectiveMaxHR: number,
  restingHR: number | null,
  runs: Activity[],
): { vo2max: number; basedOnRuns: number } | null {
  if (!restingHR) return null // Karvonen-Basis (%HFR) braucht eine Ruhe-HF

  const candidates: number[] = []
  for (const a of runs) {
    if (!a.distance_m || !a.duration_s || !a.avg_hr) continue
    if (a.duration_s < 600) continue
    const hrr = (a.avg_hr - restingHR) / (effectiveMaxHR - restingHR)
    if (hrr < 0.3 || hrr > 0.9) continue

    const vMPerMin = (a.distance_m / a.duration_s) * 60
    const vo2AtPace = danielsVO2(vMPerMin)
    if (vo2AtPace <= REST_VO2) continue
    candidates.push((vo2AtPace - REST_VO2) / hrr + REST_VO2)
  }

  if (candidates.length < 3) return null

  const top3 = candidates.sort((a, b) => b - a).slice(0, 3).sort((a, b) => a - b)
  return { vo2max: top3[Math.floor(top3.length / 2)], basedOnRuns: candidates.length }
}

// Iterative Suche (Bisektion) der Zieldauer, bei der das dafür nötige Tempo genau die
// laut Formel (2) für diese Dauer durchhaltbare VO2max ausschöpft — Standardverfahren
// öffentlicher VDOT-Rechner, hier auf eine beliebige Zieldistanz angewendet.
function predictSecondsFromVO2Max(vo2max: number, goalKm: number): number {
  let lo = 60, hi = 36000
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    const tMin = mid / 60
    const requiredVO2 = danielsVO2((goalKm * 1000) / tMin)
    const sustainableVO2 = vo2max * danielsPctVO2Max(tMin)
    if (requiredVO2 > sustainableVO2) lo = mid
    else hi = mid
  }
  return Math.round((lo + hi) / 2)
}

// Primäre Schätzmethode für die Ziel-Detailseite — liefert null, wenn keine
// Ruhe-Herzfrequenz hinterlegt ist oder zu wenige qualifizierende Läufe vorliegen;
// GoalDetail.tsx fällt dann auf estimateGoalFinishTime() (Distanz-Anker) zurück.
export function estimateGoalFinishTimeFromEfficiency(
  goalKm: number,
  effectiveMaxHR: number,
  restingHR: number | null,
  maxHrIsMeasured: boolean,
  runningActivities: Activity[],
): GoalFinishEstimate | null {
  const fit = estimateVO2MaxFromRuns(effectiveMaxHR, restingHR, runningActivities)
  if (!fit) return null

  const estimatedSeconds = predictSecondsFromVO2Max(fit.vo2max, goalKm)
  const confidence: GoalFinishEstimate['confidence'] =
    fit.basedOnRuns >= 6 && maxHrIsMeasured ? 'hoch' : fit.basedOnRuns >= 4 ? 'mittel' : 'niedrig'

  const basisText = `Berechnet aus deiner Tempo-Puls-Effizienz der letzten ${fit.basedOnRuns} passenden Läufe`
    + (maxHrIsMeasured ? '' : ' (mit geschätzter statt gemessener Maximal-Herzfrequenz — ein gemessener Wert im Profil macht die Schätzung genauer)')

  return { estimatedSeconds, method: 'efficiency', confidence, basisText }
}

export type FinishTimeProgressionPoint = { date: string; estimatedSeconds: number; method: GoalFinishEstimate['method'] }

/**
 * Rechnet die Zielzeit-Schätzung rückwirkend an mehreren Zeitpunkten neu — für die
 * Progressions-Grafik auf GoalDetail.tsx. Es gibt keine gespeicherte Historie der
 * Schätzung (sie wird immer live berechnet), also wird für jeden `evaluationDates`-
 * Zeitpunkt dieselbe Methodenkette (Effizienz → Distanz-Anker) erneut ausgeführt, aber
 * nur mit Läufen/PRs, die zu diesem Zeitpunkt bereits vorlagen (180-Tage-Fenster wie
 * beim aktuellen Wert, PRs nach ihrem `at`-Datum gefiltert) — sonst würde ein späterer
 * Formfortschritt fälschlich in frühere Punkte durchsickern. `runningActivities` sollte
 * daher ein entsprechend weiteres Fenster abdecken (180 Tage vor dem ältesten
 * `evaluationDates`-Eintrag). Punkte ohne genug Daten werden ausgelassen, nicht als 0
 * geplottet — HF-Profil (`effectiveMaxHR`/`restingHR`/`maxHrIsMeasured`) wird als aktuell
 * für alle Zeitpunkte angenommen, da keine Historie davon existiert.
 */
export function calculateFinishTimeProgression(
  goalKm: number,
  effectiveMaxHR: number,
  restingHR: number | null,
  maxHrIsMeasured: boolean,
  stravaPrs: Record<string, { seconds: number; at: string }> | null,
  runningActivities: Activity[],
  evaluationDates: Date[],
): FinishTimeProgressionPoint[] {
  const points: FinishTimeProgressionPoint[] = []

  for (const evalDate of evaluationDates) {
    const evalTime = evalDate.getTime()
    const windowStart = evalTime - 180 * 24 * 60 * 60 * 1000
    const windowActs = runningActivities.filter(a => {
      const t = new Date(a.date).getTime()
      return t <= evalTime && t >= windowStart
    })
    const priorPrs = Object.fromEntries(
      Object.entries(stravaPrs ?? {}).filter(([, pr]) => pr?.at && new Date(pr.at).getTime() <= evalTime)
    )

    const est = estimateGoalFinishTimeFromEfficiency(goalKm, effectiveMaxHR, restingHR, maxHrIsMeasured, windowActs)
      ?? estimateGoalFinishTime(goalKm, priorPrs, windowActs)

    if (est) points.push({ date: evalDate.toISOString(), estimatedSeconds: est.estimatedSeconds, method: est.method })
  }

  return points
}

// ── main ───────────────────────────────────────────────────────────────────

/**
 * Builds a structured context brief for every Claude call.
 * Always the same 7-section structure, always under ~3 000 tokens.
 * Never includes raw stream data.
 */
export async function buildCoachContext(
  athleteId: string,
  threadId?: string,
  activeSport?: 'running' | 'cycling' | 'strength' | null,
  // Aktivitäts-Analyse: lässt Freitexte früherer Claude-Ausgaben weg (letzte Analyse,
  // Plan-History, Review-Notizen, Plan-Zusammenfassung) — dort stehen vergangene Ziele
  // ("Erholung nach Amsterdam 8K"), die sonst von Analyse zu Analyse weitergetragen werden.
  forAnalysis = false,
): Promise<string> {
  const mondayDate = getISOMonday(new Date())
  const thisWeek = mondayOf(new Date())
  const fourWeeksAgo = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString()

  const decisionsQuery = supabase
    .from('coach_decisions')
    .select('decision_type, decision_summary, reasoning, created_at, related_activity_id')
    .eq('athlete_id', athleteId)

  // Fetch all data in parallel
  const [
    { data: athlete },
    { data: goals },
    { data: currentPlanRows },
    { data: recentActs },
    { data: planHistory },
    { data: decisions },
    { data: chatRows },
    { data: lastAnalysisRows },
  ] = await Promise.all([
    supabase
      .from('athletes')
      .select('name, ftp_watts, max_hr, weight_kg, training_days_per_week, fixed_rest_day, sport_types, coach_persona, body_goals')
      .eq('id', athleteId)
      .single(),

    supabase
      .from('season_goals')
      .select('event_name, event_date, distance_km, elevation_m, priority, sport_type, notes')
      .eq('athlete_id', athleteId)
      .eq('active', true)
      .gte('event_date', toDateStr(new Date()))
      .order('event_date', { ascending: true }),

    supabase
      .from('weekly_plans')
      .select('version, plan_json, review_notes, created_at')
      .eq('athlete_id', athleteId)
      .eq('week_start', thisWeek)
      .order('version', { ascending: false })
      .limit(1),

    supabase
      .from('activities')
      .select('date, distance_m, duration_s, avg_hr, np_watts, tss')
      .eq('athlete_id', athleteId)
      .gte('date', fourWeeksAgo)
      .order('date', { ascending: true }),

    supabase
      .from('weekly_plans')
      .select('week_start, version, change_reason, plan_json, review_notes, created_at')
      .eq('athlete_id', athleteId)
      .order('created_at', { ascending: false })
      .limit(6),

    // Analyse: nur aktuelle körperliche Einschränkungen (7 Tage, wie bei generatePlan()) —
    // Plan-/Review-Einträge sprechen von Ereignissen ("Taper Woche 2 ... vor Amsterdam")
    // und sind für die Einheit unerheblich.
    (forAnalysis
      ? decisionsQuery
          .in('decision_type', ['recovery_required', 'review_constraint'])
          .gte('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
      : decisionsQuery)
      .order('created_at', { ascending: false })
      .limit(5),

    threadId
      ? supabase
          .from('chat_messages')
          .select('role, content')
          .eq('thread_id', threadId)
          .eq('athlete_id', athleteId)
          .order('created_at', { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] }),

    supabase
      .from('activities')
      .select('name, date, type, claude_analysis')
      .eq('athlete_id', athleteId)
      .not('claude_analysis', 'is', null)
      .order('date', { ascending: false })
      .limit(1),
  ])

  const sections: string[] = []

  // ── 1. ATHLETEN-PROFIL (~200 tokens) ──────────────────────────────────
  const sportLabels: Record<string, string> = {
    cycling: 'Radfahren', running: 'Laufen', strength: 'Kraft',
  }
  const sportStr = (athlete?.sport_types as SportConfig[] | null)
    ?.map(s => `${sportLabels[s.type] ?? s.type} (${s.days} Tage/Woche)`)
    .join(', ') ?? '—'

  // FTP ist eine Rad-Leistungskennzahl — bei Lauf-/Kraft-fokussierten Analysen
  // gehört sie nicht in den Kontext (kontextuelle Blindheit, siehe LAUF_COACH_PROMPT).
  const showCyclingPower = activeSport === 'cycling' || activeSport == null

  // Kraft-Analyse ist komplett von Lauf/Rad getrennt: sie sieht nur Kraft-eigene
  // Daten (Kraft-Tage im Plan, Profil, Ästhetik-Prioritäten im KRAFT-KONTEXT) —
  // keine Lauf-/Rad-Historie, Coach-Entscheidungen, Chat oder Lauf-Analysen, aus
  // denen Claude sonst "Laufsynergie"-Kommentare ableitet.
  const strengthOnly = activeSport === 'strength'
  const strengthSportStr = (athlete?.sport_types as SportConfig[] | null)
    ?.filter(s => s.type === 'strength')
    .map(s => `Kraft (${s.days} Tage/Woche)`)
    .join(', ') || '—'

  sections.push([
    '[ATHLETEN-PROFIL]',
    athlete?.name ? `Name: ${athlete.name}` : null,
    showCyclingPower ? `FTP: ${fmt(athlete?.ftp_watts)} W` : null,
    strengthOnly ? null : `Max HF: ${fmt(athlete?.max_hr)} bpm`,
    `Gewicht: ${fmt(athlete?.weight_kg, 1)} kg`,
    strengthOnly ? null : `Trainingstage/Woche: ${athlete?.training_days_per_week ?? '—'}`,
    `Sportarten: ${strengthOnly ? strengthSportStr : sportStr}`,
    `Ziele: ${(athlete as { body_goals?: string[] } | null)?.body_goals?.join(', ') ?? '—'}`,
    athlete?.coach_persona
      ? `Coach-Persona: ${JSON.stringify(athlete.coach_persona)}`
      : null,
  ].filter(Boolean).join('\n'))

  // ── 1b. HARTE TRAININGS-CONSTRAINTS ───────────────────────────────────
  const configuredSports = (athlete?.sport_types as SportConfig[] | null) ?? []
  const totalTrainingDays = athlete?.training_days_per_week ?? 0
  const calendarRestDays = 7 - totalTrainingDays
  const sportConstraintLines = configuredSports.length
    ? configuredSports.map(s => {
        const label = sportLabels[s.type] ?? s.type
        return `- ${label}: ${s.days} ${s.days === 1 ? 'Tag' : 'Tage'}/Woche`
      }).join('\n')
    : '- Keine Sportarten konfiguriert'

  // Krankheit / Wiedereinstieg (src/lib/illness.ts) — gilt für alle Sportarten
  const illness = await fetchRelevantIllness(athleteId)
  if (illness) sections.push(`[GESUNDHEIT — HÖCHSTE PRIORITÄT]\n${illnessPromptLine(illness)}`)

  // Oura-Ring (src/lib/oura.ts) — Erholungssignal, für alle Sportarten
  const ouraSection = await buildOuraContextSection(athleteId)
  if (ouraSection) sections.push(ouraSection)

  const fixedRest = activeFixedRestDay(
    athlete?.fixed_rest_day as FixedRestDay | null | undefined,
    toDateStr(getISOMonday(new Date())),
  )

  if (!strengthOnly) sections.push([
    '[HARTE TRAININGS-CONSTRAINTS — MÜSSEN EINGEHALTEN WERDEN]',
    `Gesamte Trainingstage diese Woche: ${totalTrainingDays} (von 7 Wochentagen)`,
    `Ruhetage: ${calendarRestDays}`,
    ...(fixedRest ? [`${fixedRestDayRule(fixedRest)} Gilt bis ${fixedRest.until}.`] : []),
    '',
    'Pflicht-Verteilung pro Sportart:',
    sportConstraintLines,
    '',
    'Diese Constraints sind nicht verhandelbar. Der Plan MUSS exakt die angegebene Gesamtzahl an Trainingstagen enthalten.',
  ].join('\n'))

  // ── 2. SAISON-ZIELE (~300 tokens) ─────────────────────────────────────
  // Saisonziele (Lauf-/Rad-Events) verfolgt Kraft nicht — bei einer Kraft-Analyse
  // sollen sie nicht als Kontext einfließen (Kraft hat ein eigenständiges
  // Ästhetik-/Hypertrophie-Ziel, siehe ATHLETEN-PROFIL). Bei Wochenplan-Generierung
  // und Chat (activeSport == null) bleiben sie sichtbar, weil dort weiterhin die
  // sportartübergreifende Belastungssteuerung berücksichtigt werden muss (z.B. kein
  // intensiver Lauf/Rad-Tag nach einem intensiven Bein-Workout).
  const showEnduranceGoals = activeSport !== 'strength'

  const nextA = goals?.find(g => g.priority === 'A' && g.event_date >= toDateStr(new Date()))
  const aCountdown = nextA
    ? `\nNächstes A-Event in ${countdown(nextA.event_date)}: ${nextA.event_name} (${nextA.event_date})`
    : ''

  const goalLines = goals?.length
    ? goals.map(g =>
        `[${g.priority}] ${g.event_name} — ${g.event_date}` +
        (g.distance_km ? ` | ${g.distance_km} km` : '') +
        (g.elevation_m ? ` | ${g.elevation_m} hm` : '') +
        (g.sport_type  ? ` | ${g.sport_type}` : '') +
        (g.notes       ? `\n    ${g.notes}` : '')
      ).join('\n')
    : 'Keine aktiven Ziele.'

  sections.push(
    showEnduranceGoals
      ? `[SAISON-ZIELE]${aCountdown}\n${goalLines}`
      : `[SAISON-ZIELE]\nFür die Krafttraining-Analyse nicht relevant (Kraft folgt einem eigenständigen Ästhetik-/Hypertrophie-Ziel, siehe ATHLETEN-PROFIL statt hier).`
  )

  // ── 3. AKTUELLER WOCHENPLAN (~400 tokens) ─────────────────────────────
  const currentPlan = currentPlanRows?.[0] ?? null
  // Kraft-Analyse: nur die noch KOMMENDEN Kraft-Tage dieser Woche zeigen (für die
  // "nächste Einheit"-Empfehlung) — sonst empfiehlt Claude gern einen schon vergangenen Tag.
  const todayIdx = (new Date().getDay() + 6) % 7
  const planForContext = (strengthOnly && currentPlan)
    ? { days: Object.fromEntries(Object.entries((currentPlan.plan_json as { days?: Record<string, { type?: string }> }).days ?? {})
        .filter(([label, d]) => WEEKDAY_ORDER.indexOf(label) > todayIdx && /kraft|weighttraining/i.test(d?.type ?? ''))) }
    : forAnalysis && currentPlan
      ? { ...(currentPlan.plan_json as Record<string, unknown>), summary: undefined }
      : currentPlan?.plan_json
  const planBody = currentPlan
    ? JSON.stringify(planJsonWithDates(planForContext, mondayDate), null, 2)
    : 'Kein Wochenplan vorhanden.'

  const reviewNote = (!strengthOnly && !forAnalysis && currentPlan?.review_notes)
    ? `\nReview der Vorwoche:\n${currentPlan.review_notes}`
    : ''

  sections.push(
    `[AKTUELLER WOCHENPLAN${strengthOnly ? ' — NUR KOMMENDE KRAFT-TAGE DIESER WOCHE (leer = keine mehr)' : ''}]\nWoche: ${thisWeek}${currentPlan ? ` | Version ${currentPlan.version}` : ' | Noch kein Plan'}${reviewNote}\n${planBody}`
  )

  // ── 3b. LETZTE AKTIVITÄTS-ANALYSE ─────────────────────────────────────
  const lastAct = lastAnalysisRows?.[0] ?? null
  if (lastAct?.claude_analysis && !strengthOnly && !forAnalysis) {
    sections.push([
      '[LETZTE AKTIVITÄTS-ANALYSE]',
      `${lastAct.name} (${toLocalWeekdayDateTimeStr(lastAct.date)} — ${relativeDayLabel(lastAct.date)}, ${lastAct.type}):`,
      lastAct.claude_analysis,
      '→ Diese Analyse MUSS bei der Wochenplanung berücksichtigt werden.',
    ].join('\n'))
  }

  // ── 4. TRAININGSHISTORIE — LETZTE 4 WOCHEN (~600 tokens) ──────────────
  type WeekBucket = {
    count: number; distKm: number; durH: number
    tss: number; hrArr: number[]; npArr: number[]
  }
  const buckets = new Map<string, WeekBucket>()

  for (const a of recentActs ?? []) {
    const wk = mondayOf(new Date(a.date))
    if (!buckets.has(wk)) buckets.set(wk, { count: 0, distKm: 0, durH: 0, tss: 0, hrArr: [], npArr: [] })
    const b = buckets.get(wk)!
    b.count++
    b.distKm += (a.distance_m ?? 0) / 1000
    b.durH   += (a.duration_s ?? 0) / 3600
    b.tss    += a.tss ?? 0
    if (a.avg_hr)   b.hrArr.push(a.avg_hr)
    if (a.np_watts) b.npArr.push(a.np_watts)
  }

  const historyLines = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([wk, b]) => {
      const meanHr = b.hrArr.length ? Math.round(avg(b.hrArr)) : null
      const maxNp  = b.npArr.length ? Math.round(Math.max(...b.npArr)) : null
      return `KW ${wk}: ${b.count} Einheiten | ${b.distKm.toFixed(1)} km | ${b.durH.toFixed(1)} h` +
        (b.tss    ? ` | TSS ${b.tss.toFixed(0)}` : '') +
        (meanHr   ? ` | Ø HF ${meanHr} bpm` : '') +
        (maxNp    ? ` | NP max ${maxNp} W` : '')
    })

  if (!strengthOnly) sections.push(
    `[TRAININGSHISTORIE — LETZTE 4 WOCHEN]\n${historyLines.length ? historyLines.join('\n') : 'Keine Aktivitäten.'}`
  )

  // ── 5. PLAN-HISTORY — LETZTE 3 VERSIONEN (~300 tokens) ────────────────
  const olderPlans = (planHistory ?? [])
    .filter(p => !(p.week_start === thisWeek && p.version === currentPlan?.version))
    .slice(0, 3)

  const planHistLines = olderPlans.map(p => {
    const pj = p.plan_json as Record<string, unknown>
    const summary = typeof pj?.summary === 'string' ? pj.summary : `${Object.keys(pj ?? {}).length} Tage`
    return `KW ${p.week_start} v${p.version}: ${p.change_reason ?? 'Erstplan'} — ${summary}` +
      (p.review_notes ? `\n  → Review: ${String(p.review_notes).slice(0, 250)}` : '')
  })

  if (!strengthOnly && !forAnalysis) sections.push(
    `[PLAN-HISTORY — LETZTE 3 VERSIONEN]\n${planHistLines.length ? planHistLines.join('\n') : 'Keine früheren Pläne.'}`
  )

  // ── 6. COACH-ENTSCHEIDUNGEN — LETZTE 5 (~300 tokens) ──────────────────
  // related_activity_id-Datum separat auflösen: created_at ist der Logging-/
  // Eingabe-Zeitpunkt (z. B. Mid-Week-Feedback oft erst am Folgetag erfasst),
  // nicht das Datum der Aktivität selbst — beide dürfen nicht verwechselt werden.
  const decisionActivityIds = [...new Set(
    (decisions ?? []).map(d => d.related_activity_id).filter((v): v is string => !!v)
  )]
  const { data: decisionActivities } = decisionActivityIds.length
    ? await supabase.from('activities').select('id, name, date').in('id', decisionActivityIds)
    : { data: [] as { id: string; name: string; date: string }[] }
  const activityById = new Map((decisionActivities ?? []).map(a => [a.id, a]))

  const decisionLines = (decisions ?? []).map(d => {
    const relatedAct = d.related_activity_id ? activityById.get(d.related_activity_id) : null
    const header = relatedAct
      ? `[${d.decision_type} zu ${relatedAct.name}, ${toLocalWeekdayDateStr(relatedAct.date)} — eingegeben am ${toLocalDateStr(d.created_at)}]`
      : `[${d.decision_type}] ${toLocalDateStr(d.created_at)}`
    return `${header}: ${d.decision_summary}` + (d.reasoning ? `\n  → ${d.reasoning}` : '')
  })

  // Analyse ohne kommendes Ziel: nur die Einheit an sich (siehe SESSION_ONLY_RULE) — auch die
  // Erholungs-Einträge fallen weg, nach einem Rennen beziehen die sich fast immer darauf.
  const sessionOnly = forAnalysis && !goals?.length
  if (!strengthOnly && !sessionOnly) sections.push(
    `[COACH-ENTSCHEIDUNGEN — LETZTE 5]\n${decisionLines.length ? decisionLines.join('\n') : 'Keine Entscheidungen geloggt.'}`
  )

  // ── 7. AKTUELLE CHAT-SESSION (~1000 tokens) ────────────────────────────
  const chatLines = (chatRows ?? [])
    .slice()
    .reverse()
    .map(m => `${m.role === 'user' ? (athlete?.name ?? 'Athlet') : 'Coach'}: ${m.content}`)

  if (!strengthOnly) sections.push(
    `[AKTUELLE CHAT-SESSION]\n${chatLines.length ? chatLines.join('\n') : 'Neue Session.'}`
  )

  return sections.join('\n\n')
}

// ── specialist context ─────────────────────────────────────────────────────

/**
 * Builds a sport-specific context for the specialist coach overlay.
 * Fetches only the data relevant to the given sport type.
 * Always appended to the general buildCoachContext() output, never standalone.
 */
export async function buildSpecialistContext(
  athleteId: string,
  sport: 'running' | 'cycling' | 'strength',
): Promise<string> {
  const twoMonthsAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString()

  // ── Running ───────────────────────────────────────────────────────────────
  if (sport === 'running') {
    const { data: acts } = await supabase
      .from('activities')
      .select('date, distance_m, duration_s, avg_hr')
      .eq('athlete_id', athleteId)
      .in('type', ['Run', 'VirtualRun', 'TrailRun'])
      .gte('date', twoMonthsAgo)
      .order('date', { ascending: false })
      .limit(10)

    const lines = (acts ?? []).map(a => {
      const distKm = a.distance_m != null ? (a.distance_m / 1000).toFixed(1) : '—'
      const paceStr = (a.distance_m && a.duration_s)
        ? (() => {
            const sPerKm = a.duration_s / (a.distance_m / 1000)
            return `${Math.floor(sPerKm / 60)}:${String(Math.round(sPerKm % 60)).padStart(2, '0')} min/km`
          })()
        : '—'
      const hr = a.avg_hr != null ? `${Math.round(a.avg_hr)} bpm` : '—'
      return `${a.date.slice(0, 10)}: ${distKm} km | ${paceStr} | Ø HF ${hr}`
    })

    return [
      '[LAUF-KONTEXT — LETZTE 10 LÄUFE]',
      lines.length ? lines.join('\n') : 'Keine Läufe in den letzten 60 Tagen.',
    ].join('\n')
  }

  // ── Cycling ───────────────────────────────────────────────────────────────
  if (sport === 'cycling') {
    const [{ data: acts }, { data: athleteRow }] = await Promise.all([
      supabase
        .from('activities')
        .select('date, distance_m, duration_s, np_watts, tss, avg_hr')
        .eq('athlete_id', athleteId)
        .in('type', ['Ride', 'VirtualRide', 'MountainBikeRide', 'GravelRide'])
        .gte('date', twoMonthsAgo)
        .order('date', { ascending: false })
        .limit(10),
      supabase
        .from('athletes')
        .select('ftp_watts')
        .eq('id', athleteId)
        .single(),
    ])

    const ftp = athleteRow?.ftp_watts ?? null

    const lines = (acts ?? []).map(a => {
      const distKm = a.distance_m != null ? (a.distance_m / 1000).toFixed(0) : '—'
      const np = a.np_watts != null ? `NP ${Math.round(a.np_watts)}W` : '—'
      const pct = (a.np_watts != null && ftp) ? ` (${Math.round((a.np_watts / ftp) * 100)}% FTP)` : ''
      const tss = a.tss != null ? ` | TSS ${Math.round(a.tss)}` : ''
      const hr = a.avg_hr != null ? ` | Ø ${Math.round(a.avg_hr)} bpm` : ''
      return `${a.date.slice(0, 10)}: ${distKm} km | ${np}${pct}${tss}${hr}`
    })

    return [
      '[RAD-KONTEXT — LETZTE 10 AUSFAHRTEN]',
      ftp ? `FTP: ${ftp}W` : 'FTP: nicht gesetzt',
      lines.length ? lines.join('\n') : 'Keine Ausfahrten in den letzten 60 Tagen.',
    ].join('\n')
  }

  // ── Strength ──────────────────────────────────────────────────────────────
  const [{ data: athleteRow }, { data: acts }] = await Promise.all([
    supabase
      .from('athletes')
      .select('equipment, aesthetic_goals, body_goals')
      .eq('id', athleteId)
      .single(),
    supabase
      .from('activities')
      .select('date, name, description')
      .eq('athlete_id', athleteId)
      .in('type', ['WeightTraining', 'Workout'])
      .gte('date', twoMonthsAgo)
      .order('date', { ascending: false })
      .limit(5),
  ])

  const contextLines: string[] = []

  const eq = athleteRow?.equipment as EquipmentConfig | null
  if (eq) {
    const active: string[] = []
    if (eq.gym?.active) {
      active.push('Gym (alles verfügbar)')
    } else {
      if (eq.dumbbells?.active) active.push(`Kurzhanteln bis ${eq.dumbbells.max_kg ?? '?'} kg`)
      if (eq.bands?.active)     active.push('Bänder / Tubes')
      if (eq.bodyweight?.active) active.push('Körpergewicht')
      if (eq.pullup_bar?.active) active.push('Klimmzugstange')
    }
    contextLines.push(`Equipment: ${active.length ? active.join(', ') : 'nicht konfiguriert'}`)
  }

  const ag = athleteRow?.aesthetic_goals as AestheticGoals | null
  const bodyGoals = athleteRow?.body_goals as string[] | null
  const hasAestheticGoal = bodyGoals?.includes('Muskelaufbau') || bodyGoals?.includes('Gewicht reduzieren')
  if (hasAestheticGoal && ag?.priorities?.length) {
    contextLines.push(`Körperziel-Prioritäten (1=höchste): ${ag.priorities.join(' > ')}`)
    if (ag.notes) contextLines.push(`Besonderheiten: ${ag.notes}`)
  }

  const sessionLines = (acts ?? []).map(a => {
    const snippet = a.description ? ` | ${a.description.slice(0, 200)}` : ''
    return `${a.date.slice(0, 10)}: ${a.name}${snippet}`
  })

  return [
    '[KRAFT-KONTEXT]',
    ...contextLines,
    '',
    `Letzte ${sessionLines.length} Kraft-Sessions:`,
    sessionLines.length ? sessionLines.join('\n') : 'Keine Sessions in den letzten 60 Tagen.',
  ].join('\n')
}
