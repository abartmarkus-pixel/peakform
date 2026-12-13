# PeakForm — Projektdokumentation

## Was ist PeakForm?
PWA-KI-Trainingscoach: verbindet Strava-Daten mit Claude-Analysen.
Zielgruppe: persönlicher Einsatz (kein SaaS).

## Tech-Stack
| Schicht | Technologie |
|---|---|
| Frontend | React 18 + Vite + TypeScript + Tailwind CSS |
| Charts | Recharts |
| Routing | React Router v6 |
| Drag & Drop | @dnd-kit/core + @dnd-kit/sortable |
| Backend/DB | Supabase (PostgreSQL) |
| KI | Claude Sonnet (claude-sonnet-5) via `/api/analyse` |
| Hosting | Vercel — deployed auf `peakform-wheat.vercel.app` |
| PWA | vite-plugin-pwa |

## Supabase-Projekt
- **Name:** peakform
- **Project ID:** `thjihbyyelqrrvdinzti`
- **URL:** `https://thjihbyyelqrrvdinzti.supabase.co`
- **Region:** eu-central-1

## GitHub
- **Repo:** `https://github.com/abartmarkus-pixel/peakform` (privat)
- **Branch:** `main` → Auto-Deploy auf Vercel

## Datenbankschema
```sql
athletes (id uuid PK, strava_athlete_id text UNIQUE,   ← text statt bigint (64-Bit-IDs ab Juni 2027, s.u.) strava_access_token text,
          strava_refresh_token text, expires_at timestamptz,
          name text,
          ftp_watts int, max_hr int, weight_kg numeric,
          training_days_per_week int,
          fixed_rest_day jsonb,        ← fester Ruhetag bis Datum {day:'Fr',until:'2027-02-28',label:'Sauna'}; NULL = keiner.
                                      -- Kein Profilfeld, wird direkt in der DB gesetzt. Siehe activeFixedRestDay() in weeklyPlan.ts
          sport_types jsonb,           ← SportConfig[] {type, days, hours_per_week?}; cycling/running/strength.
                                      -- hours_per_week (optional, nur bei cycling/running in Profile.tsx
                                      -- abgefragt) steuert die Trainingsphilosophie (Polarisiert 80/20 vs.
                                      -- effizienzfokussiert) in der Wochenplan-Periodisierung, siehe
                                      -- determineTrainingPhilosophy() in coachContext.ts
          body_goals text[],           ← Mehrfachauswahl: Event/Muskelaufbau/Gewicht reduzieren
          coach_persona jsonb,         ← {style, focus}
          equipment jsonb,             ← {dumbbells:{active,max_kg?},bands,bodyweight,pullup_bar,gym}
          aesthetic_goals jsonb,       ← {priorities:string[],notes:string}
          season_phase_override text,  ← NULL=Auto | 'readaptation'|'base'|'race'|'taper'
          best_5k_seconds int,         ← 5k-Bestzeit in Sekunden (Basis für Pace-Berechnung), manuell im Profil
          has_power_meter bool,        ← Wattmessung Rad (Powermeter/Smart-Trainer), Schalter im Profil;
                                      -- NULL = vorhanden, wenn ftp_watts gesetzt. false → Rad-Vorgaben über
                                      -- Puls (calculateHRZoneBounds aus Max-/Ruhe-HF) + Gefühl, siehe cyclingPower.ts
          strava_prs jsonb DEFAULT '{}', ← von Strava selbst erkannte Bestzeiten je Standarddistanz
                                      -- (best_efforts/pr_rank aus der Activity-Detail-Response), Keys sind
                                      -- Stravas Distanz-Namen lowercased ("5k","10k","half-marathon",...,
                                      -- siehe STANDARD_DISTANCES_KM in coachContext.ts), Werte {seconds,at}.
                                      -- Via saveStravaPrsIfPresent() (strava.ts) bei jedem erstmaligen
                                      -- Detail-Fetch einer Laufaktivität aktualisiert. Für die 5k-Pace-Referenz
                                      -- Priorität in buildCoachSystemPrompt(): best_5k_seconds (manuell) >
                                      -- strava_prs['5k'] > Riegel-Schätzung. Ersetzt die frühere
                                      -- strava_best_5k_seconds/_at-Spalten (bleiben als toter Rest in der DB,
                                      -- ungenutzt, um den damals schon live deployten Code nicht zu brechen)
          strava_prs_backfill_done bool DEFAULT false, ← true nach dem einmaligen backfillStravaPrs()-
                                      -- Durchlauf (strava.ts), unabhängig vom Ergebnis
          push_opted_out bool DEFAULT false, ← serverseitiges Push-Opt-out (statt nur localStorage);
                                      -- übersteht Logout (localStorage.clear()) und iOS "Icon entfernen +
                                      -- neu hinzufügen" (leert ebenfalls localStorage), wo Notification.permission
                                      -- trotzdem 'granted' bleibt
          resting_hr_source text,      ← 'oura' = resting_hr automatisch aus Oura (syncOuraData(), Ø niedrigster
                                      -- Nachtpuls der letzten 14 Nächte, min. 5 Nächte), Profilfeld dann read-only
                                      -- und aus dem Auto-Save-Payload ausgenommen; NULL = manuell
          oura_access_token text, oura_refresh_token text, oura_expires_at timestamptz,
                                      ← Oura-OAuth; Refresh-Tokens sind Einmal-Tokens (nach jedem Refresh neu speichern)
          created_at timestamptz)

activities (id uuid PK, athlete_id uuid FK→athletes, strava_id text UNIQUE,  ← text statt bigint (s.u.)
            name text, type text, date timestamptz,
            distance_m numeric, duration_s int, avg_hr numeric, max_hr numeric,
            np_watts numeric,       ← Strava weighted_average_watts (Summary-Feld, keine Eigenberechnung)
            avg_watts numeric,      ← Strava average_watts (Summary-Feld); NICHT aus streams_json.watts
                                      -- neu berechnen (Mittelwert dort exkl. Nullen → +15% zu hoch)
            device_watts bool,      ← Strava device_watts: false = Watt nur von Strava GESCHÄTZT (kein
                                      -- Powermeter) → Analyse/Anzeige kennzeichnen als geschätzt; NULL bei Altdaten
            elevation_m numeric,    ← Strava total_elevation_gain (Summary-Feld); NICHT aus
                                      -- streams_json.altitude neu berechnen (unsmoothe Rohdaten → +30-40% zu hoch)
            tss numeric, streams_json jsonb,
            description text,       ← Strava description (Hevy-Daten); beim 1. Öffnen gecacht
            claude_analysis text, created_at timestamptz,
            laps_json jsonb, splits_metric_json jsonb,
            recovery_checked bool,   ← true nach erstem Recovery-Check, unabhängig vom Ergebnis;
                                      -- verhindert wiederholten Mini-Claude-Call bei jedem Seitenaufruf
            stimulus_checked bool,   ← true nach erstem Stimulus-Check (triggerStimulusCheck), unabhängig
                                      -- vom Ergebnis; rein deterministisch, kein Claude-Call nötig
            rpe int,                 ← CHECK 1-10, Rate of Perceived Exertion; nur Laufen, freiwillig
                                      -- vom Athleten in ActivityDetail.tsx eingetragen (kein Auto-Wert)
            is_interval bool,        ← manuelle Intervalltraining-Markierung ("Intervalltraining?"-Toggle in
                                      -- ActivityDetail.tsx, nur Lauf/Rad), Fallback wenn Strava-Runden fehlen
                                      -- oder nur generische Auto-Splits sind (isGenericAutoSplit()) — siehe
                                      -- detectEffortSegments() in activityAnalysis.ts
            analysis_claimed_at timestamptz)  ← Lease für automatische Analyse (claimActivityForAnalysis);
                                      -- verhindert doppelte Claude-Calls bei gleichzeitigen Syncs (StrictMode
                                      -- Doppel-Mount, Dashboard+WeeklyPlan); nach 2 Min als abgelaufen behandelt

season_goals (id uuid PK, athlete_id uuid FK→athletes, event_name text,
              event_date date, distance_km numeric, elevation_m int,
              priority goal_priority ENUM('A','B','C'), sport_type text,
              notes text, active bool,     ← vergangene Ziele (event_date < heute) setzt deactivatePastGoals()
                                      -- (goals.ts) automatisch auf false — beim App-Start + Laden von Goals.tsx
              race_activity_id uuid FK→activities ON DELETE SET NULL, ← manuell gewählte Rennaktivität für den
                                      -- Rückblick (GoalRecap.tsx); NULL = automatisch längste passende vom Renntag
              recap_user_notes text,       ← eigener Rückblick-Text "Wie lief's für dich?" (Auto-Save 800ms)
              recap_summary text, recap_summary_at timestamptz, ← Coach-Fazit, einmal erstellt + gespeichert
              created_at timestamptz)

weekly_plans (id uuid PK, athlete_id uuid FK→athletes, week_start date,
              version int, plan_json jsonb, review_notes text,
              review_user_input text,  ← persistenter Freitext-Input des Users beim Wochenreview
              change_reason text, plan_constraint_violation bool,
              created_at timestamptz)
-- INSERT-only, niemals UPDATE bestehender Pläne; version wird inkrementiert

coach_decisions (id uuid PK, athlete_id uuid FK→athletes, decision_type text,
                 decision_summary text, reasoning text,
                 related_plan_id uuid FK→weekly_plans,
                 related_activity_id uuid FK→activities,  ← gesetzt bei 'recovery_required' und
                                      -- 'stimulus_insufficient'
                 created_at timestamptz)

chat_messages (id uuid PK, thread_id uuid, athlete_id uuid FK→athletes,
               role text CHECK('user','assistant'), content text,
               chat_type text, activity_id uuid, created_at timestamptz)

illness_periods (id uuid PK, athlete_id uuid FK→athletes ON DELETE CASCADE,
                 start_date date, end_date date,  ← end_date NULL = aktuell krank; end_date = erster gesunder Tag
                 created_at timestamptz)

oura_daily (id uuid PK, athlete_id uuid FK→athletes ON DELETE CASCADE, day date,  ← UNIQUE(athlete_id, day);
            readiness_score int, sleep_score int, sleep_duration_s int,   -- day = Morgen nach der Nacht (Oura-"day")
            average_hrv numeric, lowest_heart_rate int,  ← aus der Hauptschlafphase (längste 'long_sleep')
            temperature_deviation numeric, created_at timestamptz)

push_subscriptions (id uuid PK, athlete_id uuid FK→athletes ON DELETE CASCADE,
                    endpoint text UNIQUE,  ← ein Athlet kann mehrere Geräte/Subscriptions haben
                    p256dh text, auth text,  ← Push-Verschlüsselungskeys aus PushSubscription.toJSON()
                    created_at timestamptz)
```
RLS aktiv, aktuell offene Policy (für persönlichen Einsatz ok).

## Projektstruktur
```
peakform/
├── api/
│   ├── analyse.ts          # Vercel Serverless Function → Claude API Proxy
│   │                       # Params: prompt, max_tokens?, system?
│   │                       # Limits: 80k Zeichen, max_tokens Cap 4096, generische Fehler
│   │                       # thinking: disabled (Sonnet 5 denkt sonst standardmäßig, leerer thinking-Block
│   │                       # vor dem Text); Text aus allen text-Blöcken, Antwort ohne Text → 502
│   ├── strava-token.ts     # Vercel Serverless Function → Strava OAuth Token Exchange/Refresh
│   │                       # (STRAVA_CLIENT_SECRET serverseitig, nie im Browser-Bundle)
│   ├── send-daily-reminder.ts # Vercel Cron (0 6 * * * = 08:00 CEST, keine DST-Anpassung) → CRON_SECRET-geschützt
│   │                       # Berechnet "heute"/Wochenstart explizit in Europe/Vienna (Prozess-TZ ist UTC!),
│   │                       # sendet Push via web-push wenn Tag kein Ruhetag ist, räumt 404/410-Subscriptions auf
│   └── oura.ts             # Oura-Proxy: action 'token' (Code-Tausch/Refresh mit OURA_CLIENT_SECRET) + 'data'
│                           # (GET /v2/usercollection/{daily_readiness|daily_sleep|sleep}, User-Agent Pflicht);
│                           # Dev-Middleware leitet immer an die Live-Funktion weiter
├── src/
│   ├── App.tsx             # Router: / | /auth/callback | /dashboard | /activity/:id
│   │                       #         /profile | /goals | /goals/:id | /plan | /chat
│   │                       # Session-Guard in Layout: localStorage → sessionStorage → restoreSessionFromSupabase()
│   │                       # Loading-Splash "PeakForm wird geladen…" während Supabase-Check
│   │                       # Layout: useTabSwipeNavigation() — Swipe-Geste zwischen BottomNav-Tabs
│   ├── components/
│   │   ├── GoalRecap.tsx   # Rückblick vergangener Ziele: Ergebnis, Prognose vs. Realität, Vorbereitung, Coach-Fazit
│   │   └── BottomNav.tsx   # 5-Tab-Navigation (Home|Plan|Coach|Ziele|Profil); Tabs aus useVisibleTabs()
│   ├── pages/
│   │   ├── Home.tsx        # Strava-Connect-Button; Auto-Redirect zu /dashboard (prüft localStorage + sessionStorage)
│   │   ├── AuthCallback.tsx # OAuth Code → /api/strava-token → Supabase upsert → localStorage + sessionStorage
│   │   ├── Dashboard.tsx   # 4 Nav-Kacheln + Letzte Aktivitäten + Filter (🏋️🚴🏃) + Echtzeit-Alert
│   │   ├── ActivityDetail.tsx # Stats-Grid + Charts + Rundentabelle + Übungstabelle + Claude-Analyse
│   │   ├── Profile.tsx     # Name, FTP/HF/Gewicht, Sportarten, Equipment, Ästhetik, Trainingsphase; Auto-Save 800ms
│   │   │                   # Sportarten-Stepper: Invariante Σdays ≤ trainingDays technisch erzwungen
│   │   ├── Goals.tsx       # Saisonziele A/B/C, Countdown in Tagen, Add/Edit-Modal; Karten verlinken zu /goals/:id
│   │   ├── GoalDetail.tsx  # Phasen-Grafik + geschätzte Zielzeit (nur Laufziele) — komplett Claude-frei;
│   │   │                   # bei vergangenem Ziel stattdessen <GoalRecap> (components/GoalRecap.tsx)
│   │   ├── WeeklyPlan.tsx  # Wochenplan + Constraint-Prompt + Validation-Banner + Wochenreview
│   │   ├── OuraCallback.tsx # /oura/callback: Oura-Code → connectOura() + erster Sync → /profile
│   │   └── Chat.tsx        # Globaler Coach-Chat mit Supabase-Persistenz; Button "In Plan übernehmen" unter
│   │                       # der letzten Coach-Nachricht (extractChatPlanRecommendation/applyPlanRecommendation)
│   ├── lib/
│   │   ├── supabase.ts     # Supabase Client + Types (Athlete, Activity, SportConfig, SeasonGoal, WeeklyPlan, CoachDecision, ...)
│   │   ├── strava.ts       # OAuth URL, Token Exchange via /api/strava-token, Activities, Streams, Laps
│   │   │                   # restoreSessionFromSupabase(): Session-Wiederherstellung aus Supabase (Single-User)
│   │   ├── dateUtils.ts    # ISO 8601 Datums-Helpers: getISOMonday(date), getISOSunday(monday), formatWeekRange(monday)
│   │   │                   # Woche beginnt Montag; toDateStr nutzt Lokalzeit (nicht UTC) — kritisch für CET/CEST
│   │   │                   # dayLabelForDate(date): Mo/Di/.../So-Key für PlanJson.days zu einem Datum
│   │   ├── coachContext.ts # buildCoachContext(): 8 Abschnitte inkl. [HARTE TRAININGS-CONSTRAINTS]
│   │   │                   # buildSpecialistContext(athleteId, sport): sportart-spezifische Historien
│   │   │                   # calculateSeasonPhase(weeksUntilEvent, override, sportType?) (exportiert) — sportType
│   │   │                   # (season_goals.sport_type, z.B. "Radfahren") wählt zwischen PHASE_LABELS (Lauf-Wortlaut)
│   │   │                   # und PHASE_LABELS_CYCLING (Grundlage/Aufbau/Wettkampfvorbereitung/Taper, Rad-Wortlaut)
│   │   │                   # calculateHRZones(), calculatePaceReference() (exportiert)
│   │   │                   # calculateHRZoneBounds(): Zonen-Untergrenzen als Zahlen (Basis von calculateHRZones()
│   │   │                   # UND dem Stimulus-Check); resolveHRProfile(athlete): effektive Max-HF (Tanaka-Fallback)
│   │   │                   # calculateFinishTimeProgression(): rechnet die Zielzeit-Schätzung rückwirkend an
│   │   │                   # mehreren Zeitpunkten neu (Progressions-Grafik in GoalDetail.tsx)
│   │   │                   # determineTrainingPhilosophy(sportType, hoursPerWeek): Polarisiert 80/20 vs.
│   │   │                   # effizienzfokussiert (Sweet-Spot-Base/Schwellen-fokussiert), aus SportConfig.hours_per_week
│   │   ├── coachPrompt.ts  # buildCoachSystemPrompt(athleteId): Promise<string> — dynamisch aus DB
│   │   │                   # LAUF_COACH_PROMPT | RAD_COACH_PROMPT | KRAFT_COACH_PROMPT (statisch)
│   │   ├── useVisibleTabs.ts        # useVisibleTabs(): TabDef[] — gefilterte/geordnete BottomNav-Tab-Liste
│   │   │                   # (Route/Icon/Label/Feature-Gate); einzige Quelle der Wahrheit für BottomNav.tsx + useTabSwipeNavigation.ts
│   │   ├── useTabSwipeNavigation.ts # useTabSwipeNavigation(): natives touchstart/touchend-Swipe zwischen Tabs
│   │   │                   # aus useVisibleTabs(); >60px + |Δx|>2×|Δy|, kein Wrap-Around, nur auf den 5 Haupt-Tabs aktiv
│   │   ├── weeklyPlan.ts   # DayPlan/PlanJson-Types, checkPlanConflicts(), dayMatchesSport(), insertPlanVersion()
│   │   │                   # (geteilte INSERT-only-Speicherlogik, aus WeeklyPlan.tsx extrahiert) — genutzt von
│   │   │                   # WeeklyPlan.tsx UND planRecommendation.ts
│   │   │                   # resolveDayZone(day): Zonenzahl (1-5) aus intensity-Präfix "Z1".."Z5", sonst null
│   │   ├── cyclingPower.ts # Rad-Plantage: Coggan-Wattzonen (+SS) aus FTP, applyCyclingPower() (Watt beim Erzeugen
│   │   │                   # in plan_json gespeichert), checkIndoorCap() (INDOOR_MAX_MIN=180), buildCyclingPlanRules()
│   │   ├── illness.ts      # Krank melden / wieder gesund: illness_periods, markSickDays(), applyReturnToPlan(),
│   │   │                   # returnWindowEnd() (Wiedereinstieg = Krankheitstage, min 2/max 7), illnessPromptLine()
│   │   ├── planRecommendation.ts # extractPlanRecommendation()/applyPlanRecommendation(): Coach-Empfehlung aus
│   │   │                   # claude_analysis gezielt in einen Plantag übernehmen (ActivityDetail.tsx-Button).
│   │   │                   # extractChatPlanRecommendation(): gleiches Prinzip für eine freie Chat-Nachricht
│   │   │                   # (Chat.tsx-Button) — extrahiert zusätzlich die Sportart selbst (vorher unbekannt).
│   │   │                   # applyPlanRecommendation() nimmt ein generisches source-Label statt activityName/-Id
│   │   │                   # (activityId optional) — von beiden Buttons gemeinsam genutzt
│   │   ├── oura.ts         # Oura-Ring: OAuth (getOuraAuthUrl/connectOura/disconnectOura), syncOuraData()
│   │   │                   # (App-Start, erst 60 Tage, dann immer die letzten 14 Tage neu), Ruhepuls-Übernahme,
│   │   │                   # buildOuraContextSection() für buildCoachContext(), fetchOuraNightBefore() für die Analyse
│   │   ├── weekReview.ts   # buildWeekReviewComparison(): Soll/Ist je Tag + Kennzahlen fürs Wochenreview (kein Claude-Call)
│   │   ├── goals.ts        # deactivatePastGoals(): vergangene Saisonziele automatisch auf active=false
│   │   ├── chartZones.ts   # hrZoneBands()/powerZoneBands()/dataDomain()/zoneForValue(): farbige Zonen-Bänder für die HF-/Watt-Charts
│   │   │                   # in ActivityDetail.tsx (Grenzen aus calculateHRZoneBounds() bzw. POWER_ZONES)
│   │   └── push.ts         # getPushSupport() (Feature-Detection inkl. iOS-Standalone-Check), enablePushNotifications()/
│   │                       # disablePushNotifications(), syncPushSubscription() — stiller Re-Subscribe bei jedem
│   │                       # App-Start (App.tsx Layout), fängt bekanntes iOS-Subscription-Expiry-Problem ab
│   ├── sw.ts               # Custom Service-Worker-Entry (injectManifest-Strategie, nicht generateSW) —
│   │                       # push/notificationclick-Handler; von tsconfig.json bewusst ausgeschlossen
│   │                       # (WebWorker- vs DOM-Lib-Konflikt mit dem Rest von src/)
│   └── vite-env.d.ts       # Env-Variable-Types
├── public/
│   ├── datenschutz.html, nutzungsbedingungen.html  # statisch, öffentlich; von der Oura-App-Registrierung verlangt
│                           # (bewusst ohne Kontaktdaten). Vercel liefert statische Dateien vor dem SPA-Rewrite aus
├── docs/
│   └── regelliste_rad_v1.md  # Entwurf validiertes Regelwerk Rad (FEST/LEITPLANKEN/KEINE REGEL, Evidenz-Noten);
│                       # Grundlage für geplante Code-Regeln, noch nichts davon implementiert
├── vite.config.ts          # PWA-Config (strategies: injectManifest, srcDir: src, filename: sw.ts) +
│                           # /api/analyse + /api/strava-token Middleware für lokales Dev
├── vercel.json             # SPA Rewrites + SW Cache-Header + Cron (send-daily-reminder) + Build-Config
└── .env                    # Credentials (nicht committen!)
```

## Env-Variablen (.env)
```
VITE_SUPABASE_URL=https://thjihbyyelqrrvdinzti.supabase.co
VITE_SUPABASE_ANON_KEY=...
VITE_STRAVA_CLIENT_ID=260874
STRAVA_CLIENT_SECRET=...    ← kein VITE_ Prefix — nur serverseitig in /api/strava-token
VITE_STRAVA_REDIRECT_URI=https://peakform-wheat.vercel.app/auth/callback
ANTHROPIC_API_KEY=...       ← kein VITE_ Prefix (nur serverseitig)
SUPABASE_SERVICE_ROLE_KEY=... ← kein VITE_ Prefix; nur in api/send-daily-reminder.ts (Cross-Athlet-Zugriff für Cron)
VITE_VAPID_PUBLIC_KEY=...   ← Web Push, öffentlich (Frontend pushManager.subscribe())
VAPID_PRIVATE_KEY=...       ← kein VITE_ Prefix — nur in api/send-daily-reminder.ts
VAPID_SUBJECT=mailto:...    ← optional, Default 'mailto:noreply@peakform.app' (bewusst kein persönlicher Kontakt im öffentlichen Repo)
VITE_OURA_CLIENT_ID=...     ← Oura-OAuth-App (developer.ouraring.com); ohne Wert ist die Oura-Sektion im Profil ausgeblendet
OURA_CLIENT_SECRET=...      ← kein VITE_ Prefix — nur in api/oura.ts
CRON_SECRET=...             ← schützt /api/send-daily-reminder; Vercel setzt automatisch den Authorization-Header, wenn diese Var gesetzt ist
```

## Lokale Entwicklung
```bash
npm run dev       # Vite Dev-Server auf localhost:5173
                  # /api/analyse + /api/strava-token als Vite-Middleware (kein vercel dev nötig)
```
**Login lokal:** Strava leitet nach dem OAuth-Login immer auf die Live-Adresse (`VITE_STRAVA_REDIRECT_URI`) um. Auf `localhost:5173` zeigt `Home.tsx` deshalb nur bei `import.meta.env.DEV` einen Button "Dev-Login (ohne Strava)" — seit 24.10.2026 nur noch für Test-Konten (Strava-ID 999000000–999999999, `listDevAthletes()`), echte Konten nicht mehr; festes Test-Konto "TEST" = `strava_athlete_id 999000001` (Rad-Ziel Mallorca, FTP 210, 2× Kraft + 3× Rad, Fake-Token — Strava-Abrufe schlagen dort erwartungsgemäß fehl) — `devLoginAs()` (`strava.ts`) setzt Session-Zustand (localStorage/sessionStorage/`pf_athlete_id`-Cookie) direkt aus Supabase. Im Produktions-Build wird der Button nicht gerendert. Nutzt dieselbe Datenbank wie live. Fehlen `ANTHROPIC_API_KEY`/`STRAVA_CLIENT_SECRET` in der lokalen `.env`, leitet die Dev-Middleware in `vite.config.ts` (`forwardToLive()`) `/api/analyse` und `/api/strava-token` an `peakform-wheat.vercel.app` weiter — lokal sind keine eigenen Schlüssel nötig, Claude-Calls laufen dabei aber über den Live-Zugang.

## Was ist implementiert ✅

### Foundation
- [x] React + Vite + Tailwind + PWA (theme_color: #1D9E75)
- [x] Supabase-Tabellen + RLS
- [x] Strava OAuth 2.0 Flow (code → /api/strava-token server-side → Supabase)
- [x] Strava Token-Refresh (automatisch, 60s Buffer, via /api/strava-token)
- [x] Persistente Session: `restoreSessionFromSupabase()` — kein erneuter Strava-Login bei leerem localStorage

### Dashboard & Aktivitäten
- [x] Dashboard: letzte 10 Aktivitäten, in Supabase gecacht
- [x] Dashboard: 4 quadratische Nav-Kacheln (💬 Coach / 📅 Plan / 🎯 Ziele / 👤 Profil)
- [x] Dashboard: Filter nach Trainingsart (🏋️🚴🏃), Logout-Icon; Filter-Wert in `sessionStorage` (`dashboard_filter`) gespiegelt — überlebt damit das Unmount/Remount von `Dashboard` beim Navigieren zu `/activity/:id` und zurück
- [x] Home.tsx: Auto-Redirect zu `/dashboard` wenn `athlete_strava_id` in localStorage
- [x] Dashboard: Echtzeit-Alert (Claude-Konflikt-Check nach Strava-Sync, sessionStorage-Gate, Amber-Banner + Modal)
- [x] Aktivitäts-Detail: Stats-Grid, Charts, Rundentabelle, Claude-Analyse
- [x] Aktivitäts-Detail: farbige Zonen-Bänder hinter dem HF-Chart bei allen Sportarten mit HF-Chart (Z1–Z5 via `resolveHRProfile()` + `calculateHRZoneBounds()`) und — nur bei Rad, indoor + outdoor — hinter dem Watt-Chart (Z1–Z6 aus `ftp_watts` via `POWER_ZONES`, Sweet Spot ausgelassen; FTP ist Rad-FTP) — `src/lib/chartZones.ts`. Grenzen werden bei jedem Seitenaufruf aus dem aktuellen Profil berechnet (FTP/Max-HF/Ruhepuls-Änderungen wirken sofort). Y-Achse auf den Datenbereich zugeschnitten; ohne FTP keine Watt-Bänder. Tooltip beim Verfolgen der Linie (Maus/Finger) zeigt Wert + Zone, z. B. "245 W · Z4" (`zoneForValue()`, nur wo Bänder gezeichnet werden)
- [x] Aktivitäts-Detail: "Zurück"-Button navigiert deterministisch zur Herkunftsseite statt sich auf Browser-History zu verlassen — Dashboard.tsx (`<Link>`) und WeeklyPlan.tsx (`navigate()`) übergeben beim Verlinken auf `/activity/:id` explizit `state: { from: '/dashboard' | '/plan' }`; der Button liest `location.state?.from` und navigiert dorthin. Nur wenn kein `from`-State vorhanden ist (z. B. Deep-Link/Reload), Fallback auf `navigate(-1)` (`window.history.state?.idx > 0`-Guard) bzw. zuletzt `/dashboard`
- [x] Markdown-Renderer

### Navigation
- [x] BottomNav: 5 Tabs (Home|Plan|Coach|Ziele|Profil), Tab-Reihenfolge/-Sichtbarkeit aus `useVisibleTabs()` (einzige Quelle der Wahrheit, feature-flag-gefiltert)
- [x] Swipe-Navigation zwischen BottomNav-Tabs: `useTabSwipeNavigation()` (nativ, kein Package) im Layout-Wrapper registriert; aktiv nur wenn aktueller Pfad einem der 5 Haupt-Tabs entspricht (sonst inert, z. B. `/activity/:id`, `/onboarding`); Schwelle horizontale Distanz >60px UND |Δx|>2×|Δy|; kein Wrap-Around an den Rändern; `DayCard` in WeeklyPlan.tsx trägt `data-swipe-ignore`, damit Gesten auf einer Karte/deren Drag-Griff die Swipe-Erkennung nicht auslösen (Kollisionsvermeidung mit dnd-kit-Drag + Long-Press-Kontextmenü)

### Krafttraining-Detailansicht (WeightTraining)
- [x] Hevy → Strava description Parser (`parseHevyDescription`)
- [x] Übungskarten mit Volumen-Pill + Muskelgruppe-Pill: `primaryMuscleLabel(name)` (`ActivityDetail.tsx`) rät die Muskelgruppe rein aus dem Übungsnamen über eine Keyword-Liste (`MUSCLE_LABELS`) — Hevy überträgt selbst keine Muskelgruppen-Metadaten. Enthält sowohl englische als auch deutsche Keywords (Hevy-Übungsnamen sind je nach Nutzer-Locale in beiden Sprachen), z.B. "Fliegende"/"Chest Fly" → Brust, "Seitheben"/"Lateral Raise" → Schulter, "Beckenheben"/"Hip Thrust" → Gesäß. Spezifischere Begriffe stehen vor generischen Fallbacks derselben Wortfamilie, wenn sie ein anderes Label brauchen (z.B. "enges Bankdrücken" → Trizeps vor dem generischen "Bankdrücken" → Brust)
- [x] activities.description: Cache-first (Supabase → Strava Detail-API Fallback)

### Coach-System
- [x] `buildCoachSystemPrompt(athleteId): Promise<string>` — dynamisch aus DB (FTP, Max HF, Saison-Phase, HF-Zonen, Pace-Referenz, A-Event)
- [x] `buildCoachContext(athleteId, threadId?)`: 8 Abschnitte parallel — `generatePlan()`/`startReview()` in WeeklyPlan.tsx übergeben seit Kurzem `threadId = athlete.id` mit (vorher nicht gesetzt), damit Abschnitt 7 (`[AKTUELLE CHAT-SESSION]`, letzte 20 Chat-Nachrichten) auch bei Plan-Generierung/-Review gefüllt ist — Wünsche/Absprachen aus dem Coach-Chat fließen so als Kontext ein. Kein hartes Erzwingen: Claude gewichtet den Chat-Kontext nur als ein Signal von mehreren, keine garantierte 1:1-Übernahme
- [x] `buildSpecialistContext(athleteId, sport)`: Lauf/Rad/Kraft-spezifische Historien
- [x] `LAUF_COACH_PROMPT` / `RAD_COACH_PROMPT` / `KRAFT_COACH_PROMPT`: statische Spezialcoaches
- [x] Coach-Routing (`getSpecialistPrompt(activityType)`) in ActivityDetail.tsx
- [x] Krafttraining-Analyse komplett von Lauf/Rad getrennt (`activeSport === 'strength'`, nur von `analyzeActivity()` so aufgerufen — Chat/Wochenplan unverändert): `buildCoachSystemPrompt()` liefert eine eigene Kraft-Variante (Kraft-Trainer-Rolle, Kraft-Coaching-Prinzipien, keine HF-Zonen/Lauf-Prinzipien/Datennutzungs-Beispiele, nur Kraft unter "Aktive Sportarten"); `buildCoachContext()` lässt Constraints, Trainingshistorie, Plan-History, Coach-Entscheidungen, Chat und letzte Aktivitäts-Analyse weg und zeigt vom Wochenplan nur die noch kommenden Kraft-Tage (sonst empfahl Claude vergangene Tage); `KRAFT_COACH_PROMPT` ohne "Laufsynergie", stattdessen Prioritäten-Abgleich Volumen ↔ Muskelgruppen-Prioritäten, plus explizites Verbot jeglicher Lauf-/Rad-/Saisonziel-Bezüge
- [x] `calculateSeasonPhase()`, `calculateHRZones()`, `calculatePaceReference()` in coachContext.ts
- [x] Recovery-Extraktion: `triggerRecoveryExtraction(analysisText, athleteId, activityId)` — fire-and-forget nach Analyse ODER beim Laden bestehender Analyse (on-load check: `if (act.claude_analysis && !act.recovery_checked)`); setzt `activities.recovery_checked=true` nach jedem Lauf unabhängig vom Ergebnis, bleibt bei Fehler `false` für Retry
- [x] Stimulus-Check (unzureichender Trainingsreiz): `triggerStimulusCheck(activity, athleteId)` in `activityAnalysis.ts` — im Gegensatz zur Recovery-Extraktion **kein Claude-Call**, rein deterministischer Ist/Soll-Vergleich. Löst über `dayLabelForDate()` (`dateUtils.ts`) den zur Aktivität gehörenden Plantag auf, liest dessen `intensity`-Präfix per `resolveDayZone()` (`weeklyPlan.ts`, parst `/^Z([1-5])/`) und vergleicht `activity.avg_hr` gegen die Zonen-Untergrenze aus `calculateHRZoneBounds()` (`coachContext.ts`, gleiche Karvonen-Formel wie `calculateHRZones()`, jetzt als Zahlen statt nur Text) minus 5 bpm Toleranz. Bewusst nur für Laufen und nur Z2/Z3 (kontinuierliche Belastung, wo Ø-HF ein verlässlicher Proxy ist) — Z1 ist gewollt leicht, Z4/Z5 meist Intervall-Strukturen mit Pausen, bei denen die Gesamt-Ø-HF kein verlässlicher Ist-Wert wäre. Bei struktureller Unterforderung: `coach_decisions`-Insert mit `decision_type: 'stimulus_insufficient'`. Aufruf-Stellen spiegeln `triggerRecoveryExtraction()` 1:1 (nach `analyzeActivity()` UND On-Load-Backfill in ActivityDetail.tsx via `!act.stimulus_checked`), läuft aber unabhängig von `claude_analysis`, da kein API-Call nötig ist. `generatePlan()` in WeeklyPlan.tsx liest `stimulus_insufficient`-Decisions der letzten 14 Tage (weiteres Fenster als Recovery, da Progressions-Signale länger nachwirken dürfen als Verletzungs-Flags) und injiziert sie als eigene "STIMULUS-SIGNALE"-Regel in den Plan-Prompt (niedrigere Priorität als `recoverySection`, überschreibt nie die harten Tage-Constraints). Schließt die Lücke, dass bisher nur `calculateDynamicZ2Pace()` datengetrieben war (Pace-Referenz aus echten Läufen neu berechnet) — die Reaktion darauf ("Intensität erhöhen") hing komplett von Claudes Freitext-Interpretation der letzten Analyse ab, ohne Erzwingung. `resolveHRProfile()` (`coachContext.ts`) wurde aus `buildCoachSystemPrompt()` extrahiert (Tanaka-Fallback-Formel für Max-HF aus Geburtsjahr), damit Prompt-Text und Stimulus-Check dieselbe HF-Zonen-Basis nutzen
- [x] RPE-Erfassung (Rate of Perceived Exertion, 1-10): Picker in ActivityDetail.tsx (nur Laufen, unter dem Stats-Grid), Tap speichert sofort per `saveRpe()` (kein Modal, keine Debounce — Button-Hervorhebung ist die Bestätigung). Zweck: HF ist nur ein Proxy für Trainingsreiz und kann täuschen (Hitze, Schlafmangel, Brustgurt-Ausrutscher) — RPE liefert ein unabhängiges zweites Signal. Zwei Verwendungen: (1) `activityAnalysis.ts`s `activityBlock`-Prompt zeigt Claude die RPE, damit die Zonen-Audit-Analyse HF/RPE-Diskrepanzen kommentieren kann; (2) `WeeklyPlan.tsx`s `stimulusRows`-Query filtert `stimulus_insufficient`-Decisions per `.or('rpe.is.null,rpe.lte.6', { foreignTable: 'activities' })` — eine hohe RPE (≥7) bei einer als "zu leicht" geflaggten Einheit widerspricht dem HF-Befund, das Signal fließt dann NICHT als harte Regel in die nächste Plan-Generierung ein (`coach_decisions`-Zeile bleibt aber erhalten, nur query-seitig ausgeblendet). Kein Zeitproblem mit dem automatischen `triggerStimulusCheck()` (läuft sofort nach Sync, bevor RPE existieren kann): die Decision wird wie bisher sofort auf HF-Basis angelegt, der RPE-Filter greift erst später beim nächsten `generatePlan()`-Aufruf, wenn die RPE typischerweise längst eingetragen ist
- [x] Intervallstruktur-Erkennung ohne brauchbare Rundendaten (Lauf + Rad): GPS-Uhren/Bike-Computer legen automatisch distanz-/zeitbasierte "Auto-Laps" an (meist exakt 1 km bzw. feste Zeitspanne) — `isGenericAutoSplit(laps)` (`activityAnalysis.ts`) erkennt diese (alle Runden bis auf die letzte haben nahezu identische Distanz ODER Dauer, Schwankung <5% vom Mittelwert) und verwirft sie als für eine Intervallanalyse ungeeignet. Fehlen brauchbare Runden (keine ODER nur generische Auto-Splits) UND der Plantag gibt Z4/Z5 vor ODER die Aktivität ist manuell als Intervalltraining markiert (`activities.is_interval`, Toggle "Intervalltraining?" in `ActivityDetail.tsx`, nur Lauf/Rad sichtbar — `toggleIsInterval()` speichert sofort und stößt automatisch eine Neu-Analyse an, da die automatische Analyse nach dem Sync meist schon vorher lief), segmentiert `detectEffortSegments(data, sport)` den ohnehin vorhandenen Sekundenverlauf (Tempo/Watt + Puls) deterministisch in Belastungs-/Erholungsblöcke — Schwelle ist die Mitte zwischen 25.- und 75.-Perzentil des Effort-Werts DIESER Aktivität selbst (keine festen Zonen-Grenzen, passt sich automatisch ans Leistungsniveau an), funktioniert dadurch gleichermaßen für Lauf und Rad sowie für unterschiedliche Intervalllängen. `formatDetectedIntervals()` gibt nur bei ≥2 erkannten Wiederholungen eine "Intervall N"-Liste aus (sonst `null`, keine geratene Zusatzinfo), Mindest-Wiederholungsdauer relativ zur beobachteten Median-Intervalldauer statt fixer Sekundengrenze. Ersetzt den ursprünglichen Ansatz, Claude eine rohe Sekundentakt-Liste zum Selbst-Erkennen zu geben — der war zu ungenau (ein echtes 6×1km-Schwellentraining wurde als "5 Blöcke à 7-15 Min" statt der tatsächlichen 6 Wiederholungen gelesen)
- [x] Lauf-/Rad-Rundendaten für die Analyse aufbereitet (`analyzeActivity()`, `activityAnalysis.ts`; Strava-Daten und Rundentabelle in ActivityDetail.tsx bleiben unverändert): `mergeLapFragments()` hängt Runden-Reste (< 30 s UND < 10 % der Runde davor) an die vorherige Runde an — entstehen, wenn ein Auto-km kurz vor dem manuell gedrückten Intervall-Ende fällt ("5:50 + 0:09" statt 5:59), Claude las sie als eigene "Spitzen"/Messfehler; gewollt kurze Belastungen (z.B. 15-s-Steigerungen nach 60 s Trab) bleiben durch die 10-%-Bedingung erhalten. Jede Runde trägt bei Läufen das Tempo (min/km) und, ab 2 Min Rundendauer, die "Ende-HF" (Ø der letzten 60 s, `lapEndHr()` über `start_index`/`end_index` in die Sekunden-Streams) — der Runden-Ø-Puls eines Intervalls ist wegen der verzögerten Puls-Reaktion systematisch zu niedrig. `LAUF_COACH_PROMPT` legt fest, was maßgeblich ist: Z1/Z2 Puls; Z4/Z5 Tempo + Ende-HF (nie Ø-Puls); Z3 am Stück beides ab Minute 3–4; bei Widerspruch entscheidet die RPE; stimmt das Tempo, aber der Puls erreicht nie den Zielbereich, wird das als Kalibrierungsproblem (Zonen vs. Tempo-Vorgaben) benannt, nicht als Disziplinproblem
- [x] Analyse ohne Bezug auf vergangene Ziele (`analyzeActivity()`): `buildCoachContext()` zeigt nur Ziele mit `event_date >= heute` (gilt auch für Chat/Wochenplan; `active` allein reicht nicht, `deactivatePastGoals()` läuft fire-and-forget). Mit `forAnalysis = true` entfallen zusätzlich letzte Analyse, Plan-History, Review-Notizen und Plan-Zusammenfassung, Coach-Entscheidungen nur noch `recovery_required`/`review_constraint` der letzten 7 Tage — vergangene Ziele wanderten sonst über diese Texte von Analyse zu Analyse weiter ("Erholung nach Amsterdam"). `NO_PAST_GOALS_RULE` hängt am Ende des System-Prompts. Ohne kommendes Ziel irgendeiner Priorität (`hasUpcomingGoal()`, `goals.ts`) gilt zusätzlich `SESSION_ONLY_RULE`: keine Ziel-/Phasen-/Zielpace-Angaben, auch keine Coach-Entscheidungen, nur die Einheit an sich; ein `season_phase_override` wird dabei bewusst ignoriert. Kraft-Analysen sind ohnehin zielfrei
- [x] Coach-Empfehlungen müssen zum tatsächlichen Wochenplan passen: fester Prompt-Abschnitt "EMPFEHLUNGEN MÜSSEN ZUM PLAN PASSEN" (`coachPrompt.ts`, wirkt global für Aktivitäts-Analyse UND Chat) verlangt den Abgleich jeder Empfehlung mit dem `[AKTUELLER WOCHENPLAN]`-Kontext für den betreffenden Tag (kein Erfinden von Trainingsinhalten für einen dort eingetragenen Ruhetag) UND die explizite Wochentag-Nennung, wenn sich eine Empfehlung auf einen anderen Tag als heute bezieht (nie "heute" sagen für einen Planinhalt, der laut Kontext an einem anderen Tag steht) — realer Bug: ein für morgen geplanter Z2-Lauf wurde als "heute" empfohlen, obwohl heute laut Plan ein Ruhetag war
- [x] Automatische Analyse nach Sync (`syncActivitiesToSupabase()` fire-and-forget-Sweep über `claude_analysis IS NULL`, sowie `WeeklyPlan.tsx`s `closeOutstandingAnalyses()`-Fallback) läuft pro Aktivität exakt einmal: `claimActivityForAnalysis(activityId)` claimt atomar über `analysis_claimed_at` (conditional UPDATE), bevor `analyzeActivity()` aufgerufen wird — verhindert doppelte Claude-Calls bei gleichzeitigen Syncs (React StrictMode Doppel-Mount, Dashboard+WeeklyPlan). Claim wird nach Erfolg/Fehlschlag zurückgesetzt; nach 2 Min als abgelaufen behandelt (Selbstheilung bei abgebrochenem Tab). Manueller "Neu analysieren"-Button in ActivityDetail.tsx umgeht den Claim bewusst (soll immer laufen)
- [x] Coach-Empfehlung gezielt in den Wochenplan übernehmen: Button "Empfehlung übernehmen" in ActivityDetail.tsx (nur Lauf/Rad — Kraft-Tage tragen einen festen "Workout I/II/III"-Namen, siehe WeeklyPlan-Sektion, in den keine Freitext-Empfehlung passt). `extractPlanRecommendation()` (`src/lib/planRecommendation.ts`) extrahiert die Empfehlung aus `claude_analysis` per `/api/analyse`-Call strukturiert als JSON (Tag/Dauer/Distanz/Intensität/Beschreibung); Zielwoche (aktuelle/nächste) wird deterministisch aus dem genannten Wochentag berechnet, nicht von Claude geraten. Bestätigungsdialog zeigt die Empfehlung editierbar, Tag-Dropdown nur mit Tagen, die im Zielplan bereits dieselbe Sportart tragen (`dayMatchesSport()`) — ändert nie die Trainingstag-Struktur, nur `duration_min`/`distance_km`/`intensity`/`description` eines bestehenden Tages. `applyPlanRecommendation()` speichert INSERT-only (version++) über `insertPlanVersion()` (`src/lib/weeklyPlan.ts`, geteilte Speicherlogik, extrahiert aus `WeeklyPlan.tsx`s `saveManualPlanChange()`), plus `coach_decisions`-Audit-Eintrag (`decision_type: 'plan_recommendation_applied'`, `related_activity_id` gesetzt). Laufen behält dabei immer `distance_km: null` (bestehende Invariante)
- [x] Gleiches Übernahme-Feature jetzt auch im globalen Coach-Chat (Chat.tsx): Button "In Plan übernehmen" unter der letzten Coach-Nachricht. `extractChatPlanRecommendation()` (`src/lib/planRecommendation.ts`) extrahiert zusätzlich zu Tag/Dauer/Distanz/Intensität/Beschreibung auch die Sportart selbst aus dem Chat-Fließtext (anders als bei der Aktivitäts-Analyse dort vorher nicht bekannt); liefert Claude `sport: null` (Kraft oder unklare Nachricht), bricht die Übernahme mit Fehlermeldung ab — gleiche Kraft-Invariante wie beim Aktivitäts-Analyse-Pfad. `applyPlanRecommendation()` wurde dafür generalisiert: `activityName`/`activityId` → optionales `source`-Freitext-Label (z. B. `"Chat-Empfehlung"` vs. `Analyse von "<Aktivitätsname>"`), `activityId` bleibt optional (aus dem Chat heraus gibt es keine Aktivität) — von beiden Einstiegspunkten (ActivityDetail.tsx UND Chat.tsx) genutzt
- [x] Der Coach behauptet im Chat NICHT, den Plan bereits gespeichert/aktualisiert zu haben ("Plan aktualisiert ✅" o.ä.) — Chat.tsx schreibt technisch nie in `weekly_plans` (nur `chat_messages`), ein solcher Claim wäre also immer eine Halluzination. Fester Prompt-Abschnitt in `coachPrompt.ts` (`buildCoachSystemPrompt()`, wirkt global für alle Claude-Calls inkl. Chat) verpflichtet den Coach stattdessen, die Empfehlung konkret zu formulieren und auf den "In Plan übernehmen"-Button zu verweisen
- [x] Von Strava selbst erkannte Bestzeiten (alle Standarddistanzen, nicht nur 5k) als Datenquelle: `saveStravaPrsIfPresent(athleteId, bestEfforts, activityDate)` (`strava.ts`) liest das `best_efforts`-Array aus der Strava Activity-Detail-Response (`fetchActivityDetail()`, dort um das Feld erweitert) und schreibt jeden Eintrag mit `pr_rank: 1` in `athletes.strava_prs` (JSON-Map, Key = Stravas Distanz-Name lowercased, z.B. `"5k"`, `"10k"`, `"half-marathon"`, `"marathon"` — vollständige Liste + km-Werte in `STANDARD_DISTANCES_KM`, `coachContext.ts`). `pr_rank: 1` heißt: athletenweite Bestzeit über diese Distanz zum Abfragezeitpunkt, direkt aus GPS/Zeit-Daten — nicht hochgerechnet. Read-modify-write pro Aktivität (bestehende Distanzen bleiben erhalten). Aufruf an beiden bestehenden `fetchActivityDetail()`-Stellen, die ohnehin schon `splits_metric` cache-first laden: `activityAnalysis.ts`s `analyzeActivity()` (automatischer Pfad nach jedem Sync) UND `ActivityDetail.tsx` (falls die Hintergrund-Analyse beim Seitenaufruf noch nicht gelaufen ist). Läuft nur beim *erstmaligen* Detail-Fetch einer Aktivität (cache-first über `splits_metric_json`); ältere, schon gecachte Aktivitäten erfasst `backfillStravaPrs()` (nächster Punkt). Für die 5k-Pace-Referenz priorisiert `buildCoachSystemPrompt()` weiterhin `best_5k_seconds` (manuell im Profil) > `strava_prs['5k']` > `estimateBest5kFromActivities()`-Riegel-Schätzung. Ersetzt die frühere 5k-spezifische `strava_best_5k_seconds`/`_at`-Speicherung (Spalten bleiben ungenutzt in der DB, nicht gedroppt, um den zum Umstellungszeitpunkt bereits live deployten Code nicht zu brechen)
- [x] `backfillStravaPrs(athleteId)` (`strava.ts`): einmaliger Nachhol-Check für genau die Lücke oben — holt für die letzten 20 Läufe (`BACKFILL_RUN_LIMIT`) parallel `fetchActivityDetail()` unabhängig vom `splits_metric_json`-Cache (ohne diesen zu verändern), führt alle gefundenen `pr_rank: 1`-Distanzen client-seitig zusammen und schreibt sie in EINEM Schreibzugriff (bewusst kein `Promise.all` von `saveStravaPrsIfPresent()`-Aufrufen — bei bis zu 20 gleichzeitigen read-modify-write-Zugriffen auf dieselbe Zeile würden sich gefundene Distanzen sonst gegenseitig überschreiben). Gate über `athletes.strava_prs_backfill_done` (athletenweit, nicht pro Aktivität wie `recovery_checked`/`stimulus_checked`, da einmaliger Vorgang) — wird erst nach erfolgreichem Durchlauf gesetzt, unabhängig davon ob ein PR gefunden wurde. Bei Fehlschlag (z. B. `getValidAccessToken()` wirft wegen abgelaufenem Refresh-Token) bleibt das Flag `false` und der nächste App-Start versucht es erneut — silent failure analog zu `syncPushSubscription()`. Getriggert fire-and-forget in `App.tsx`s Layout-`useEffect` direkt neben `syncPushSubscription()`, no-op sobald das Flag gesetzt ist
- [x] Strava-PR sichtbar im Profil (`Profile.tsx`, "5k Bestzeit"-Feld): ist `best_5k_seconds` leer, zeigt eine "Strava-PR erkannt: MM:SS (Datum) — übernehmen?"-Zeile den Wert aus `athlete.strava_prs['5k']` als Klick-Vorschlag (übernimmt nur ins Eingabefeld, speichert nicht automatisch — Auto-Save greift danach wie gewohnt). Gleiche Priorität wie in `buildCoachSystemPrompt()`: die Riegel-Schätzungs-Zeile ("Geschätzt aus deinen letzten Läufen") erscheint nur, wenn WEDER eine manuelle PB NOCH ein Strava-PR vorliegt — die zugehörige `estimateBest5kFromActivities()`-Query beim Laden von Profile.tsx läuft entsprechend auch nur in diesem Fall
- [x] Ziel-Detailseite (`src/pages/GoalDetail.tsx`, Route `/goals/:id`, von einer Ziel-Karte in `Goals.tsx` verlinkt): zeigt (1) eine 4-Segment-Phasen-Grafik (Readaptation/Grundlage/Wettkampfvorbereitung/Taper, aktuelle Phase hervorgehoben) aus `calculateSeasonPhase()` — bereits bestehende, rein deterministische Logik, kein neuer Code nötig — und (2) für Laufziele mit hinterlegter Distanz eine geschätzte Zielzeit. Komplett ohne Claude-Call — reine Arithmetik auf echten `activities`/`strava_prs`/HF-Daten (`coachContext.ts`), damit die Schätzung nie "erfunden" wirkt. `calculateSeasonPhase()` gibt zusätzlich `progressPct` zurück (0–100, aus dem Wochen-Countdown innerhalb der Phasengrenzen `PHASE_WEEK_BOUNDS`; `null` bei manuellem `season_phase_override`, da dort keine Zeitbasis existiert) — bereits durchlaufene Phasen zeigt die Balkengrafik grün gefüllt mit gelbem Stern (`IconStar`) statt der Ausgangsfarbe. Zwei Methoden, `GoalDetail.tsx` versucht sie in dieser Reihenfolge:
  - **Primär — `estimateGoalFinishTimeFromEfficiency()`** (Tempo-Puls-Effizienz, VO2max-Modell nach Daniels & Gilbert 1979 + ACSM-%HFR≈%VO2R-Beziehung): schätzt die aktuelle aerobe Fitness aus dem Verhältnis von Tempo zu Herzfrequenz während normaler, durchgehender Läufe (≥10 Min, 30–90% Herzfrequenzreserve — der von ACSM validierte Bereich) und rechnet daraus per Bisektion die Zielzeit für die Ziel-Distanz. Braucht dafür KEINEN Maximaleinsatz — funktioniert genauso aus einem bewusst ruhig gelaufenen Grundlagenlauf, weil Fitness über die Tempo/Puls-Relation abgelesen wird statt über die erreichte Zeit selbst. Löst damit gezielt die Schwäche der reinen Distanz-Hochrechnung (s.u.): in einer Grundlagenphase mit bewusst gedrosseltem Pulsbereich lieferte die alte Methode systematisch zu langsame Schätzungen, weil kein Trainingslauf ein echter Maximaleinsatz war. Nimmt den Median der 3 höchsten VO2max-Einzelschätzungen aus mind. 3 qualifizierenden Läufen der letzten 180 Tage (schlechte Tage — Hitze, Schlafmangel — drücken die implizierte VO2max fälschlich nach unten, bessere Tage liegen näher an der wahren Fitness). Braucht eine hinterlegte Ruhe-Herzfrequenz (Karvonen-Basis), sonst `null` → Fallback. `confidence` hängt von Datenmenge und ob die Maximal-HF gemessen (nicht nur Tanaka-geschätzt) ist ab.
  - **Fallback — `estimateGoalFinishTime()`** (Distanz-Anker + Riegel-Formel, ursprüngliche Methode): greift nur, wenn die Effizienz-Methode `null` liefert (keine Ruhe-HF hinterlegt oder zu wenige qualifizierende Läufe). Wählt als Rechen-Anker den Kandidaten (Strava-Bestzeit ODER echten Trainingslauf ≥ 3 km), dessen Distanz der Zieldistanz am nächsten kommt, und überbrückt die Differenz per Riegel-Formel (`riegelProject()`, geteilt mit `estimateBest5kFromActivities()`). Ist der nächstgelegene Kandidat mehr als 6x von der Zieldistanz entfernt: kein Wert statt einer faktisch geratenen Schätzung.

  Beide Methoden liefern denselben `GoalFinishEstimate`-Typ (inkl. fertig formatiertem `basisText` in Klartext, z.B. "Berechnet aus deiner Tempo-Puls-Effizienz der letzten X passenden Läufe" bzw. "Basierend auf deiner X-km-Bestzeit vom Datum") — `GoalDetail.tsx` muss dadurch nicht wissen, welche Methode gerade gegriffen hat, um sie anzuzeigen. Klick auf `basisText` öffnet ein Overlay mit einer laienverständlichen Erklärung der jeweiligen Methode + 1-2 Quellenangaben (`METHOD_EXPLANATION`, statischer Text in `GoalDetail.tsx`, kein Claude-Call).
  - **Entwicklung der Zielzeit (Grafik):** `calculateFinishTimeProgression()` (`coachContext.ts`) rechnet dieselbe Methodenkette (Effizienz → Distanz-Anker) rückwirkend an 8 Zeitpunkten im 14-Tage-Abstand (letzte 98 Tage) neu — jeweils NUR mit den Läufen/Strava-PRs, die zum jeweiligen Zeitpunkt bereits vorlagen (eigenes 180-Tage-Fenster pro Auswertungspunkt, PRs nach ihrem `at`-Datum gefiltert), damit kein späterer Formfortschritt fälschlich in frühere Punkte durchsickert; HF-Profil wird als aktuell für alle Zeitpunkte angenommen (keine Historie davon vorhanden). Punkte ohne genug Daten werden ausgelassen statt als 0 geplottet. `GoalDetail.tsx` zeigt das als Recharts-`LineChart` mit invertierter Y-Achse (oben = schneller), nur ab ≥2 Punkten sichtbar.
- [x] Datenbasierte Phasenfortschritts-Beschreibung (`calculatePhaseProgressNarrative()`, `coachContext.ts`): ersetzt in der Phasen-Karte die reine `progressPct`-Prozentzahl (sagt nur etwas über verstrichene Kalenderzeit, nichts über tatsächliches Training) durch einen Satz aus echten Aktivitätsdaten, wo möglich — Hintergrund: bei zwei Athleten mit identischem Wochen-Countdown bis zum Event zeigte die reine Kalenderrechnung exakt denselben Fortschritt, unabhängig davon ob überhaupt trainiert wurde. Je Phase ein anderes Signal: **Grundlage** — Ø-Wochenkilometer letzte 4 Wochen vs. die 4 Wochen davor (braucht ≥2 Läufe je Fenster); **Wettkampfvorbereitung** — Anteil der Läufe der letzten 4 Wochen mit `avg_hr` ≥ der Z3-Untergrenze aus `calculateHRZoneBounds()` (braucht ≥3 Läufe mit HF-Daten), d.h. wie viele Einheiten im Tempo-/Schwellenbereich liefen; **Readaptation** — größte Trainingspause (≥14 Tage) in den letzten 180 Tagen plus Zeitpunkt der Rückkehr (nur relevant, wenn die Rückkehr ≤30 Tage zurückliegt), echte Wiedereinstiegs-Erkennung statt der reinen "mehr als X Wochen bis zum Event"-Annahme. **Taper** liefert bewusst immer `null` — die Trainingslehre plant den Taper kalendarisch VOR dem Rennen (gezielte Trainingsreduktion), es gibt kein Datensignal, das ihn sinnvoll ersetzen könnte. Gibt `null` zurück, wenn die jeweiligen Mindestdatenmengen fehlen — `GoalDetail.tsx` fällt dann auf die alte `progressPct`-Prozentzahl zurück (gleiches Fallback-Pattern wie bei der Zielzeit-Schätzung: primär datenbasiert, Kalender-Schätzung nur als Notlösung). Nur für Laufen (`g.sport_type === 'Laufen'`), analog zu den Zonen-/Pace-Referenzen im Rest des Projekts.

### Profil
- [x] Name, FTP, Max HF, Gewicht, Trainingstage (1–7)
- [x] Leistungsdaten gruppiert: oben sportartübergreifend Max HF/Ruhe-HF/Gewicht, darunter Gruppe "Radfahren" (Wattmessung + FTP, nur wenn Rad gewählt) und Gruppe "Laufen" (5k Bestzeit, nur wenn Laufen gewählt), je mit Trennlinie + Überschrift mit Sport-Icon
- [x] Sportarten-Akkordeon mit Stepper — Invariante: `Σdays ≤ trainingDays` technisch erzwungen
  - [x] Pill-Klick: Overflow-Schutz in `toggleSport` (fügt nur hinzu wenn Kapazität vorhanden)
  - [x] Stepper − bei days=1: Sportart wird explizit entfernt, Stepper schließt
  - [x] Stepper + disabled wenn `totalDays >= trainingDaysNum`
  - [x] `clampSportDays(n)`: Training-Tage-Reduktion → Sport-Tage proportional reduzieren
  - [x] Optionales Stundenfeld "Ø Std./Woche" bei Rad/Lauf (`SportConfig.hours_per_week`) — steuert die Trainingsphilosophie (Polarisiert vs. effizienzfokussiert) in der Wochenplan-Periodisierung, siehe Wochenplan-Sektion. Ohne Angabe wird nichts erzwungen (kein Raten aus fehlender Information)
- [x] Körperziele (Mehrfachauswahl), Coach-Stil, Coach-Fokus Freitext
- [x] Equipment-Sektion: Kurzhanteln/Bänder/Körpergewicht/Klimmzugstange/Gym (Gym = Mutex)
- [x] Ästhetik-Ziele: Drag & Drop Ranking (via @dnd-kit) — nur wenn "Muskelaufbau" oder "Gewicht reduzieren" aktiv
- [x] Trainingsphase: Auto-Anzeige + Segmented Control (Auto/Override); `season_phase_override` in DB
- [x] Auto-Save 800ms Debounce
- [x] Konto löschen: rot abgesetzte Sektion ganz unten, Bottom-Sheet-Modal mit Zwei-Stufen-Bestätigung ("Ja, endgültig löschen"); Ablauf: `deauthorizeStrava()` (POST `/api/strava-token` mit `grant_type: 'deauthorize'`, proxied zu `strava.com/oauth/deauthorize` — schlägt der Call fehl z.B. bei bereits abgelaufenem Token, wird trotzdem fortgefahren, Athlet bekommt am Ende Hinweis auf manuelles Trennen unter strava.com/settings/apps) → danach `supabase.rpc('delete_athlete_account', { p_athlete_id })`; Supabase-Funktion `delete_athlete_account(p_athlete_id UUID)` (SECURITY DEFINER, siehe Kapitel 18) löscht in einer Transaktion chat_messages → coach_decisions → weekly_plans → activities → season_goals → athletes (FK-Reihenfolge), Rückgabe = Anzahl gelöschter athletes-Zeilen (Client verifiziert `=== 1`); bei Fehler automatischer Rollback, Athlet bleibt eingeloggt mit Fehlermeldung im Modal; `p_athlete_id` kommt ausschließlich aus dem geladenen Session-Athleten, nie aus Query-Parametern; bei Erfolg identischer Cleanup wie Logout (`localStorage`/`sessionStorage`/`pf_athlete_id`-Cookie) + Redirect zu `/`

### Saison-Ziele
- [x] A/B/C-Priorität, Countdown in Tagen, Add/Edit-Modal
- [x] Deaktivieren (active = false, kein DELETE)
- [x] "Nächstes A-Ziel" überall nur mit `event_date >= heute` (WeeklyPlan-Phasen-Badge + `generatePlan()`, `buildCoachSystemPrompt()`, `buildCoachContext()`-Countdown, Profile.tsx) — vorher gewann ein vergangenes, noch aktives A-Ziel (frühestes Datum) und die Phase stand dauerhaft auf Taper (realer Fall: Amsterdam 8K vorbei, Mallorca 312 als neues Ziel ignoriert)
- [x] Vergangene Ziele automatisch deaktivieren: `deactivatePastGoals()` (`goals.ts`) setzt `active = false` für Ziele mit `event_date < heute` (Renntag selbst bleibt aktiv), fire-and-forget im App.tsx-Layout neben `backfillStravaPrs()`, in Goals.tsx zusätzlich vor dem Laden abgewartet
- [x] Goals.tsx: zugeklappter Bereich "Vergangene Ziele" (nur `active = false` UND `event_date < heute` — von Hand verworfene Zukunftsziele bleiben ausgeblendet), Karten verlinken auf `/goals/:id`
- [x] Rückblick (`GoalRecap.tsx`, von GoalDetail.tsx statt Phasen-Grafik gezeigt, sobald `event_date < heute`): **Ergebnis** — Rennaktivität = `race_activity_id` oder automatisch längste Aktivität der Zielsportart am Renntag, "Andere Aktivität wählen" bei mehreren; Stats (Watt nur bei Rad); **Prognose vs. Realität** (nur Laufen) über `calculateFinishTimeProgression()` mit Renntag als letztem Auswertungspunkt, gerechnet für die tatsächlich gelaufene Distanz (Strecken weichen vom Zielwert ab, z.B. "8K" = 7,47 km); **Vorbereitung** (12 Wochen): Einheiten/km/h/längste Einheit der Zielsportart, Einheiten gesamt, Plantreue (`calculatePrepStats()`: geplante Nicht-Ruhetage der neuesten Planversion je Woche vs. Tage mit Aktivität passender Sportart bzw. `_fulfilledBy`), Krankheitstage aus `illness_periods`; **Zielzeit-Kurve** bis zum Renntag, echte Rennzeit nur als gelber Punkt am Renntag (keine durchgehende Linie — Nutzerwunsch); **"Wie lief's für dich?"** (`recap_user_notes`); **Coach-Fazit** per `/api/analyse`, einmal erstellt und in `recap_summary` gespeichert, "Neu erstellen" möglich. Fazit nutzt bewusst NICHT `buildCoachSystemPrompt()` (enthält aktuelles A-Ziel + Saisonphase), sondern einen eigenen System-Prompt mit Coach-Stil aus `COACH_STYLE_PROMPTS` — Nutzerwunsch: kein Ausblick auf kommende Ziele, v.a. nicht bei anderer Sportart; eigene Einschätzung des Athleten hat Vorrang vor der Zahlen-Interpretation

### Wochenplan
- [x] Plan-Generierung mit harten Constraints + sportwissenschaftlichen Regeln
- [x] Krafttraining-Rotation: Workout I → II → III → I, fest per Code statt per Prompt — `applyWorkoutRotation()` (`weeklyPlan.ts`) überschreibt nach jeder Plan-Generierung (WeeklyPlan.tsx `generatePlan()` UND Dashboard.tsx Echtzeit-Anpassung) die Kraft-Tage der Reihe nach; Claude legt nur fest, AN WELCHEN Tagen Kraft stattfindet. Die Rotation läuft über Wochengrenzen weiter (Basis: letztes geplantes Workout der jüngsten Vorwoche mit Kraft-Tag, neueste Version je Woche) — bei 2 Kraft-Tagen/Woche ergibt das I,II | III,I | II,III, nie zweimal dasselbe Workout direkt hintereinander. Vorher stand die Rotation nur im Prompt, und Claude begann jede Woche wieder bei Workout I (bei 2 Kraft-Tagen kam Workout III nie dran)
- [x] Rad-Tage mit Watt-Vorgaben + Indoor/Outdoor (`src/lib/cyclingPower.ts`, Regelliste Rad v1 F1/L4/L9): Claude liefert pro Rad-Tag nur `location` ('indoor'|'outdoor'), Zonen-Präfix in `intensity` (Z1–Z6 oder SS = Sweet Spot 88–94 % FTP) und optional `main_set` (`[{reps, minutes, zone, rest_min}]`, nur Hauptblöcke); die Watt-Bereiche (`power` für die Gesamteinheit, `low`/`high` je Block) rechnet `applyCyclingPower()` aus `athletes.ftp_watts` und speichert sie mit in `plan_json` — FTP-Änderung wirkt erst ab dem nächsten erzeugten Plan. Indoor-Standard, wenn der Sonntag der Planwoche in Nov–Feb liegt; Indoor-Obergrenze 180 Min (persönliche Leitplanke, nicht belegt) als harte Prüfung `checkIndoorCap()` neben `validateConstraints()`. SS/Z6 zählen in `checkPlanConflicts()` als intensiv. Auch in Dashboard-Echtzeit-Anpassung angewendet; `applyPlanRecommendation()` verwirft bei Rad `main_set`/`power` (Freitext passt nicht zur alten Struktur); Analyse bekommt bei `VirtualRide` einen Indoor-Hinweis (Puls drinnen höher, Watt maßgeblich)
- [x] Indoor/Outdoor manuell wechseln: Lange-Drücken-Menü eines Rad-Tages "Auf Indoor/Outdoor wechseln" (`toggleLocation()`/`handleToggleLocation()`, WeeklyPlan.tsx), gespeichert wie andere manuelle Änderungen (INSERT-only). Inhalt (Zonen, Watt/Puls, Intervalle) bleibt bewusst gleich, kein Claude-Call — Leistung ist ortsunabhängig; einzige Anpassung: nach Indoor wird die Dauer auf `INDOOR_MAX_MIN` (180) gekürzt, mit Hinweis im Toast. Outdoor verlängert nie automatisch
- [x] Rad ohne Wattmessung (`athletes.has_power_meter = false`, Schalter "Wattmessung" in der Profil-Gruppe "Radfahren", FTP-Feld nur bei an): `resolveCyclingTargets()` liefert statt FTP die HF-Zonengrenzen aus `calculateHRZoneBounds()` (dieselben wie beim Laufen; SS = Mitte Z3 bis Mitte Z4). `applyCyclingPower()` setzt dann `targets: 'hr'`, `hr` je Tag und `hr_low/hr_high` je Intervall; Z5/Z6 nur nach Gefühl (Puls zu träge), Z4 "Puls am Ende". Anzeige bewusst knapp (Nutzerwunsch): "Gefühl x–y/10 · a–b bpm" bzw. "a–b W" — keine Sprechtest-/Ventilator-Hinweise, keine "Rest locker"-Zeile; Indoor/Outdoor-Badge mit `IconIndoor`/`IconOutdoor` (react-icons/fa6 wie die Sport-Icons, keine Emojis). Prompt-Regel 14: description nur Ablauf der Einheit, ohne Intensitäts-/Sprechtest-Angaben (Claude schrieb sonst von sich aus "ganze Sätze möglich"). Coach-System-Prompt verbietet ohne Wattmessung Watt-Empfehlungen. Geschätzte Strava-Watt (`device_watts = false`) zeigt ActivityDetail als "Ø Watt (geschätzt)", die Analyse bewertet sie nicht als Leistung
- [x] Wochen-Navigation in WeeklyPlan.tsx per Kalender-Arithmetik (`addWeeks()`) statt `+7×86400000` ms — an Zeitumstellungs-Wochenenden landete "Montag + 168 h" auf Sonntag 23 Uhr derselben Woche, der Vorwärts-Pfeil blieb hängen (Herbst) bzw. sprang eine Woche zu weit zurück (Frühjahr). `weeksUntilEventFrom()` rundet aus demselben Grund erst auf ganze Tage
- [x] Fester Rad-Wochenaufbau (Regelliste L3 + F5), nur wenn das A-Ziel ein Radziel ist: `buildCyclingWeekStructureRules()` gibt Claude genau die Rad-Tage aus dem Profil vor (mehr Umfang nie über Zusatztage), genau eine lange Z2-Ausfahrt Sa/So, 1–2 harte Einheiten (bei 2 Radtagen genau 1), nie hart am Tag nach der langen Ausfahrt — und ein fest vorgerechnetes Minuten-Budget aus `SportConfig.hours_per_week` (lange Ausfahrt ~45 %, indoor max. 180 Min, Rest gleichmäßig; ohne festes Budget verteilte Claude die Stunden falsch oder hängte einen Radtag an). `checkCyclingWeekStructure()` prüft das hart (Stunden ±10 %, Stundenprüfung entfällt bei aktiver Erholungs-Einschränkung und im Taper)
- [x] Rad-Steigerungsgrenze: `rampedRideHours()` (`cyclingPower.ts`) deckelt das Minuten-Budget auf +10 % über der stärksten tatsächlich gefahrenen Woche der letzten 4 Wochen (ohne Fahrten: Einstieg 2 h), bis die Profil-Stunden erreicht sind — vorher galten sofort die vollen Profil-Stunden, unabhängig vom Trainingsstand (realer Fall: 2,7 h → 5,3 h von einer Woche zur nächsten). +10 % sind eine Faustregel, nicht belegt. Stärkste statt letzte Woche, damit Entlastungs-/Krankheitswochen nicht zurückwerfen; gezählt wird nur Gefahrenes, nicht Geplantes. `loadedWeeksFromRides()` misst weiter gegen die Profil-Stunden (Stufe/Entlastung erst ab ≥ 70 % davon). Zeitverteilung (`rideBudget()`): die harten Einheiten bekommen zuerst, was ihre Intervalle samt 15 Min Ein-/Ausfahren brauchen (`blockSessionNeeds()`, mind. den gleichmäßigen Anteil), die lockeren Fahrten teilen sich den Rest, nie unter 30 Min — vorher gleichmäßige Verteilung, wodurch bei 4 Radtagen und ~3,5 h die Intervalle grundlos gekürzt wurden (realer Fall: SS 2×15 → 2×10; im Aufbau wäre Schwelle 3×10 → 3×5 geworden). Erst wenn auch das nicht reicht, kürzt `fitBlockToBudget()` die Intervalle; `applyCyclingBlock()` hebt die Dauer einer harten Einheit zusätzlich auf mindestens deren Intervall-Bedarf an
- [x] Rad-Blockplan (Regelliste L1/L2/L4–L6, F2/F3), nur bei Radziel als A-Ziel ohne `season_phase_override`: `cyclingPhaseFor()` (`cyclingPower.ts`) teilt rückwärts vom Event — Taper 2 Wo. / Spezifisch 7 / Aufbau 10 / davor Grundlage (nominal 12); gezählt per `weeksUntilEventFrom()` ab dem Montag der Planwoche (Eventwoche = 0). `calculateSeasonPhase()` nutzt bei `sportType === 'Radfahren'` dieselben Grenzen (`PHASE_WEEK_BOUNDS_CYCLING`); alle Aufrufer (Coach-Prompt, Plan-Badge, GoalDetail, Profil, `generatePlan()`) holen die Wochenzahl über `weeksUntilEventForPhase()` (`coachContext.ts`) — bei Rad ab dem Montag der (angezeigten bzw. aktuellen) Woche wie der Blockplan, sonst gerundet ab jetzt. Vorher zählten Coach/Badge gerundet ab jetzt und nannten in der Übergangswoche Mo/Di noch "Grundlage", während der Plan schon "Aufbau" mit Schwelle/VO2max vorgab. Durchgehender 3:1-Rhythmus vor dem Taper (Entlastung −30 %, nur eine harte Einheit auf Stufe 0), Taper-Umfang 60 % / 45 %. Feste Intervalle pro Block + Stufe (`BLOCK_SESSIONS`: Grundlage Sweet Spot; Aufbau Schwelle + VO2max; Spezifisch Kletterintervalle + VO2max-Erhalt; Taper kurze VO2max-Reize) — `applyCyclingBlock()` setzt sie nach der Generierung der Reihe nach in die harten Rad-Tage ein (Claude wählt nur die Tage). Datengetrieben über `loadedWeeksFromRides()` (Radwochen ≥ 70 % der Profil-Stunden, letzte 12 Wochen): die Stufe steigt nur mit absolvierten Belastungswochen, Entlastung nur nach 3 absolvierten Wochen. `fitBlockToRideDays()` lässt immer einen Radtag für die lange Ausfahrt frei; der Prompt benennt die Rollen aller Radtage explizit (sonst hängte Claude einen Zusatztag an)
- [x] FTP-Test im Rad-Blockplan (Regelliste L8): in den Entlastungswochen 29/21/13/9/5 Wochen vor dem Event (`FTP_TEST_WEEKS`, `cyclingPower.ts` — alle 8 Wochen plus Ende Aufbau vor der spezifischen Phase, ab 4 Wochen vor dem Rennen keiner mehr; persönliche Festlegung) ersetzt ein Rampentest die harten Einheiten der Woche — kalendarisch, auch wenn die Entlastung mangels absolvierter Wochen ausfällt. Nur mit Wattmessung (`cyclingBlockWeek(..., withFtpTest)`). `applyCyclingBlock()` setzt am ersten harten Radtag `intensity "Z5 FTP-Test"`, feste 40 Min, Beschreibung Rampentest und `ftp_test: true`; `applyCyclingPower()` gibt dem Tag keine Watt (die alte FTP wäre die falsche Basis). DayCard-Hinweis "Danach neue FTP im Profil eintragen — gilt ab dem nächsten erzeugten Plan". Analyse (`analyzeActivity()`, über `getPlannedDay()`): bewertet als Leistungstest, keine Intervall-Segmentierung, rechnet die FTP nicht selbst aus, erinnert ans Eintragen. Erholungs-Hinweis "Leichtere Version" am Testtag = Test verschoben, locker und kürzer; "Tauschen" verschiebt den Test; Krankheit/Empfehlung übernehmen entfernen `ftp_test`
- [x] DayCard: Kraft zeigt violettes Badge "Workout I/II/III" (kein Freitext), Laufen zeigt nie distance_km
- [x] Frontend-Constraint-Validierung + Violation-Banner
- [x] INSERT-only mit version++
- [x] Wochen-Navigation (±1 Woche), Wochenreview mit eigener Versionierung der bewerteten Woche (`review_notes`/`review_user_input`); gewählte Woche (`monday`) wird in `sessionStorage` (`weeklyplan_monday`) gespiegelt — überlebt damit Unmount/Remount beim Navigieren zu `/activity/:id` und zurück (sonst würde der "Zurück"-Sprung aus einer Aktivität immer in der aktuellen statt der zuvor betrachteten Woche landen), analog zum `dashboard_filter`-Pattern
- [x] Wochenreview mit fester Soll/Ist-Gegenüberstellung (`buildWeekReviewComparison()`, `src/lib/weekReview.ts`): die App ordnet jedem Plantag die absolvierte Aktivität zu (gleiche Sportart am selben Tag bzw. `_fulfilledBy`), markiert ungeplante Zusatzeinheiten und ausgelassene Tage und gibt feste Kennzahlen vor; bei Rad-Intervallen die Strava-Runden passend zur Intervalllänge (±20 %) mit Watt/Puls; Indoor-Distanz wird nicht mitgeschickt. Prompt-Regeln: Zahlen nur aus den Kennzahlen, Intervall-Ziel nie gegen NP der Gesamtfahrt, Indoor-Distanz/-Tempo nie bewerten, Vergleiche mit früheren Wochen nur mit konkreter Aktivität aus dem Kontext. Vorher bekam Claude nur die Plan-Zusammenfassung + Aktivitätenliste (realer Fall: "alle 6 geplanten Einheiten" bei 7 absolvierten, Vergleich mit einer ausgefallenen Vorwochen-Einheit, Indoor-Distanz als Kadenz-Indiz)
- [x] Manuelles Verschieben von Trainingstagen: Drag & Drop (`swapDays()`, @dnd-kit) zum Tauschen zweier Tage + Long-Press-Kontextmenü (500ms, 8px Toleranz — "Als Ruhetag markieren"/"Verschieben nach..."/"Details anzeigen") als Fallback; Client-seitige Konflikt-Prüfung `checkPlanConflicts()` (kein Claude-Call); iOS-natives Textauswahl-Menü bei Long-Press unterdrückt via `select-none` + `WebkitTouchCallout: 'none'` auf der DayCard
- [x] Vorgezogene Einheit erkennen (`pickupSuggestion`, WeeklyPlan.tsx): liegt an einem Tag eine Zusatz-Aktivität, deren Sportart zu einem noch offenen Plantag passt, fragt ein Blau-Banner "Du hast dein … für … bereits am … gemacht — als erfüllt markieren?". "Verknüpfen" setzt `_fulfilledBy: {date, stravaId}` am Zieltag (INSERT-only via `applyManualEdit()`, Tag gilt danach als completed; "Verknüpfung aufheben" im Long-Press-Menü entfernt es wieder). Jede Aktivität wird nur einmal vorgeschlagen: bereits per `_fulfilledBy` verknüpfte Aktivitäten werden übersprungen (sonst wurde sie nach dem Verknüpfen dem nächsten offenen Tag gleicher Sportart erneut angeboten), und beantwortete Vorschläge ("Verknüpfen" ODER "Nein danke") landen als Strava-ID in `localStorage` (`pf_pickup_handled`, max. 200 Einträge) — vorher nur im React-State, der Hinweis erschien bei jedem Öffnen wieder. Nach Logout/iOS-Neuinstallation kann ein abgelehnter Vorschlag einmal erneut erscheinen (bewusst akzeptiert)
- [x] ISO 8601 Wochengrenzen: getISOMonday/getISOSunday in dateUtils.ts; Lokalzeit statt UTC für week_start
- [x] Activity-Query mit vollen ISO-Timestamps (gte/lte) statt Datums-Strings — Sonntage korrekt der Vorwoche zugeordnet
- [x] Trainingsphase-Badge über der Plan-Zusammenfassung: live via `calculateSeasonPhase()` (dasselbe A-Ziel-Query wie `GoalDetail.tsx`/`coachPrompt.ts`) statt aus Claudes `plan_json.summary` — der Summary-Text wurde vorher von Claude frei formuliert (inkl. einer erfundenen "Phase X Woche Y"-Aussage ohne echten Wochenzähler dahinter) und beim Generieren in der DB eingefroren, lief also auseinander mit der live berechneten Phase auf der Ziel-Detailseite. Summary-Prompt (hier UND in Dashboard.tsx's Echtzeit-Konflikt-Anpassung) verbietet Claude seitdem explizit, Phase/Wochenzahl zu nennen — `calculateSeasonPhase()` bleibt die einzige Quelle der Wahrheit für die Phase, Claude bekommt sie nur als Kontext-Info, nie zur eigenen Ausgabe. Vor diesem Fix generierte Pläne behalten ihren alten Summary-Text bis zur nächsten Neugenerierung (INSERT-only, kein rückwirkendes Update)
- [x] Krankheit melden (`src/lib/illness.ts`, Tabelle `illness_periods`), bewusst nur über das Lange-Drücken-Menü der DayCard (kein eigener Button, keine Emojis — Wunsch des Nutzers): "Krank melden" ab dem gewählten Tag macht alle Trainingstage der angezeigten Woche ab diesem Tag zu Ruhetagen mit description "Krank" (`_restoreFrom` wie bei markAsRestDay); bei aktiver Krankheit Amber-Banner "Krank gemeldet seit …" mit Button "Wieder gesund" (ab heute), im Menü stattdessen "Wieder gesund ab hier". Gesundmeldung (deterministisch, kein Claude-Call): Wiedereinstieg = so viele Tage wie Krankheitstage (min 2, max 7 — Faustregel, keine Studie); in dem Zeitraum werden Lauf/Rad-Tage Z2, 60 % Dauer, ohne main_set, Kraft-Tage Ruhetage; danach Original-Taginhalt — angewendet auf alle (max. 2) Wochen mit vorhandenem Plan, die der Zeitraum berührt; Blau-Banner bis Ende des Wiedereinstiegs. "Krank melden" bleibt während des Wiedereinstiegs verfügbar (Rückfall). Während aktiver Krankheit verweigert `generatePlan()` die Neugenerierung; im Wiedereinstieg landet `illnessPromptLine()` in der Höchste-Priorität-Regel und der Rad-Blockplan setzt keine harten Einheiten. `buildCoachContext()` bekommt einen `[GESUNDHEIT — HÖCHSTE PRIORITÄT]`-Abschnitt (Chat/Analyse wissen Bescheid). Audit: `coach_decisions` `illness_reported`/`illness_ended`
- [x] Fester Ruhetag (`athletes.fixed_rest_day`, `weeklyPlan.ts`): gilt für jede Woche, in der der Wochentag spätestens am Enddatum liegt. Harte Regel in `generatePlan()` samt Prüfung `checkFixedRestDay()` (Violation-Banner), description wird auf das Label gesetzt; auch in der Dashboard-Echtzeit-Anpassung (dort nur Prompt-Regel) und im Coach-Kontext. Manuelles Verschieben auf den Tag bleibt möglich. Die Zahl der Trainingstage im Profil zählt weiter — der feste Ruhetag ist einer der `7 - training_days_per_week` Ruhetage
- [x] Saisonziel-Woche hart abgesichert: `checkGoalPlacement(planJson, monday, goals)` (`WeeklyPlan.tsx`) prüft nach der Generierung, rein anhand von `event_date` (nicht Claudes eigener Datumsangabe im Fließtext), ob ein im Plan erwähntes Saisonziel am richtigen Wochentag steht — läuft zusätzlich zu `validateConstraints()`, vor dem Speichern (realer Vorfall: ein Wettkampf wurde trotz korrekt genanntem Datum eine Woche zu früh eingetragen, weil Claude Wochentag↔Datum selbst falsch verrechnet hatte). Ergänzend berechnet ein neuer Prompt-Abschnitt `goalWeekSection` fest (nicht von Claude), ob/an welchem Wochentag ein aktives Saisonziel in die aktuelle Planwoche fällt ("WETTKAMPF IN DIESER WOCHE" bzw. explizit "KEIN Wettkampf in dieser Woche — plane KEINE Renn-/Wettkampfeinheit"). Im Wochenreview liefert Claude zusätzlich ein `constraint`-Feld (aktives körperliches Problem oder `null`); ist es gesetzt, landet es als `coach_decisions`-Eintrag (`decision_type: 'review_constraint'`) in derselben Höchste-Priorität-Regel wie automatisch erkannte `recovery_required`-Signale — ein im Review genanntes Problem (z.B. Schmerzen) kann dadurch bei der nächsten Plan-Generierung nicht mehr untergehen
- [x] Sportspezifische Periodisierung (Rad/Lauf) nach Trainingsphilosophie: greift in `generatePlan()` (`WeeklyPlan.tsx`) NUR, wenn das primäre A-Ziel (höchste Priorität, frühestes Datum) `sport_type` "Radfahren" oder "Laufen" ist — bei einem Kraft-Ziel, einer anderen Sportart oder ohne A-Ziel bleibt es beim generischen Regelwerk (z.B. keine Rad-spezifische Erzwingung, wenn Rad nur unterstützende Nebensportart zu einem Laufziel ist). Neue harte Regel "SPORTSPEZIFISCHE PERIODISIERUNG" gibt phasenabhängig vor, welcher Intervalltyp diese Woche angemessen ist — an etablierten Periodisierungsprinzipien orientiert (Coggan/Allen-Leistungszonen fürs Rad, Daniels/Pfitzinger-Tempoarbeit fürs Laufen, Seiler-Polarisierungsforschung für den 80/20-Zweig), aber bewusst ohne harte Prozent-Zonen-Vorgabe pro Woche (z.B. "70% Z2") — das wäre ohne Streckenprofil/Wattmessung pro Einheit zu starr, stattdessen strukturelle Vorgabe analog zum bestehenden Detailgrad der anderen harten Plan-Regeln. Beispiel Rad: Grundlage "überwiegend Z2, keine VO2max/anaerobe Intervalle", Aufbau "1-2× Schwellen-/VO2max-Intervalltraining pro Woche", Wettkampfvorbereitung "renn-spezifische Intervalle, z.B. Kletterintervalle bei Höhenmeter-Zielen". Zusätzlich `determineTrainingPhilosophy(sportType, hoursPerWeek)` (`coachContext.ts`): wählt aus dem optionalen `SportConfig.hours_per_week` (Profil-Sektion) zwischen "Polarisiert (80/20)" und einem effizienzfokussierten Ansatz ("Sweet-Spot-Base" beim Rad, "Schwellen-fokussiert" beim Laufen) — Schwellenwert Rad 8h/Woche, Laufen 5h/Woche (niedriger angesetzt wegen höherer Gelenk-/Sehnenbelastung pro Stunde ohne den Impact-Vorteil des Rads). Ohne hinterlegte Stundenzahl: keine Philosophie-Vorgabe (kein Raten). Landet auch als eigener Punkt im Self-Check vor der JSON-Ausgabe. `calculateSeasonPhase()` bekommt dafür einen dritten, optionalen Parameter `sportType` (`season_goals.sport_type`) — bei `"Radfahren"` liefert eine neue `PHASE_LABELS_CYCLING`-Map die Phasentexte (Phase 1 "Grundlage" statt "Readaptation/Sehnen-Laufmuskulatur", Phase 2 "Aufbau" statt "Grundlagenaufbau/Kilometerzahl") statt der ursprünglich rein für Laufen geschriebenen Formulierungen — alle 6 Aufrufstellen (`coachPrompt.ts`, `WeeklyPlan.tsx`, `GoalDetail.tsx`, `Profile.tsx`) geben jetzt den Sporttyp des jeweiligen A-Ziels mit. Im selben Zug Taper-Regel in den `COACHING-PRINZIPIEN` (`coachPrompt.ts`, Punkt 8) korrigiert: vorher fix "-30% Volumen Woche 13, -50% Woche 14" (unpassend für alles außer ~14-Wochen-Blöcke, z.B. einen 24-26-wöchigen Rad-Vorbereitungsblock) — jetzt relativ zum echten A-Event-Datum formuliert (letzte 2 Wochen vor dem Event, vorletzte ca. -30%, letzte ca. -50%), gilt sportartübergreifend

### Chat
- [x] Supabase-persistente Messages, Supabase-first Flow
- [x] Thread-ID = `athlete.id` (nicht localStorage) — ein einziger persistenter `chat_type='global'`-Thread pro Athlet, überlebt PWA-Reinstalls (iOS "Icon entfernen + neu hinzufügen" leert `localStorage`, was vorher zu einer neuen Zufalls-Thread-ID und "verlorenem" Chat-Verlauf führte); "Neu"-Button in Chat.tsx leert nur die lokale Ansicht (kein neuer Thread), Verlauf bleibt in Supabase und erscheint nach Reload wieder
- [x] Message-Anzeige: lädt die neuesten 50 Nachrichten je Thread (`order('created_at', {ascending: false}).limit(50)`, danach für die chronologische Anzeige `.reverse()`) — vorher `ascending: true` + `limit(50)`, was bei >50 Nachrichten dauerhaft die **ältesten** 50 zeigte statt der neuesten (Bug: neue Nachrichten schienen nach dem Senden nicht anzukommen)
- [x] Typing-Indicator, Auto-resize Textarea
- [x] "In Plan übernehmen"-Button unter der letzten Coach-Nachricht — siehe Coach-System-Sektion oben

### Push Notifications
- [x] Zwei Vercel-Cron-Slots an die geplante Einheit des Tages, keine automatische DST-Anpassung: `?slot=morning` (`0 5 * * *` = 07:00 CEST, sendet immer bei Nicht-Ruhetag) und `?slot=evening` (`0 15 * * *` = 17:00 CEST, sendet nur wenn für den Athleten noch keine Strava-Aktivität "heute" erfasst wurde — geprüft über explizite Europe/Vienna-Tagesgrenzen via `Intl` `longOffset`, DST-sicher statt hartcodiertem Offset)
- [x] `push_subscriptions` braucht wie alle anderen Tabellen eine `"... : open for now"`-RLS-Policy (`USING (true) WITH CHECK (true)`) — RLS aktivieren allein reicht nicht, ohne Policy blockiert Postgres den Anon-Key-Insert lautlos (kein Fehler von `supabase-js`); `saveSubscription()` prüft seitdem zusätzlich den `error`-Rückgabewert des Upserts statt ihn zu ignorieren
- [x] `vite-plugin-pwa` von `generateSW` auf `injectManifest` umgestellt (Voraussetzung für eigenen `push`-Handler in `src/sw.ts`); Precaching/skipWaiting/clientsClaim/cleanupOutdatedCaches manuell in `sw.ts` statt automatisch generiert
- [x] iOS-Feature-Detection in `src/lib/push.ts` (`getPushSupport()`): Web Push funktioniert auf iOS ausschließlich für zum Home-Bildschirm hinzugefügte PWAs (`display-mode: standalone`), nie im Safari-Tab, erst ab iOS 16.4 — Profile.tsx zeigt bei fehlendem Standalone-Modus eine Anleitung statt eines wirkungslosen Buttons
- [x] Bekanntes iOS-Verhalten (Push-Subscriptions verfallen serverseitig nach Inaktivität, ohne dass Permission-State das anzeigt) abgefangen durch `syncPushSubscription()`: stiller Re-Subscribe-Check bei jedem App-Start (App.tsx Layout), sobald Permission bereits erteilt ist UND `athletes.push_opted_out = false` ist. Das Opt-out-Flag lebt bewusst serverseitig statt (nur) in `localStorage` — `Notification.permission` bleibt nach dem Abmelden `'granted'` (kann JS nicht zurücksetzen), und `localStorage.clear()` läuft sowohl beim Logout als auch beim iOS-Trick "Icon entfernen + neu hinzufügen"; ein rein lokales Flag hätte einen bewussten Abmelde-Klick in beiden Fällen wieder rückgängig gemacht (genau dieser Bug trat live auf: `disablePushNotifications()` löschte die Subscription, doch `syncPushSubscription()` legte sie beim nächsten Start klaglos neu an)
- [x] `push_subscriptions` (Supabase): ein Athlet kann mehrere Geräte/Endpoints haben; `api/send-daily-reminder.ts` löscht Einträge automatisch bei HTTP 404/410 (abgelaufene Subscription)
- [x] `api/send-daily-reminder.ts` berechnet "heute"/Wochenstart explizit über `Intl.DateTimeFormat(..., { timeZone: 'Europe/Vienna' })` statt `new Date().getDay()` — die Vercel-Cron-Runtime läuft in UTC, ein naiver Ansatz hätte denselben UTC-Slice-Bug-Typ reproduziert, der in diesem Projekt bereits mehrfach aufgetreten ist (siehe PEAKFORM_ROADMAP.md)
- [ ] Sync-Bestätigungs-Push (wenn neue Aktivität von Strava importiert wurde) — bewusst nicht in dieser ersten Runde, siehe Roadmap

### Oura-Ring
- [x] Verbindung per OAuth im Profil (Sektion "Oura-Ring", nur sichtbar wenn `VITE_OURA_CLIENT_ID` gesetzt), Redirect `<origin>/oura/callback` (`OuraCallback.tsx`, State-Check wie bei Strava); alle Oura-Aufrufe über `/api/oura`. Scope nur `daily`; Datenschutz-/Nutzungsbedingungen-Seiten für die Oura-App-Registrierung als statische `public/datenschutz.html` + `public/nutzungsbedingungen.html`
- [x] `syncOuraData()` fire-and-forget beim App-Start (App.tsx Layout): Readiness + Temperatur-Abweichung (`daily_readiness`), Schlaf-Score (`daily_sleep`), Schlafdauer/HRV/niedrigster Puls der Hauptschlafphase (`sleep`, längste `long_sleep` je Tag) → `oura_daily`-Upsert. Refresh geteilt über In-flight-Promise (Einmal-Refresh-Tokens + StrictMode-Doppel-Mount)
- [x] Ruhepuls automatisch (Nutzerentscheidung statt Vorschlag): Ø `lowest_heart_rate` der letzten 14 Nächte → `athletes.resting_hr`, `resting_hr_source = 'oura'`. Liegt meist 1–3 bpm unter dem klassischen Morgen-Ruhepuls — HF-Zonen fallen dadurch minimal niedriger aus (bewusst akzeptiert). "Trennen" setzt die Quelle zurück, Wert bleibt und ist wieder editierbar
- [x] Coach: `buildCoachContext()` bekommt `[ERHOLUNG (OURA-RING)]` (letzte 7 Nächte + 28-Tage-Normalwert, Hinweis: einzelne Nächte nicht überbewerten, keine Diagnosen) — wirkt in Chat, Analyse, Wochenplan und Review; die Einzelanalyse (`analyzeActivity()`) zeigt zusätzlich die Nacht vor der Aktivität
- [x] Morgen-Hinweise (`src/components/RecoveryHints.tsx`, Logik in `src/lib/recovery.ts`, oben in Dashboard UND WeeklyPlan; wartet bei Oura-Verbindung auf den laufenden `syncOuraData()` und liest dann die Oura-Zeile von heute + 28-Tage-Schnitt). **Erholung vs. harte Einheit** (heute `isIntensiveEndurance()`: Z3–Z6/SS, kein Kraft): `recoverySignals()` meldet Readiness < 60, Schlaf-Score < 60, Schlaf < 6 h oder HRV < 75 % des eigenen 28-Tage-Schnitts (ab 14 Nächten) — Schwellen bewusst zurückhaltend, keine Studie. Ohne auffällige Werte (auch ganz ohne Oura) fragt die App "Wie fühlst du dich?" mit drei Smiley-Kacheln Fit/Okay/Müde (`IconFeelFit/Okay/Tired`, react-icons, keine Emojis) und zeigt darüber — falls vorhanden — die Oura-Werte der Nacht mit 4-Wochen-Schnitt; Antwort in `localStorage` (`pf_feeling_<YYYY-MM-DD>`), "Fit" unterdrückt auch Oura-Signale. Bei Signalen oder "Müde" Amber-Banner mit Gründen und drei Varianten: **Leichtere Version** (`makeDayLighter()`: Wiederholungen ×2/3 bzw. Dauer ×0,7, gleiche Intensität), **Tauschen** (`findSwapDay()`: späterer lockerer Ausdauertag, bevorzugt ab übermorgen, nie die lange Einheit ≥ 2 h oder der Tag danach, keine neuen `checkPlanConflicts()`-Konflikte), **Ganz locker** (Z2, gleiche Dauer) — alle INSERT-only via `insertPlanVersion()`, `decision_type: 'recovery_low_adjusted'`, Watt/Puls via `applyCyclingPower()` neu; angepasster Tag trägt `_recoveryAdjusted` (Datum), damit der Hinweis nicht erneut erscheint. **Temperatur-Abweichung ≥ +0,7 °C** und keine aktive Krankheit → "Fühlst du dich krank?" mit "Krank melden" (`startIllness()` + `markSickDays()` ab heute) / "Nein, alles gut"; hat Vorrang. "Trotzdem wie geplant"/"Nein" pro Tag in `localStorage` (`pf_hint_<kind>_<YYYY-MM-DD>`). Nie stille Plan-Änderung. Ouras Symptom-Radar ist über die offizielle API nicht verfügbar
- [ ] Oura-Sync per Morgen-Cron (07:00) — bewusst nicht gebaut: lohnt nur zusammen mit einem Morgen-Push, Push ist beim Nutzer aktuell deaktiviert

### Sicherheit
- [x] STRAVA_CLIENT_SECRET und ANTHROPIC_API_KEY nie im Browser-Bundle
- [x] `/api/analyse`: Prompt-Size-Limit (80k), max_tokens Cap (4096), generische Fehler
- [x] Null-Guards für fehlende Athlete/Activity-Daten

### Deployment
- [x] Git-Repo: `abartmarkus-pixel/peakform` (privat), Branch `main`
- [x] Vercel: `peakform-wheat.vercel.app`, Auto-Deploy bei Push auf main
- [x] Git-Author-Email: `abart.markus@gmail.com` (global konfiguriert)

## Was fehlt noch (optional)
- Radtraining-Regelwerk: großteils umgesetzt (Watt/Puls, Indoor/Outdoor, Wochenaufbau, Blockplan); offen: 8-h/Woche-Grenze in `determineTrainingPhilosophy()` ist nicht belegt — siehe `docs/regelliste_rad_v1.md` und PEAKFORM_ROADMAP.md
- Oura: Morgen-Push mit Erholungs-Hinweis + Sync per Cron (zurückgestellt, Push beim Nutzer deaktiviert)
- CTL / ATL / TSB Fitness-Kurve
- Push nach neuem Strava-Import
- Ideen: Wetter in der Analyse, Strava-Segmente, Ernährungsempfehlungen (siehe PEAKFORM_ROADMAP.md)
- P3/P4 Code-Qualität: `select('*')` einschränken

## Wichtige Implementierungsdetails
- Auth-State: `athlete_strava_id` in `localStorage` + `sessionStorage` (kein Supabase Auth)
- Session-Wiederherstellung: App.tsx prüft beim Start localStorage → sessionStorage → `restoreSessionFromSupabase()` (Supabase-Fallback: identifiziert den Athleten über das persistente `pf_athlete_id`-Cookie via `.eq('strava_athlete_id', …)`, kein `LIMIT 1` — jedes Gerät/Browser stellt so nur seinen eigenen Account wieder her, auch bei mehreren Athleten); Loading-Splash während Supabase-Check
- Logout: `localStorage.clear()` + `sessionStorage.clear()` → Redirect zu `/`
- Streams-Cache: `streams_json` in Supabase — wird beim ersten Aufruf gecacht
- Claude API wird **nie** direkt vom Browser aufgerufen — immer über `/api/analyse`
- Strava Token-Exchange/-Refresh: **nie** direkt vom Browser — immer über `/api/strava-token`
- `buildCoachSystemPrompt(athleteId)`: async, lädt bei jedem Call Athleten+A-Event aus DB; bei JEDEM fetch zu `/api/analyse` als `system` mitgeschickt
- `buildCoachContext()`: alle Queries parallel, niemals raw streams_json
- `weekly_plans`: INSERT-only Pattern (version++), niemals UPDATE
- `weekly_plans.week_start`: YYYY-MM-DD in Lokalzeit — NIEMALS `toISOString().slice(0,10)` verwenden (gibt UTC zurück, -1 Tag in CET/CEST). Stattdessen `getFullYear()/getMonth()/getDate()` nutzen (siehe `toDateStr` in WeeklyPlan.tsx und `mondayOf` in coachContext.ts)
- `weekly_plans` Activity-Query: `gte('date', monday.toISOString())` + `lte('date', getISOSunday(monday).toISOString())` — volle ISO-Timestamps, keine Datums-Strings
- `sport_types`: JSONB `[{type, days}]`; Invariante `Σdays ≤ training_days_per_week` technisch erzwungen
- `parseReviewJson()` und `parsePlanJson()`: beide mit Markdown-Code-Block-Fallback
- Postgres ENUM `goal_priority`: DO-Block-Pattern für idempotente Erstellung
- `activities.description`: Cache-first — bei WeightTraining erst Supabase prüfen, nur bei null von Strava holen
- WeeklyPlan Kraft-Einheiten: `description` = "Workout I/II/III" (nie Freitext); Laufen: `distance_km` immer null
- `coach_decisions.related_activity_id`: FK→activities, gesetzt bei `decision_type = 'recovery_required'` und `'stimulus_insufficient'`
- Strava-IDs (`activities.strava_id`, `athletes.strava_athlete_id`, `_fulfilledBy.stravaId` in `plan_json`) sind überall **Strings**, nie `number`: Strava vergibt ab 1.6.2027 64-Bit-IDs, die JavaScript ab 2^53 falsch rundet (z.B. 9007199254740993 → …992). Beim Abruf von Strava übernimmt `normalizeStravaId()` (`strava.ts`) das Feld `id_str` (Fallback `String(id)`); die DB-Spalten sind `text`, damit auch Supabase die IDs als String zurückliefert (bigint käme als JSON-Zahl an und würde gerundet). Nie `Number(...)` auf eine Strava-ID anwenden, Vergleiche mit Altdaten (Zahlen in älterem `plan_json`) über `String(a) === String(b)`. Test-Aktivität mit 64-Bit-ID: "TEST 64-Bit-ID" (`strava_id 9007199254740993`) im Test-Konto
- `activities.avg_watts`/`elevation_m`/`np_watts`: alle drei kommen aus Stravas Summary-Response (`syncActivitiesToSupabase()`), niemals lokal aus `streams_json` neu berechnet — lokale Mittelwertbildung über den rohen watts/altitude-Stream war die Ursache für einen Ø-Watt/Höhenmeter-Bug (Nullen im watts-Stream beim Mitteln ausgeklammert → zu hoher Ø-Watt; unsmoothe Barometer-Rohdaten → zu hohe Höhenmeter)
