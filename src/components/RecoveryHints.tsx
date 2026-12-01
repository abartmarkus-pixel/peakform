import { useEffect, useState } from 'react'
import type { Athlete, OuraDaily, WeeklyPlan } from '../lib/supabase'
import { supabase } from '../lib/supabase'
import { syncOuraData } from '../lib/oura'
import { dayLabelForDate, getISOMonday, toDateStr } from '../lib/dateUtils'
import { DAY_FULL, insertPlanVersion, isIntensiveEndurance, type PlanJson } from '../lib/weeklyPlan'
import { fetchLatestPlan } from '../lib/planRecommendation'
import { applyCyclingPower, resolveCyclingTargets } from '../lib/cyclingPower'
import { calculateHRZoneBounds, resolveHRProfile } from '../lib/coachContext'
import { fetchRelevantIllness, markSickDays, startIllness, type IllnessPeriod } from '../lib/illness'
import { findSwapDay, makeDayEasy, makeDayLighter, recoverySignals, swapDays } from '../lib/recovery'
import { IconFeelFit, IconFeelOkay, IconFeelTired, IconMoon, IconWarning } from '../lib/icons'

// Morgen-Hinweise (Dashboard + WeeklyPlan):
// 1) erhöhte Körpertemperatur (Oura) → "Krank melden?"
// 2) harte Ausdauereinheit heute + schlechte Erholung (Oura-Signale ODER eigene Angabe "müde")
//    → drei Vorschläge: leichtere Version / mit späterem lockerem Tag tauschen / ganz locker.
//    Ohne auffällige Oura-Werte fragt die App bei einer harten Einheit "Wie fühlst du dich?".
// Nie stille Plan-Änderung — nur auf Knopfdruck, gespeichert INSERT-only wie jede manuelle Änderung.

const TEMPERATURE_HIGH = 0.7
const BASELINE_DAYS = 28

type Feeling = 'fit' | 'okay' | 'muede'

function dismissKey(kind: 'recovery' | 'temperature', day: string) {
  return `pf_hint_${kind}_${day}`
}

function isDismissed(kind: 'recovery' | 'temperature', day: string): boolean {
  try { return localStorage.getItem(dismissKey(kind, day)) === '1' } catch { return false }
}

function dismiss(kind: 'recovery' | 'temperature', day: string) {
  try { localStorage.setItem(dismissKey(kind, day), '1') } catch { /* nur Komfort */ }
}

function getFeeling(day: string): Feeling | null {
  try { return localStorage.getItem(`pf_feeling_${day}`) as Feeling | null } catch { return null }
}

function saveFeeling(day: string, f: Feeling) {
  try { localStorage.setItem(`pf_feeling_${day}`, f) } catch { /* nur Komfort */ }
}

function addDaysStr(d: Date, n: number): string {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return toDateStr(x)
}

function formatHours(s: number): string {
  const m = Math.round(s / 60)
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`
}

/** Werte der letzten Nacht als kleine Kacheln — nur Werte, die Oura geliefert hat;
 *  in Klammern der eigene 4-Wochen-Schnitt, sobald genug Nächte vorliegen. */
function ouraTiles(night: OuraDaily, baseline: OuraDaily[]): { label: string; value: string; avg: string | null }[] {
  const avgOf = (key: keyof OuraDaily) => {
    const v = baseline.map(b => b[key]).filter((x): x is number => typeof x === 'number')
    return v.length >= 7 ? v.reduce((a, b) => a + b, 0) / v.length : null
  }
  const tiles: { label: string; value: string; avg: string | null }[] = []
  if (night.readiness_score != null) {
    const a = avgOf('readiness_score')
    tiles.push({ label: 'Readiness', value: String(night.readiness_score), avg: a != null ? String(Math.round(a)) : null })
  }
  if (night.sleep_score != null) {
    const a = avgOf('sleep_score')
    tiles.push({ label: 'Schlaf-Score', value: String(night.sleep_score), avg: a != null ? String(Math.round(a)) : null })
  }
  if (night.sleep_duration_s != null) {
    const a = avgOf('sleep_duration_s')
    tiles.push({ label: 'Schlaf', value: formatHours(night.sleep_duration_s), avg: a != null ? formatHours(a) : null })
  }
  if (night.average_hrv != null) {
    const a = avgOf('average_hrv')
    tiles.push({ label: 'HRV', value: `${Math.round(night.average_hrv)} ms`, avg: a != null ? `${Math.round(a)} ms` : null })
  }
  return tiles
}

export function RecoveryHints({ athlete, onChange }: {
  athlete: Athlete
  /** Nach einer Plan-/Krank-Änderung — z.B. damit WeeklyPlan Plan und Krank-Banner neu setzt. */
  onChange?: (plan: WeeklyPlan | null, illness: IllnessPeriod | null) => void
}) {
  const [night, setNight] = useState<OuraDaily | null>(null)
  const [baseline, setBaseline] = useState<OuraDaily[]>([])
  const [loaded, setLoaded] = useState(false)
  const [plan, setPlan] = useState<WeeklyPlan | null>(null)
  const [illness, setIllness] = useState<IllnessPeriod | null>(null)
  const [busy, setBusy] = useState(false)
  const [, rerender] = useState(0)

  const today = new Date()
  const todayStr = toDateStr(today)
  const dayLabel = dayLabelForDate(today)
  const monday = getISOMonday(today)

  useEffect(() => {
    ;(async () => {
      // Ohne Oura-Verbindung bleibt die Selbsteinschätzung ("Wie fühlst du dich?")
      if (athlete.oura_access_token) await syncOuraData(athlete.id) // teilt sich den laufenden Sync vom App-Start
      const [{ data: rows }, latestPlan, ill] = await Promise.all([
        supabase.from('oura_daily').select('*').eq('athlete_id', athlete.id)
          .gte('day', addDaysStr(today, -BASELINE_DAYS)).lte('day', todayStr),
        fetchLatestPlan(athlete.id, toDateStr(monday)),
        fetchRelevantIllness(athlete.id),
      ])
      const all = (rows as OuraDaily[] | null) ?? []
      setNight(all.find(r => r.day === todayStr) ?? null)
      setBaseline(all.filter(r => r.day !== todayStr))
      setPlan(latestPlan)
      setIllness(ill)
      setLoaded(true)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athlete.id, athlete.oura_access_token])

  if (!loaded) return null

  const planJson = plan?.plan_json as unknown as PlanJson | undefined
  const todayPlan = planJson?.days?.[dayLabel]
  const feeling = getFeeling(todayStr)
  const reasons = recoverySignals(night, baseline)
  if (feeling === 'muede') reasons.unshift('du fühlst dich müde')
  const hardToday = !!todayPlan && isIntensiveEndurance(todayPlan) && !todayPlan._recoveryAdjusted
    && !(illness && !illness.end_date) && !isDismissed('recovery', todayStr)
  // Oura-Signale zählen nur, solange der Athlet nicht ausdrücklich "fit" angegeben hat
  const showRecovery = hardToday && reasons.length > 0 && feeling !== 'fit'
  const showQuestion = hardToday && reasons.length === 0 && !feeling
  const showTemperature = night?.temperature_deviation != null && night.temperature_deviation >= TEMPERATURE_HIGH
    && !(illness && !illness.end_date) && !isDismissed('temperature', todayStr)

  if (!showRecovery && !showQuestion && !showTemperature) return null

  const lighter = todayPlan ? makeDayLighter(todayPlan, todayStr) : null
  const swapKey = planJson && showRecovery ? findSwapDay(planJson, dayLabel) : null
  const swapDay = swapKey ? planJson!.days[swapKey] : null
  const reasonText = reasons.join(', ')

  async function saveVariant(kind: 'lighter' | 'swap' | 'easy') {
    if (!plan || !planJson || !todayPlan || busy) return
    setBusy(true)
    try {
      let days = planJson.days
      let label: string
      if (kind === 'lighter') {
        days = { ...days, [dayLabel]: lighter!.day }
        label = `leichtere Version (${lighter!.summary})`
      } else if (kind === 'swap' && swapKey) {
        days = swapDays(days, dayLabel, swapKey)
        days = { ...days, [dayLabel]: { ...days[dayLabel], _recoveryAdjusted: todayStr } }
        label = `getauscht mit ${DAY_FULL[swapKey]} (${todayPlan.intensity ?? 'intensiv'} jetzt am ${DAY_FULL[swapKey]})`
      } else {
        days = { ...days, [dayLabel]: makeDayEasy(todayPlan, todayStr) }
        label = 'locker (Z2) statt geplant'
      }
      const { effectiveMaxHR, restingHR } = resolveHRProfile(athlete)
      const updated = applyCyclingPower(
        { ...planJson, days },
        resolveCyclingTargets(athlete, calculateHRZoneBounds(effectiveMaxHR, restingHR)),
      )
      const inserted = await insertPlanVersion({
        athleteId: athlete.id,
        weekStart: plan.week_start,
        planJson: updated,
        changeReason: `Erholung niedrig (${reasonText}) — ${dayLabel}: ${label}`,
        decisionType: 'recovery_low_adjusted',
        decisionSummary: `${dayLabel}: ${todayPlan.type} ${todayPlan.intensity ?? ''} — ${label}. Grund: ${reasonText}`,
      })
      setPlan(inserted)
      onChange?.(inserted, illness)
    } catch (e) {
      console.error(e)
    } finally {
      setBusy(false)
    }
  }

  function answer(f: Feeling) {
    saveFeeling(todayStr, f)
    rerender(n => n + 1)
  }

  async function handleSick() {
    if (busy) return
    setBusy(true)
    try {
      const ill = await startIllness(athlete.id, todayStr)
      setIllness(ill)
      let inserted: WeeklyPlan | null = plan
      if (plan && planJson) {
        inserted = await insertPlanVersion({
          athleteId: athlete.id,
          weekStart: plan.week_start,
          planJson: markSickDays(planJson, monday, todayStr),
          changeReason: `Krank gemeldet ab ${todayStr} (Oura: Temperatur +${night!.temperature_deviation!.toFixed(1)} °C)`,
          decisionType: 'illness_reported',
          decisionSummary: `Krank gemeldet ab ${todayStr} nach erhöhter Körpertemperatur laut Oura — Trainingstage ab heute als Ruhetage`,
        })
        setPlan(inserted)
      }
      onChange?.(inserted, ill)
    } catch (e) {
      console.error(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {showTemperature && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 mb-4 flex items-start gap-3">
          <IconWarning size={18} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-amber-200 mb-3">
              Deine Körpertemperatur war letzte Nacht erhöht (+{night!.temperature_deviation!.toFixed(1)} °C). Fühlst du dich krank?
            </p>
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={handleSick}
                disabled={busy}
                className="text-xs bg-amber-500 hover:bg-amber-600 text-white font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50"
              >
                Krank melden
              </button>
              <button
                onClick={() => { dismiss('temperature', todayStr); rerender(n => n + 1) }}
                className="text-xs text-amber-400/70 hover:text-amber-300 px-2 py-1.5 transition-colors"
              >
                Nein, alles gut
              </button>
            </div>
          </div>
        </div>
      )}

      {showQuestion && !showTemperature && (
        <div className="bg-sky-500/10 border border-sky-500/30 rounded-xl p-4 mb-4 flex items-start gap-3">
          <IconMoon size={16} className="text-sky-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-sky-200 mb-3">
              Heute steht {todayPlan!.type} {todayPlan!.intensity ?? ''}
              {todayPlan!.duration_min ? ` · ${todayPlan!.duration_min} min` : ''} an. Wie fühlst du dich?
            </p>
            {night && ouraTiles(night, baseline).length > 0 && (
              <div className="mb-3">
                <p className="text-[11px] text-sky-300/70 mb-1.5">Letzte Nacht laut Oura (in Klammern dein 4-Wochen-Schnitt)</p>
                <div className="grid grid-cols-4 gap-1.5">
                  {ouraTiles(night, baseline).map(t => (
                    <div key={t.label} className="bg-sky-500/10 rounded-lg px-1.5 py-1.5 text-center">
                      <p className="text-[10px] text-sky-300/70 leading-tight">{t.label}</p>
                      <p className="text-sm text-sky-100 font-semibold leading-tight">{t.value}</p>
                      {t.avg && <p className="text-[10px] text-sky-300/50 leading-tight">({t.avg})</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="flex gap-2">
              {([
                ['fit', 'Fit', IconFeelFit, 'text-emerald-400'],
                ['okay', 'Okay', IconFeelOkay, 'text-yellow-300'],
                ['muede', 'Müde', IconFeelTired, 'text-orange-400'],
              ] as const).map(([f, l, Icon, color]) => (
                <button
                  key={f}
                  onClick={() => answer(f)}
                  className="flex-1 flex flex-col items-center gap-1 border border-sky-500/30 hover:bg-sky-500/10 rounded-xl py-2.5 transition-colors"
                >
                  <Icon size={30} className={color} />
                  <span className="text-xs text-sky-200 font-semibold">{l}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {showRecovery && !showTemperature && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 mb-4 flex items-start gap-3">
          <IconMoon size={16} className="text-amber-400 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-amber-200 mb-3">
              Deine Erholung ist heute niedrig ({reasonText}). Geplant ist {todayPlan!.type} {todayPlan!.intensity ?? ''}
              {todayPlan!.duration_min ? ` · ${todayPlan!.duration_min} min` : ''}. Wie möchtest du trainieren?
            </p>
            <div className="flex flex-col gap-2 items-stretch">
              <button onClick={() => saveVariant('lighter')} disabled={busy} className="text-xs bg-amber-500 hover:bg-amber-600 text-white font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 text-left">
                Leichtere Version — {lighter!.summary}
              </button>
              {swapKey && swapDay && (
                <button onClick={() => saveVariant('swap')} disabled={busy} className="text-xs border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 text-left">
                  Tauschen — heute {swapDay.intensity ?? swapDay.type}{swapDay.duration_min ? ` ${swapDay.duration_min} min` : ''}, harte Einheit am {DAY_FULL[swapKey]}
                </button>
              )}
              <button onClick={() => saveVariant('easy')} disabled={busy} className="text-xs border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 font-semibold px-3 py-1.5 rounded-lg transition-colors disabled:opacity-50 text-left">
                Ganz locker — Z2, gleiche Dauer
              </button>
              <button
                onClick={() => { dismiss('recovery', todayStr); rerender(n => n + 1) }}
                className="text-xs text-amber-400/70 hover:text-amber-300 px-2 py-1.5 transition-colors text-left"
              >
                Trotzdem wie geplant
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
