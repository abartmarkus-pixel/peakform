// Erholung vs. harte Einheit heute (RecoveryHints.tsx): Signale aus der letzten Nacht
// (Oura) bzw. der eigenen Einschätzung des Athleten, und drei Anpassungs-Varianten
// für den Plantag — rein deterministisch, kein Claude-Call.

import type { OuraDaily } from './supabase'
import { DAYS, checkPlanConflicts, isIntensiveEndurance, isKraftDay, isRestDay, type DayPlan, type PlanJson } from './weeklyPlan'

// Schwellen bewusst zurückhaltend (Nutzerentscheidung): nur deutliche Abweichungen
export const READINESS_LOW = 60
export const SLEEP_SCORE_LOW = 60
export const SLEEP_DURATION_LOW_S = 6 * 3600
export const HRV_DROP = 0.75 // HRV unter 75 % des eigenen 28-Tage-Schnitts
const HRV_BASELINE_MIN_NIGHTS = 14

function formatHours(s: number): string {
  const m = Math.round(s / 60)
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`
}

/** Auffällige Werte der letzten Nacht als Klartext-Gründe (leer = alles im normalen Bereich). */
export function recoverySignals(night: OuraDaily | null, baseline: OuraDaily[]): string[] {
  if (!night) return []
  const reasons: string[] = []
  if (night.readiness_score != null && night.readiness_score < READINESS_LOW) {
    reasons.push(`Readiness ${night.readiness_score}`)
  }
  if (night.sleep_score != null && night.sleep_score < SLEEP_SCORE_LOW) {
    reasons.push(`Schlaf-Score ${night.sleep_score}`)
  }
  if (night.sleep_duration_s != null && night.sleep_duration_s < SLEEP_DURATION_LOW_S) {
    reasons.push(`nur ${formatHours(night.sleep_duration_s)} Schlaf`)
  }
  const hrvs = baseline.map(b => b.average_hrv).filter((v): v is number => v != null)
  if (night.average_hrv != null && hrvs.length >= HRV_BASELINE_MIN_NIGHTS) {
    const avg = hrvs.reduce((a, b) => a + b, 0) / hrvs.length
    if (night.average_hrv < avg * HRV_DROP) {
      reasons.push(`HRV ${Math.round(night.average_hrv)} ms (sonst ~${Math.round(avg)} ms)`)
    }
  }
  return reasons
}

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5)

/** Variante 1: Ganz locker — Z2, gleiche Dauer, ohne Intervalle. */
export function makeDayEasy(d: DayPlan, today: string): DayPlan {
  return {
    ...d,
    intensity: 'Z2 locker',
    description: `Locker statt geplant — Erholung niedrig (ursprünglich ${d.intensity ?? 'intensiv'})`,
    main_set: undefined,
    power: undefined, // applyCyclingPower() berechnet Z2-Watt/-Puls neu
    hr: undefined,
    ftp_test: undefined,
    _recoveryAdjusted: today,
  }
}

/** Variante 2: Leichtere Version — gleiche Intensität, rund ein Drittel weniger harte Arbeit.
 *  Mit Intervall-Struktur (Rad): Wiederholungen ×2/3 (bei nur einer Wiederholung die Dauer),
 *  Gesamtdauer um die gestrichene Zeit kürzer. Ohne Struktur: Dauer ×0,7. */
export function makeDayLighter(d: DayPlan, today: string): { day: DayPlan; summary: string } {
  // Ein "halber" FTP-Test misst nichts — stattdessen locker und kürzer, Test später
  // (Variante "Tauschen" verschiebt ihn auf einen späteren Tag)
  if (d.ftp_test) {
    const duration = d.duration_min ? round5(d.duration_min * 0.7) : undefined
    return {
      day: { ...makeDayEasy(d, today), duration_min: duration, description: 'FTP-Test verschoben — heute locker und kürzer (Erholung niedrig)' },
      summary: 'FTP-Test verschoben, heute locker',
    }
  }
  const sets = d.main_set ?? []
  if (sets.length) {
    let removedMin = 0
    const newSets = sets.map(s => {
      if (s.reps > 1) {
        const reps = Math.max(1, Math.round(s.reps * 2 / 3))
        removedMin += (s.reps - reps) * (s.minutes + s.rest_min)
        return { ...s, reps }
      }
      const minutes = Math.max(5, Math.round(s.minutes * 2 / 3))
      removedMin += s.minutes - minutes
      return { ...s, minutes }
    })
    const fmt = (list: typeof sets) => list.map(s => `${s.reps}×${s.minutes}`).join(' + ')
    const duration = d.duration_min ? round5(d.duration_min - removedMin) : undefined
    return {
      day: {
        ...d,
        main_set: newSets,
        duration_min: duration,
        description: `Leichtere Version (${fmt(newSets)} statt ${fmt(sets)} Min) — Erholung niedrig. ${d.description}`,
        _recoveryAdjusted: today,
      },
      summary: `${fmt(newSets)} statt ${fmt(sets)} Min${duration ? `, ${duration} statt ${d.duration_min} min` : ''}`,
    }
  }
  const duration = d.duration_min ? round5(d.duration_min * 0.7) : undefined
  return {
    day: {
      ...d,
      duration_min: duration,
      description: `Leichtere Version (rund ein Drittel weniger, harte Abschnitte entsprechend kürzen) — Erholung niedrig. ${d.description}`,
      _recoveryAdjusted: today,
    },
    summary: duration ? `${duration} statt ${d.duration_min} min` : 'rund ein Drittel weniger',
  }
}

/** Lange Einheit der Woche (z.B. lange Ausfahrt): längster Ausdauertag ab 2 h. */
function longDayKey(days: Record<string, DayPlan>): string | null {
  let best: string | null = null
  for (const k of DAYS) {
    const d = days[k]
    if (!d || isRestDay(d) || isKraftDay(d) || (d.duration_min ?? 0) < 120) continue
    if (!best || (d.duration_min ?? 0) > (days[best].duration_min ?? 0)) best = k
  }
  return best
}

/** Variante 3: Tauschen — die harte Einheit wandert auf einen späteren lockeren
 *  Ausdauertag dieser Woche, dessen Inhalt rückt auf heute. Bevorzugt ab übermorgen
 *  (eine Nacht reicht oft nicht), sonst morgen. Nie die lange Einheit, nie direkt nach
 *  ihr, und keine neuen Konflikte (hart nach hart, Kraft vor hart). */
export function findSwapDay(planJson: PlanJson, todayKey: string): string | null {
  const days = planJson.days
  const idx = DAYS.indexOf(todayKey)
  if (idx < 0) return null
  const longKey = longDayKey(days)
  const before = checkPlanConflicts(days)
  const later = DAYS.slice(idx + 1)
  const ordered = [...later.slice(1), ...later.slice(0, 1)]
  for (const k of ordered) {
    const d = days[k]
    if (!d || isRestDay(d) || isKraftDay(d) || isIntensiveEndurance(d) || d._fulfilledBy) continue
    if (k === longKey) continue
    if (longKey && DAYS.indexOf(k) === DAYS.indexOf(longKey) + 1) continue
    const after = checkPlanConflicts(swapDays(days, todayKey, k))
    if (after && after !== before) continue
    return k
  }
  return null
}

export function swapDays(days: Record<string, DayPlan>, a: string, b: string): Record<string, DayPlan> {
  return { ...days, [a]: days[b], [b]: days[a] }
}
