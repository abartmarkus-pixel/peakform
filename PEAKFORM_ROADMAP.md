# PeakForm — Feature Roadmap

> Ideen und geplante Weiterentwicklungen.
> Erstellt: 30. Juni 2026
> Status: lebendiges Dokument — wird laufend ergänzt

---

## Legende

🔴 Kritisch / Sicherheit
🟡 Wichtig / bald umsetzen
🟢 Nice-to-have / später
💡 Idee / noch nicht entschieden

---

## 1. Offene Punkte aus der Entwicklung

### ✅ OAuth CSRF-Schutz (behoben 1.7.2026)
generateOAuthState() erzeugt UUID beim Login, AuthCallback.tsx verifiziert vor Token-Exchange. Bei Mismatch: Abbruch mit Fehlermeldung.

### ✅ Multi-User Session-Restore Fix (behoben 1.7.2026)
restoreSessionFromSupabase() nutzte LIMIT 1 (zufälliger Athlet). Jetzt: pf_athlete_id Cookie identifiziert den korrekten Athleten. Logout löscht Cookie zusätzlich.

### ✅ athlete_id-Filter bei activities-Updates in analyzeActivity() ergänzt (behoben 21.7.2026)
Anlass: zweiter echter Athlet (eigenes Android-Gerät, eigener Strava-Account) nutzt die App seitdem live. Multi-User-Isolation daraufhin geprüft (App-Level-Filter, Session-Restore, OAuth-Zuordnung, Chat) — bis auf einen Fund unauffällig: Die drei `UPDATE activities`-Aufrufe in `src/lib/activityAnalysis.ts` (streams_json/laps_json/description-Cache) filterten nur über `strava_id` (global UNIQUE, daher bisher kein echtes Datenleck), nicht zusätzlich über `athlete_id` wie die übrigen Updates in `ActivityDetail.tsx`. Jetzt konsistent mit `.eq('athlete_id', athleteId)` ergänzt. Erinnerung: RLS ist laut Kapitel 18 (SPEC.md) nicht wirksam durchgesetzt (pgBouncer Transaction-Mode) — Isolation zwischen Athleten hängt vollständig von diszipliniertem `.eq('athlete_id', ...)` in jeder Query ab, kein DB-seitiges Sicherheitsnetz.

### ✅ Kilometer-Splits im Claude-Analyse-Prompt nutzten elapsed_time statt moving_time (behoben 26.7.2026)
Anlass: Nutzer bemerkte, dass der Analysetext für km 1 eines Laufs „7:48" nannte, während die Kilometer-Splits-Tabelle für denselben Kilometer „7:24" zeigte — beide Werte stammen aus demselben `splits_metric_json`. Ursache: Der Kilometer-Splits-Abschnitt des Prompts in `analyzeActivity()` (`src/lib/activityAnalysis.ts`) las `elapsed_time` (inkl. Pausen, z. B. GPS-Lock am Start) statt `moving_time`, das die UI-Tabelle in `ActivityDetail.tsx` bereits seit einem früheren Fix verwendet. Behoben durch Angleichung an `moving_time`.

### ✅ Aktivitätsdauer ab 60 Minuten in Std+Min statt roher Minutenzahl (behoben 26.7.2026)
Anlass: Wochenreview nannte eine über 6 Stunden lange Aktivität als „386 Minuten" statt verständlicher „6 Std 26 Min". Betraf neben dem Wochenreview-Prompt (`WeeklyPlan.tsx`) auch den Aktivitäts-Analyse-Prompt (`activityAnalysis.ts`), den Echtzeit-Alert-Konfliktcheck-Prompt (`Dashboard.tsx`) sowie zwei UI-Textstellen in `WeeklyPlan.tsx` — alle nutzten dieselbe rohe `Math.round(duration_s / 60)`-Berechnung. Neuer gemeinsamer Helper `formatDurationHuman(seconds)` (`src/lib/dateUtils.ts`) an allen Stellen eingesetzt.

### ✅ ICS-Kalender-Feed für Wochenplan — Apple Kalender abonnierbar (implementiert 27.7.2026, **entfernt 1.11.2026**: wurde nicht genutzt)
Wunsch: geplante Einheiten automatisch im Apple Kalender sehen, Kraft-Einheiten mit 💪🍑-Präfix, Laufen mit 🏃, Radfahren mit 🚴. Da PeakForm eine PWA ohne native App ist, keine direkte EventKit-Anbindung möglich — stattdessen neuer öffentlicher ICS-Feed `api/calendar/[athleteId].ts` (GET, kein Session-Auth; `athleteId`-UUID in der URL dient als Capability-Token, analog zur bereits offenen RLS-Policy). Reine Generierungslogik in `api/_lib/ics.ts` (`buildIcsFeed`), von der Vercel-Function UND einer neuen lokalen Dev-Middleware (`vite.config.ts`) genutzt — dedupliziert `weekly_plans` auf die neueste `version` je `week_start`, lässt Ruhetage aus, stabile UID pro Tag (kein Duplikat bei wiederholtem Abo-Polling). Titel-Schema: Kraft-`description` ist immer kurz ("Workout I/II/III") und wandert direkt in den Titel; Lauf/Rad-`description` ist dagegen freier Coaching-Fließtext — der bleibt im `SUMMARY` unlesbar lang, deshalb kurzer Titel (`🏃 Laufen · 35 Min`) + Volltext in `DESCRIPTION`. Abo-Link-Button neu in `Profile.tsx` zwischen Krafttraining-Sektion und Konto löschen.

Nach echtem Live-Test auf dem iPhone (28.7.2026) drei Nachbesserungen:
- **Routing-Bug (kein Feed erreichbar):** der SPA-Catch-all-Rewrite in `vercel.json` (`"/(.*)" -> /index.html`) fing jeden `/api/calendar/*`-Request ab, bevor er die Funktion erreichte — bestätigt über Vercel Runtime-Logs (0 Invocations für die Route, während `/api/analyse`/`/api/strava-token` normal liefen). Fix: Rewrite schließt `/api/` per Negative-Lookahead aus.
- **Funktion crashte danach mit `ERR_MODULE_NOT_FOUND`:** Vercels Node-Runtime führt kompilierte API-Funktionen als natives ESM aus, das anders als `tsc` mit `moduleResolution: bundler` keine Extension-Auflösung macht — der Import `../_lib/ics` (ohne `.js`) schlug zur Laufzeit fehl, obwohl `tsc` lokal fehlerfrei durchlief. Fix: `.js`-Extension im Import ergänzt.
- **All-Day-Events + `webcal://` verhinderten sinnvolle Nutzung in iCloud-Kalender:** Termine liefen jetzt zwar durch, aber ganztägig statt zur geplanten Zeit, und der `webcal://`-Link wurde von iOS' manuellem „Kalenderabo hinzufügen"-Dialog beim Einfügen zu `http://` umgewandelt (Vercel redirected http→https, was die Verifizierung zusätzlich erschwerte). Fix: Events starten jetzt einheitlich um 18:30 Uhr Europe/Vienna (DST-sicher über dieselbe Intl-longOffset-Technik wie in `api/send-daily-reminder.ts`) für die im Plan hinterlegte `duration_min` (Default 60 Min), inkl. `CATEGORIES:Sport` pro VEVENT für Apple Kalenders Tag-Farbzuordnung; Abo-Link-Button kopiert jetzt `https://` statt `webcal://`.
- **Feed zeigte auch alle Vergangenheits-Wochen (behoben 27.7.2026):** `buildIcsFeed()` gab bisher jede `weekly_plans`-Woche aus, egal wie lange sie zurücklag. Fix: neue Hilfsfunktion `currentWeekStartVienna()` (Montag der laufenden Woche in Europe/Vienna, analog `viennaTodayInfo()` in `api/send-daily-reminder.ts`) filtert Wochen vor der aktuellen Woche vor dem Event-Aufbau heraus — der Feed enthält jetzt nur noch die laufende und zukünftige Wochen.

### ✅ Onboarding-Flow (behoben/implementiert 1.7.2026)
Verpflichtender 6-Schritte-Wizard (Onboarding.tsx): Name → Sportarten+Trainingstage → Erstes Saisonziel → Leistungsdaten (optional) → Coach-Stil → Zusammenfassung. Läuft einmalig nach erstem Strava-Login, kein Skip möglich. Bestandsuser (Markus) per Migration auf onboarding_completed=true gesetzt, damit sie nicht erneut durch den Wizard müssen.

### ✅ Mid-Week Check-in (implementiert 2.7.2026)
Feedback-Button an completed DayCards im Wochenplan (Modal, Freitext). Speicherung als coach_decisions (decision_type='midweek_feedback'), UPDATE statt Duplikat bei erneutem Feedback zur selben Aktivität. Kein zusätzlicher Claude-Call — landet automatisch im bestehenden [COACH-ENTSCHEIDUNGEN]-Kontext.

### ✅ Farbige HF- und Watt-Zonen in den Aktivitäts-Diagrammen (implementiert 19.11.2026)
Wunsch: auf einen Blick sehen, in welcher Zone eine Einheit lief. HF-Diagramm aller Sportarten zeigt Z1–Z5 als farbige Bänder, Rad-Watt-Diagramm (indoor + outdoor) Z1–Z6 aus der FTP. Grenzen kommen aus denselben Funktionen wie Plan/Coach und werden bei jedem Öffnen aus dem aktuellen Profil berechnet. Details: SPEC.md Kapitel 9 „ActivityDetail.tsx".

### ✅ Strava 64-Bit-IDs (umgesetzt 18.11.2026, Strava-Frist 1.6.2027)
Anlass: Strava-Mail an Entwickler — Aktivitäten und Athleten bekommen ab 1.6.2027 64-Bit-IDs, die JavaScript nicht mehr exakt als Zahl darstellen kann (Rundung ab 2^53, z. B. 9007199254740993 → …992). Folge wäre gewesen: neue Aktivitäten unter falscher ID gespeichert, Detailseite/Streams/Runden laden nicht. Fix: IDs app-weit als String, aus Strava `id_str` übernehmen, DB-Spalten `strava_id`/`strava_athlete_id` von BIGINT auf TEXT (RLS-Policies neu angelegt). Reihenfolge: erst Code live (kompatibel mit beiden Spaltentypen), dann DB-Migration. Mit Test-Konto + 64-Bit-Test-Aktivität verifiziert; mit echten Strava-Daten nicht testbar, solange Strava noch keine großen IDs vergibt. Details: SPEC.md Kapitel 13 Punkt 9.

### ✅ Activity-ID-Mismatch (behoben 2.7.2026)
War: WeeklyPlan.tsx nutzte match.activity.id (Supabase-UUID) statt match.activity.strava_id beim Navigieren zu ActivityDetail → Number(<uuid>) = NaN → "Aktivität konnte nicht geladen werden". Fix: korrekter Identifier (strava_id) wird jetzt konsistent verwendet.

### ✅ Datums-Bug in Coach-Analysen (behoben 2.7.2026, 3 Fundstellen)
Drei separate Ursachen für falsche Datumsangaben in Coach-Analysen: (1) coach_decisions zeigte bei midweek_feedback das Eingabedatum (created_at) statt des Aktivitätsdatums — Coach verwechselte beide. (2) [LETZTE AKTIVITÄTS-ANALYSE] nutzte rohes UTC-String-Slicing statt Lokalzeit-Formatierung (latenter Bug bei Abend-Aktivitäten). (3) Wochenplan-Kontext gab Claude nur Wochentags-Kürzel ohne konkretes Kalenderdatum — Claude musste sich das Datum selbst herleiten und verrechnete sich (falscher Wochentag in Empfehlungen). Alle drei behoben: Aktivitätsdatum wird jetzt explizit mitgegeben, lokale Formatierung durchgängig, Wochenplan-Kontext enthält pro Tag das konkrete Datum.

### ✅ Extra-Aktivität an Ruhetagen sichtbar gemacht (implementiert 4.7.2026)
matchActivityToDay() gab für Ruhetage bisher immer 'pending' zurück, unabhängig davon ob trotzdem trainiert wurde — Zusatzeinheiten verschwanden im Wochenplan spurlos. Neuer Status 'extra': blauer Rand + "Extra"-Pill statt ✓/✗, Zeile "Zusätzlich trainiert: {activity.name}", Tap navigiert wie gewohnt zu ActivityDetail.

### ✅ Fallback-Icon für unbekannte Sportarten (implementiert 4.7.2026)
ActivityIcon() (Dashboard.tsx) und TypeIcon() (WeeklyPlan.tsx) zeigten für unbekannte Strava-Typen (Swim, Yoga, Hike etc.) fälschlich ein graues Lauf-Icon. Jetzt: eigener SPORT_DISPLAY.other-Eintrag (IconOther/FaStopwatch, neutrales Grau). Bewusst NICHT angetastet: sportFromActivityType()/getSpecialistPrompt() bleiben bei null statt 'other' für unbekannte Typen — ihre null-Semantik steuert korrekt "zeige alles" (FTP/W-kg bleiben sichtbar) in coachContext.ts/coachPrompt.ts; ein 'other'-Rückgabewert hätte das fälschlich unterdrückt.

### ✅ Dashboard-Alert nannte falschen/widersprüchlichen Wochentag (behoben 4.7.2026)
Gleicher Bug-Typ wie der Datums-Fix vom 2. Juli, aber an einer vom damaligen Fix nicht erreichten Stelle: der Echtzeit-Alert-Konflikt-Check in Dashboard.tsx baut seinen Prompt unabhängig von buildCoachContext() zusammen und reichte plan_json roh (nur Mo-So-Kürzel, kein Kalenderdatum) an Claude weiter — Claude musste die Wochentag↔Datum-Zuordnung selbst berechnen und verrechnete sich (Samstag-Aktivität wurde als "Freitag" bzw. widersprüchlich als "Samstag-Lauf... am Freitag" bezeichnet). Fix: planJsonWithDates() aus coachContext.ts exportiert und auch im Konflikt-Check-Prompt verwendet.

**Offener Nebenbefund (nicht behoben, zur Beobachtung):** mondayOf() in Dashboard.tsx nutzt für den week_start-String/Session-Gate-Key weiterhin toISOString().slice(0,10) — derselbe UTC-Slice-Bug-Typ wie der ursprüngliche Wochengrenzen-Bug, nur an einer dritten, bisher unangetasteten Stelle. Aktuell kein bekannter sichtbarer Fehler dadurch, aber ein latentes Risiko bei Aktivitäten nahe der lokalen Mitternachtsgrenze (analog zum [LETZTE AKTIVITÄTS-ANALYSE]-Fund vom 2. Juli).

### ✅ Kraftcoach übernahm Lauf-Periodisierungsbegriffe (behoben 3.7.2026)
Kraftanalysen erwähnten fälschlich "Phase 1 — Readaptation" und "Laufeinstieg" — Konzepte aus der Lauf-Saisonplanung, die für das eigenständige Kraft-Ziel (Muskelaufbau/Ästhetik) keinen Sinn ergeben. Fix: showSeasonPhase-Gate (activeSport !== 'strength') entfernt die Lauf-Phase komplett aus dem Kraftcoach-Kontext, ersetzt durch strengthGoalSection (Körperziele + Ästhetik-Prioritäten). Zusätzlich expliziter Blindheits-Satz im KRAFT_COACH_PROMPT als zweite Verteidigungslinie. Gleiches Architektur-Pattern wie die frühere FTP/W-kg-Blindheit beim Laufcoach.

### ✅ Dashboard-Alert zeigte veraltete/irrelevante Recovery-Warnungen (behoben 3.7.2026)
War: Alert-Banner lud alle recovery_required-Einträge der letzten 48h sortiert nach created_at (Extraktionszeitpunkt) statt nach dem Datum der referenzierten Aktivität — wodurch Wochen alte, per Backfill nachträglich analysierte Aktivitäten (z.B. alte Rad-Einschränkungen) einen aktuellen, aber irrelevanten Lauf-Hinweis überdeckten bzw. verfälschten. Fix: Query joint jetzt auf activities.date (via related_activity_id), sortiert danach, limit(1) — nur der zur zeitlich jüngsten Aktivität passende Eintrag wird für den Dashboard-Alert herangezogen. WeeklyPlan.tsx (generatePlan/startReview) bewusst unverändert gelassen (dort sollen mehrere gleichzeitig aktive Restriktionen weiterhin berücksichtigt werden), aber ebenfalls auf den korrekten activities.date-Join umgestellt statt created_at.

### ✅ Sportart-Icon in Dashboard-Aktivitätsliste inkonsistent groß (behoben 3.7.2026)
Icon wurde bei langen, abgeschnittenen Aktivitätsnamen vom Flexbox-Shrink mitverkleinert (fehlendes flex-shrink-0). Fix: flex-shrink-0 ergänzt, Icons jetzt bei jeder Namenslänge einheitlich groß.

### ✅ Wochen-Kennzahlen-Leiste im Wochenplan (implementiert 3.7.2026)
Kompakte Zeile zwischen Phasen-Banner und DayCards: Lauf-km, Rad-km, Kraft-Gesamtgewicht (aus Hevy-Description geparst und summiert) für die jeweils angezeigte Woche. Reagiert auf Wochen-Navigation. "X/Y Einheiten"-Zeile nach Feedback entfernt, nur noch eine Zeile mit größeren Icons/Text (size=20, text-base). Ausgeblendet bei Wochen ganz ohne Aktivität.

### ✅ Mid-Week Feedback: Eintrittspunkt verschoben (implementiert 4.7.2026)
Wie geplant umgesetzt: Feedback-Button komplett aus WeeklyPlan.tsx entfernt, jetzt in ActivityDetail.tsx nebeneinander mit "Roast Me" (je 50%, später auf eine Zeile mit "Neu analysieren" umgestellt, "Roast Me" darunter zentriert). Dashboard-Aktivitätskarten zeigen IconCommentFilled-Indikator via Batch-Query, Tap navigiert zu ActivityDetail.tsx (kein separates Bottom-Sheet auf Dashboard-Ebene, wie final entschieden). Bonus: buildRoastPrompt() nutzt vorhandenes Feedback zusätzlich als Roast-Material.

### ✅ Pagination (implementiert 4.7.2026)
"Mehr laden"-Button im Dashboard, Batch-Größe 10. Wichtiger Diagnose-Fund: Aktivitätsliste lud nie aus Supabase, sondern live von der Strava API (per_page=10, kein page-Parameter) — Supabase dient nur als Write-Cache für Analyse/Matching, nicht als Lesequelle. Pagination daher gegen die Strava API umgesetzt (page-Parameter ergänzt), nicht gegen Supabase — sonst hätte "Mehr laden" bei wenig genutzten/neuen Accounts nur zufällig gecachte Reste gezeigt statt echter Historie. Jede nachgeladene Seite wird wie gehabt über syncActivitiesToSupabase() gecacht, Auto-Analyse läuft automatisch mit.

### ✅ iOS-Auto-Zoom bei Feedback-Freitextfeld (behoben 4.7.2026)
Feedback-Textarea hatte eine Schriftgröße unter 16px — iOS Safari zoomt bei Fokussierung automatisch in solche Felder hinein. Fix: auf text-base (16px) angehoben.

### 🟡 Supabase Auth / Vollständiger Multi-User-Datenschutz
RLS-Policies vorbereitet aber wegen pgBouncer Transaction Mode nicht auf DB-Ebene wirksam. Datenschutz aktuell nur auf Anwendungsebene (WHERE athlete_id = X in jeder Query) — ausreichend für 2-3 vertrauenswürdige Nutzer, kein Schutz vor gezieltem API-Zugriff. Für öffentliches Onboarding: Supabase Auth (JWT-Claims) zwingend erforderlich.
Aufwand: Mittel

### ❌ Body Check-in — implementiert und wieder entfernt (1.7.2026)
Wöchentlicher Foto-Upload (frontal, seitlich, hinten) mit Claude Vision Vergleich wurde vollständig gebaut (Storage, Serverless-Upload/Signed-URLs, Vision-Call, Kraftcoach-Integration), lief beim ersten echten Test aber auf einen Fehler (bare catch-Block verschluckte die eigentliche Fehlerursache). Feature wurde daraufhin bewusst komplett zurückgebaut — inklusive Löschung aller hochgeladenen Fotos, Storage-Bucket, Tabelle und Code.
Falls später erneut angegangen: Lessons Learned — nie einen bare `catch {}` ohne Fehlerprotokollierung verwenden, besonders bei mehrstufigen Upload/Vision-Flows.

### 🟡 Aktivitäts-spezifischer Chat-Thread
Pro Aktivität ein eigener Chat-Thread mit vollem Stream-Kontext. "Warum war meine HF so hoch bei km 8?" direkt aus der Aktivitätsansicht.
Aufwand: Klein

### ✅ Coach-Stile überarbeitet: 4 → 3, echte Ton-Prompts statt Label (implementiert 5.7.2026)
Ursprünglicher Bug gefunden und behoben: coach_persona.style wurde nur als unerklärtes Label ("Coach-Stil: Analytisch") in den Prompt eingesetzt, ohne Verhaltensanweisung — stand zudem im unaufgelösten Widerspruch zum fest verdrahteten ANTWORTFORMAT ("kein leeres Motivationsgeschwätz" widersprach z.B. "Motivierend"). Jetzt: COACH_STYLE_PROMPTS mit drei ausformulierten, mehrsätzigen Instruktionstexten (Motivierend, Analytisch, Drill Sergeant — "Direkt" und "Empathisch" entfernt, da redundant bzw. durch Drill Sergeant abgedeckt). ANTWORTFORMAT präzisiert: Substanz (Zahlen, Ehrlichkeit) ist immer fix, nur der Ton variiert nach Stil. Drill Sergeant hat bewusst harte, militärische Sprache MIT fester Sicherheits-Grenze (nie Angriff auf die Person, weicht bei gemeldeten Schmerzen sofort einem ernsten Ton). Bestehende Alt-Werte ("direkt"/"empathisch") fallen sauber auf Analytisch zurück, kein hartes DB-Update nötig. Stil ist jederzeit im Profil änderbar, wirkt sofort beim nächsten Coach-Call (kein Cache).

### ✅ Roast Me Freischalt-Logik für neue User (implementiert 5.7.2026)
Neue Athleten müssen seit dem Onboarding (athletes.created_at) mindestens 3 eigene Aktivitäten synchronisiert haben, bevor Roast Me nutzbar wird — verhindert dass automatisch mitimportierte historische Alt-Aktivitäten die Freischaltung sofort auslösen. Button bleibt sichtbar aber grau, Klick zeigt Toast mit exakter Restanzahl. Bestandsuser (Markus) unbetroffen, da Schwelle längst erreicht.

### ✅ Push Notifications — tägliche Erinnerung implementiert (20.7.2026)
Konkreter Bedarf (nicht mehr nur Idee): tägliche Erinnerung um 08:00 Uhr an die geplante Aktivität des Tages, perspektivisch zusätzlich eine Bestätigung wenn eine Aktivität von Strava synchronisiert wurde. Relevant geworden durch echten zweiten Nutzer (reine Läuferin) — Erinnerung ist für sie der naheliegendste Mehrwert.

Wie geplant umgesetzt, mit einer Abweichung vom ursprünglichen Fahrplan: kein separates `api/push-subscribe.ts` — die App schreibt ohnehin überall direkt vom Frontend per `supabase-js` in die DB (App-Level-Datenschutz statt wirksamer RLS, siehe unten), eine eigene Serverless Function dafür wäre unnötige Abstraktion gewesen. `enablePushNotifications()`/`disablePushNotifications()` (`src/lib/push.ts`) schreiben/löschen die Subscription direkt in `push_subscriptions`.

Umgesetzt:
1. VAPID-Schlüsselpaar + CRON_SECRET generiert, als Vercel Env Vars zu hinterlegen (VITE_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET, optional VAPID_SUBJECT)
2. `vite-plugin-pwa` von `generateSW` auf `injectManifest` umgestellt — `src/sw.ts` übernimmt Precaching/skipWaiting/clientsClaim/cleanupOutdatedCaches jetzt manuell (vorher automatisch generiert), plus eigener `push`/`notificationclick`-Handler. `sw.ts` bewusst von `tsconfig.json` ausgeschlossen (WebWorker- vs. DOM-Lib-Konflikt), Build separat verifiziert (`dist/sw.js` enthält beide Handler)
3. Tabelle `push_subscriptions` (athlete_id, endpoint UNIQUE, p256dh, auth) — ein Athlet kann mehrere Geräte haben
4. `Profile.tsx`: eigene Sektion "Benachrichtigungen" mit Button "Erinnerungen aktivieren" — zeigt je nach `getPushSupport()`-Status unterschiedliche UI (aktivierbar / iOS-Installationsanleitung / blockiert), damit der Button nie lautlos wirkungslos ist
5. `api/send-daily-reminder.ts`: liest für jeden Athleten mit Subscription den heutigen Wochentag aus dem aktuellen Wochenplan (neueste Version), sendet bei Nicht-Ruhetag eine Push via `web-push`; entfernt Subscriptions bei HTTP 404/410 automatisch. "Heute" und Wochenstart werden explizit über `Intl.DateTimeFormat(..., { timeZone: 'Europe/Vienna' })` berechnet, nicht über `new Date().getDay()` — die Vercel-Cron-Runtime läuft in UTC, ein naiver Ansatz hätte denselben UTC-Slice-Bug-Typ reproduziert wie mehrfach in diesem Dokument
6. Vercel Cron (`vercel.json`) — zwei Slots statt einem einzelnen Zeitpunkt (Anpassung nach dem ersten Live-Test, 20.7.2026): `?slot=morning` (`"0 5 * * *"` = 07:00 CEST) sendet immer bei Nicht-Ruhetag, `?slot=evening` (`"0 15 * * *"` = 17:00 CEST) zusätzlich nur, wenn für den Athleten noch keine Strava-Aktivität "heute" erfasst wurde (eigene `activities`-Abfrage mit expliziten Europe/Vienna-Tagesgrenzen, via `Intl` `longOffset` DST-sicher berechnet statt hartcodiertem Offset). Keine automatische DST-Anpassung der Cron-Uhrzeiten selbst, weiterhin bekannte Einschränkung dieser ersten Version
7. `CRON_SECRET` schützt den Endpoint (Vercel setzt den `Authorization`-Header automatisch, wenn die Env Var diesen exakten Namen trägt)

Zusätzlich zum ursprünglichen Plan: `syncPushSubscription()` läuft still bei jedem App-Start (App.tsx Layout, sobald Permission bereits erteilt ist) und fängt ein bekanntes iOS-Verhalten ab — Push-Subscriptions können nach längerer Inaktivität serverseitig ungültig werden, ohne dass Permission-State oder App etwas davon merken.

Bug beim ersten Live-Test gefunden und behoben (20.7.2026): `push_subscriptions` hatte RLS aktiviert, aber keine Policy — Postgres blockierte den Anon-Key-Insert lautlos (kein Fehler von `supabase-js`, `saveSubscription()` prüfte den `error`-Rückgabewert des Upserts nicht), UI zeigte trotzdem "✓ Erinnerungen aktiviert". Fix: dieselbe `"... : open for now"`-Policy wie bei allen anderen Tabellen ergänzt, `saveSubscription()` wirft jetzt bei einem Fehler statt ihn zu verschlucken.

Plattform-Realität (unverändert wie geplant): Android zuverlässig (Chrome nativ), iOS erfordert iOS 16.4+ UND zum Home-Bildschirm hinzugefügte PWA (`display-mode: standalone`) — im normalen Safari-Tab technisch nicht möglich, `getPushSupport()` erkennt das und zeigt in Profile.tsx eine Anleitung statt eines toten Buttons. Verifiziert per echtem End-to-End-Test auf Markus' iPhone (20.7.2026): Aktivierung, Zustellung beider Slots. Die iOS-Systemzeile mit dem App-Namen unter der Notification ("PeakForm") ist von Apple vorgegeben und nicht unterdrückbar. Apple-Watch-Mirroring der Web-Push-Benachrichtigung griff im Test nicht — vermutlich Plattform-Limitierung (Web Push läuft über Safaris eigenen Push-Kanal, nicht über den regulären APNs-Pfad einer nativen App, über den Watch-Mirroring normalerweise läuft), nicht weiter untersucht.

Noch offen: echter End-to-End-Test auf physischem iPhone/Android (Homescreen installieren → Permission erlauben → Push tatsächlich empfangen) — lässt sich nicht vollständig im Dev-Setup simulieren. Sync-Bestätigungs-Push (bei neu importierter Strava-Aktivität) bewusst nicht in dieser ersten Runde.

Aufwand: Mittel — umgesetzt.

### ✅ Wochenreview und Plan-Generierung entkoppelt (6.7.2026)
War: startReview() erzeugte immer BEIDES gleichzeitig — Bewertung der abgelaufenen Woche UND einen kompletten neuen Plan für die Folgewoche. Jetzt: Review ist reine Bewertungs-/Journal-Funktion (nur `{review: string}`, keine Plan-Constraints mehr im Prompt), review_notes/review_user_input landen als neue Version der BEWERTETEN Woche selbst (nicht mehr auf der Folgewoche) — löst auch das vorherige "wo gehört das Review eigentlich hin"-Verwirrung. "Plan generieren" ist danach ein komplett eigenständiger, manuell ausgelöster Button für die im Navigator angezeigte Woche, nie mehr implizit durch ein Review ausgelöst.

### ✅ Wochenreview-Ergebnis-Karte + persistenter User-Freitext (implementiert 6.7.2026)
Eigener Freitext-Input beim Review wurde bisher gar nicht gespeichert (nur ephemer, ging bei Reload/Wochenwechsel verloren), Coach-Bewertung (review_notes) wurde nirgends in der UI angezeigt — nur im Hintergrund als Coach-Kontext genutzt. Neue Spalte review_user_input + aufklappbare WeeklyReviewCard (immer ausgeklappt beim Laden) zeigen jetzt beides. Layout-Korrektur (8.7.): Review-Sektion sitzt jetzt chronologisch korrekt NACH den DayCards, nicht mehr direkt unter der Wochennavigation.

### ✅ "Plan generieren" für abgelaufene Wochen entfernt (implementiert 8.7.2026)
isPastWeek-Check (monday < aktuelle Woche) — Button entfällt komplett für vergangene Wochen, unabhängig davon ob bereits ein Plan existiert (verhindert sowohl Erst- als auch Neu-Generierung rückwirkend). Statt Button: neutraler Hinweistext "Für diese Woche wurde kein Plan erstellt" falls keiner existiert.

### ✅ Fehlende Uhrzeit/Tageszeit in Coach-Analysen (behoben 8.7.2026)
Konkret entdeckt: Coach behauptete "Krafttraining am Morgen", tatsächlich war es der Vorabend — Root Cause: Claude bekam nie Uhrzeit oder Tag-Relation (heute/gestern), nur ein rohes Datum, und musste die Differenz selbst berechnen (mit Fehlern). Neue Helper toLocalWeekdayDateTimeStr() + relativeDayLabel() (bewusst ohne Intl-API, konsistent zum bestehenden Lokalzeit-Stil), zusätzlich explizite Anti-Halluzinations-Regel im System-Prompt ("nutze nur explizit gegebene Zeit-/Tag-Angaben, erfinde nichts selbst").

### ✅ On-load Recovery-Check läuft bei jedem Öffnen erneut (behoben 8.7.2026, Commit 8e01ce4)
Diagnose bestätigt: bei Aktivitäten OHNE erkannte Erholungsrestriktion (die Mehrheit) hinterließ has_restriction:false keinen persistenten Marker — der Mini-Claude-Call (max_tokens:150) feuerte dadurch bei jedem einzelnen Seitenaufruf erneut, unnötige wiederholte API-Calls/Kosten (kein sichtbarer Content-Fehler). Fix: neue Spalte activities.recovery_checked (Boolean), gesetzt sobald der Check einmal erfolgreich durchgelaufen ist, unabhängig vom Ergebnis — On-load-Check vereinfacht auf if (act.claude_analysis && !act.recovery_checked). Bestandsaktivitäten bekamen dadurch einmalig noch einen Nachhol-Check, danach nie wieder. Bei einem Fehler im Claude-Call bleibt recovery_checked bewusst false, damit der Check beim nächsten Laden erneut versucht wird.

### 🐛 Kraft-Workout-Label wird nie gegen echten Aktivitätsnamen validiert (offen, entdeckt 8.7.2026)
matchActivityToDay() prüft für Kraft-Tage nur den Sportart-Typ (WeightTraining), nie ob die geplante Workout-Nummer (I/II/III) zur tatsächlich absolvierten passt — beide Strings (Plan-Label vs. echter Aktivitätsname) sind komplett unabhängig und werden nie gegeneinander geprüft. Führte am 6.7. zu einem stillen Auseinanderlaufen (Mi zeigte "Workout II" geplant, aber "✓ Workout I" absolviert) — ausgelöst durch ein einmaliges Datenintegritäts-Ereignis (siehe unten), aber der strukturelle Gap bleibt latent bestehen und kann jederzeit wieder auftreten sobald Plan-Rotation und reale Reihenfolge divergieren.
Vorgeschlagener Fix (noch nicht umgesetzt): bei Mismatch zusätzlicher Hinweis "⚠ Geplant war {label}, absolviert wurde {activity.name}" statt stiller ✓-Zeile — nicht blockierend, nur Transparenz.
Aufwand: Klein

### ✅ Datenintegritäts-Vorfall: Plan einer Woche versehentlich in eine andere geschrieben (korrigiert 8.7.2026, kein Code-Fix)
Durch einen Deploy-Timing-Zufall (Stale-Tab mit altem JS-Bundle, 6 Minuten nach dem Entkopplungs-Commit) wurde der komplette plan_json der aktuellen Woche (KW 07-06) byte-identisch in die Historie der Vorwoche (KW 06-29) geschrieben — inkl. change_reason im alten, längst abgelösten Format. Betraf nur einen einzelnen historischen Datensatz, nicht den aktiven Code-Pfad (der fehlerhafte Schreibpfad existiert nach der Entkopplung nicht mehr). Per gezieltem SQL-INSERT auf Basis der letzten unkontaminierten Version (v18) korrigiert — reine Datenkorrektur, kein Code-Fix nötig.

### ✅ Manuelles Verschieben von Trainingstagen (implementiert 4.7.2026)
Ursprüngliche Idee "fixe Sperrtage im Profil" verworfen — Konflikte (Wetter, spontane Termine) sind per Definition unvorhersehbar, eine feste Regel ("nie montags") hätte das eigentliche Problem nicht gelöst. Stattdessen direkt die Phase-2-Idee umgesetzt: manuelles Verschieben im laufenden Wochenplan ist jetzt die Hauptlösung.

Finales Konzept umgesetzt: Drag-and-Drop zum Tauschen zweier Tage (swapDays(), nutzt bereits installiertes @dnd-kit wie beim Ästhetik-Ranking im Profil, Commit 723fc47) + Long-Press-Kontextmenü (500ms, 8px Bewegungstoleranz — "Als Ruhetag markieren", "Verschieben nach...", "Details anzeigen") als Fallback für alle, die Drag-Gesten vermeiden wollen. Client-seitige, nicht-blockierende Konflikt-Prüfung (checkPlanConflicts(), kein Claude-Call — mechanische Prüfung derselben harten Regeln, die der Coach beim Planen bekommt: keine zwei intensiven Tage nebeneinander, kein Kraft direkt vor intensiver Ausdauer). Jede Änderung erzeugt eine neue weekly_plans-Version (INSERT, wie gehabt). Follow-up-Fix am selben Tag (Commit c2f8c24): Drag-Sensor auf delay+tolerance umgestellt, expliziter Griff statt ganzer Karte. Weiterer Follow-up-Fix (8.7.2026, Commit 8cb388d): Long-Press auf der Karte löste auf iOS zusätzlich das native Textauswahl-Menü ("Kopieren | Nachschlagen") über dem eigenen Kontextmenü aus — behoben via `select-none` + `WebkitTouchCallout: 'none'` auf der DayCard.

### ✅ "Zurück"-Button in ActivityDetail.tsx führte immer zum Dashboard statt zur echten Vorseite (behoben 12.7.2026)
War als `<Link to="/dashboard">` hart verdrahtet statt echtes History-Back — z. B. vom Coach-Chat oder aus dem Wochenplan kommend landete man beim Zurückgehen trotzdem immer auf dem Dashboard. Fix: `navigate(-1)` (react-router), aber nur wenn tatsächlich SPA-eigene History existiert (`window.history.state?.idx > 0`) — bei Deep-Links (z. B. direkter URL-Aufruf, Push-Benachrichtigung) ohne vorherige App-Navigation bleibt der Fallback auf `/dashboard`, da `navigate(-1)` sonst aus der App heraus navigiert hätte. Nebenbei aufgefallen: der Dashboard-Sportart-Filter (`filter`-State) war reiner `useState` und wurde beim Unmount/Remount der Route ohnehin gelöscht — `navigate(-1)` allein hätte den Filter also nicht gerettet. Deshalb zusätzlich in `sessionStorage` (`dashboard_filter`) persistiert, damit "Dashboard mit Filter → Aktivität öffnen → Zurück" den Filter jetzt tatsächlich erhält.

### ✅ Swipe-Navigation zwischen BottomNav-Tabs (implementiert 13.7.2026)
Horizontales Wischen wechselt auf Mobile zwischen den sichtbaren BottomNav-Tabs (links → nächster, rechts → vorheriger, kein Wrap-Around an den Rändern). Tab-Reihenfolge/-Sichtbarkeit war bisher inline in `BottomNav.tsx` berechnet — für die Geste in `useVisibleTabs()` extrahiert, damit beide dieselbe gefilterte Liste nutzen und bei unterschiedlichen Feature-Flags zwischen Athleten nicht auseinanderlaufen können. Neuer Hook `useTabSwipeNavigation()` (native `touchstart`/`touchend`, keine neue Abhängigkeit) ist im Layout-Wrapper registriert, aktiviert sich aber nur, wenn der aktuelle Pfad tatsächlich einem der 5 Haupt-Tabs entspricht — auf `/activity/:id`, `/onboarding`, `/auth/callback` und `/` bleibt er automatisch inert. Schwelle: horizontale Distanz > 60px und |Δx| > 2×|Δy| (verhindert Fehlauslösung bei vertikalem Scrollen). Kollisionsvermeidung mit WeeklyPlan: DayCard trägt `data-swipe-ignore`, sodass Gesten, die auf einer Karte oder deren Drag-Griff beginnen (dnd-kit-Drag, Long-Press-Kontextmenü), die Swipe-Erkennung komplett überspringen.

### ✅ Coach-Chat-Verlauf ging bei PWA-Reinstall auf iOS verloren (behoben 13.7.2026)
Ursache: `thread_id` in Chat.tsx kam aus `localStorage.coach_thread_id` (`crypto.randomUUID()` beim ersten Besuch). iOS behandelt das Entfernen + Neuhinzufügen des Home-Bildschirm-Icons wie eine Neuinstallation und leert dabei den lokalen Speicher der PWA — dadurch entstand ein neuer, leerer `thread_id`, alte Nachrichten blieben unter dem alten `thread_id` in `chat_messages` bestehen, waren für die UI aber nicht mehr erreichbar. Fix: `thread_id` ist jetzt `athlete.id` statt einer Zufalls-UUID — es gibt ohnehin nur einen einzigen `chat_type='global'`-Thread pro Athlet, eine zusätzliche ID brachte keinen Mehrwert, machte den Verlauf aber fragil gegenüber `localStorage`-Verlust. Bestehende verwaiste Threads (7 Fragmente bei Markus, entstanden durch frühere Reinstalls, insgesamt 30 Nachrichten) per einmaliger SQL-Migration (`UPDATE chat_messages SET thread_id = athlete_id WHERE thread_id != athlete_id`) pro Athlet sauber getrennt zusammengeführt — vor/nach-Verifikation bestätigte keine Vermischung zwischen den beiden echten Athleten-Accounts. Der "Neu"-Button leert seitdem nur noch die lokale Ansicht statt einen neuen Thread anzulegen; der Verlauf bleibt in Supabase erhalten und erscheint nach Reload wieder.

### 🟢 Kraftcoach-Ästhetik-Bewertung (Phase D)
Automatisches Übungs-Matching: Kraftcoach identifiziert Lücken in Workout I/II/III und schlägt Ersetzungen vor basierend auf Ästhetik-Prioritäten und Equipment.
Aufwand: Mittel

### 🟢 CTL/ATL/TSB Fitness-Kurve
Chronische Trainingsbelastung, Akute Trainingsbelastung, Training Stress Balance aus TSS-Werten. Zeigt wann Peak-Form für Wettkampf erreicht wird.
Aufwand: Mittel

---

## 2. Coach-System Erweiterungen

### ✅ Automatische Analyse neuer Aktivitäten (implementiert 3.7.2026, besser als ursprünglich geplant)
Ursprünglich geplant als reaktiver Schutz nur vor Plan-Generierung/Review. Stattdessen proaktiv gelöst: jede neu von Strava importierte Aktivität wird automatisch analysiert (inkl. Recovery-Extraction) — kein manueller Klick auf "Analysieren" mehr nötig, Button heißt jetzt "Neu analysieren" für erneute Analyse. Analyse-Logik zentral in src/lib/activityAnalysis.ts extrahiert. Zusätzliches Sicherheitsnetz beim Plan generieren/Review (closeOutstandingAnalyses()) fängt verbleibende unanalysierte Aktivitäten trotzdem ab. Damit ist die ursprüngliche Sorge (Sonntagseinheit wird nicht geöffnet, Recovery-Check greift nicht) strukturell komplett gelöst — relevant besonders für die zweite Person, die nicht dieselbe manuelle Analyse-Disziplin hat wie Markus.

### ✅ Coach-Empfehlung gezielt in den Wochenplan übernehmen (implementiert 29.7.2026)
Lücke: der Coach gibt am Ende jeder Aktivitäts-Analyse eine konkrete Empfehlung für die nächste Einheit ab, aber diese landete bisher nirgends strukturiert im Wochenplan zurück — nur die jeweils letzte Analyse floss als Rohtext in eine komplette Plan-Neu-Generierung ein, der sichtbare Plan blieb sonst auf dem ursprünglichen Stand.

Neuer Button "Empfehlung übernehmen" in ActivityDetail.tsx (nur Lauf/Rad — Kraft-Tage tragen einen festen "Workout I/II/III"-Namen, in den eine Freitext-Empfehlung nicht passt). `extractPlanRecommendation()` extrahiert die Empfehlung strukturiert per eigenem `/api/analyse`-Call, Zielwoche wird deterministisch aus dem genannten Wochentag berechnet (nicht von Claude geraten). Bestätigungsdialog zeigt die Empfehlung editierbar, Tag-Auswahl beschränkt auf Tage, die im Zielplan bereits dieselbe Sportart tragen — ändert nie die Trainingstag-Struktur, nur Dauer/Distanz/Intensität/Beschreibung eines bestehenden Tages. Speicherung INSERT-only (version++) über neues `insertPlanVersion()` (`src/lib/weeklyPlan.ts`, aus `WeeklyPlan.tsx`s `saveManualPlanChange()` extrahiert, damit beide Wege dieselbe Logik nutzen), plus `coach_decisions`-Audit-Eintrag.

Verifiziert per Wegwerf-Testathlet (Playwright headless): Extraktion, Tag-Vorauswahl, Übernahme, neue Plan-Version mit korrektem Tag-Update, alle übrigen Tage unverändert, Testdaten anschließend gelöscht.

### ✅ Push-Abmeldung überlebte Logout und iOS-Icon-Reinstall nicht (behoben 31.7.2026)
Das Opt-out-Flag lag bisher nur in `localStorage` (`pf_push_opted_out`), das sowohl bei Logout als auch beim iOS-Trick "Icon entfernen + neu hinzufügen" geleert wird. Da `Notification.permission` dabei `granted` bleibt (kann JS nicht zurücksetzen), machte `syncPushSubscription()` einen bewussten Abmelde-Klick beim nächsten App-Start klaglos rückgängig — genau dieser Bug trat live auf. Fix: neue Spalte `athletes.push_opted_out` (serverseitig statt nur lokal), `syncPushSubscription(athleteId, pushOptedOut)` bekommt das Flag als Parameter aus der beim App-Start ohnehin geladenen Athleten-Row.

### ✅ Chat-Historie floss nicht in Wochenplan-Generierung/-Review ein (behoben 2.8.2026)
`buildCoachContext()` wurde in `generatePlan()`/`startReview()` (`WeeklyPlan.tsx`) bisher ohne `threadId` aufgerufen — die Chat-Session-Sektion des Kontexts blieb dadurch immer leer, Wünsche/Absprachen aus dem Coach-Chat hatten keinen Einfluss auf den generierten Plan. Fix: beide Aufrufe übergeben jetzt `threadId = athlete.id` mit (kein hartes Erzwingen, nur ein zusätzliches Signal für Claude).

### ✅ Coach behauptete im Chat fälschlich, den Plan gespeichert zu haben (behoben 2.8.2026)
`Chat.tsx` schreibt technisch nie in `weekly_plans` (nur `chat_messages`) — auf Bitten wie "übernimm das in den Plan" bestätigte der Coach trotzdem mit "Plan aktualisiert ✅", ohne dass real etwas gespeichert wurde. Fix: neuer Prompt-Abschnitt "WOCHENPLAN-ÄNDERUNGEN IM CHAT" in `coachPrompt.ts` verpflichtet den Coach, die Empfehlung stattdessen konkret zu formulieren und auf den neuen "In Plan übernehmen"-Button zu verweisen (siehe nächster Eintrag).

### ✅ Coach-Empfehlung aus dem Chat gezielt in den Wochenplan übernehmen (implementiert 2.8.2026)
Analog zum bestehenden "Empfehlung übernehmen"-Button in `ActivityDetail.tsx`, jetzt auch im globalen Coach-Chat: Button "In Plan übernehmen" unter der letzten Coach-Nachricht. `extractChatPlanRecommendation()` extrahiert Tag/Dauer/Distanz/Intensität/Beschreibung **und** die Sportart selbst strukturiert per `/api/analyse`-Call aus der Chat-Nachricht (anders als bei der Aktivitäts-Analyse vorher nicht bekannt) — Kraft/unklare Nachrichten werden mit Fehlermeldung abgelehnt. `applyPlanRecommendation()` generalisiert (`activityName`/`activityId` → optionales `source`-Freitextlabel), damit beide Einstiegspunkte dieselbe Speicherlogik (INSERT-only + `coach_decisions`-Audit) nutzen.

### ✅ Chat lud dauerhaft die ältesten statt der neuesten Nachrichten (behoben 4.8.2026)
`Chat.tsx` holte Nachrichten aufsteigend sortiert mit `limit(50)` — bei mehr als 50 Nachrichten in einem Thread wurden dauerhaft die ältesten 50 angezeigt, neue Nachrichten schienen nach dem Senden zu verschwinden. Fix: `order('created_at', {ascending: false}).limit(50)` + `.reverse()` für die chronologische Anzeige. Zusätzlich berücksichtigt `buildCoachContext()` jetzt die letzten 20 statt 10 Chat-Nachrichten für mehr Gesprächskontinuität (löst damit auch den unten stehenden "Chat-Kontext Erweiterung"-Punkt).

### ✅ Erkennung von unzureichendem Trainingsreiz — HF unter Zielzone (implementiert 5.8.2026)
Deterministischer Check (kein Claude-Call): `triggerStimulusCheck()` (`src/lib/activityAnalysis.ts`) vergleicht bei einem Lauf ≥15 Min mit geplanter Z2/Z3-Zone die tatsächliche Ø-HF mit der Zonen-Untergrenze — bleibt sie mehr als 5 bpm darunter, wird ein `coach_decisions`-Eintrag (`decision_type: 'stimulus_insufficient'`) angelegt und als harte Regel in die nächste Wochenplan-Generierung injiziert. Spiegelt den bestehenden `recovery_required`-Mechanismus, schließt aber die Lücke, dass bisher nur die Pace-Referenz datengetrieben war, nicht die Reaktion auf zu leichte Einheiten.

### ✅ RPE-Erfassung nach Laufeinheiten als Korrektiv zum Stimulus-Check (implementiert 5.8.2026)
Kurzer 1-10-Picker in `ActivityDetail.tsx` (nur Laufen, Sofort-Speicherung auf Tap). Fließt in die Claude-Einzelanalyse ein und dient vor allem als Veto für den obigen `stimulus_insufficient`-Check: eine hohe RPE (>6) bei einer als "zu leicht" geflaggten Einheit widerspricht dem reinen HF-Befund (kann durch Hitze, Schlafmangel etc. täuschen) und verhindert, dass das Signal als harte Regel in die nächste Plan-Generierung einfließt.

### ✅ Neue Ziel-Detailseite mit Trainingsphase + Zielzeit-Schätzung (implementiert 15.8.2026)
Neue Unterseite pro Saisonziel (`/goals/:id`, `GoalDetail.tsx`, verlinkt von `Goals.tsx`): grafische Phasen-Anzeige (Readaptation/Grundlage/Wettkampfvorbereitung/Taper, aus der bestehenden `calculateSeasonPhase()`-Logik) und, für Laufziele mit Distanz, eine geschätzte Zielzeit inkl. Pace/km — komplett ohne Claude-Call, reine Arithmetik auf echten Trainingsdaten. Zwei Methoden: (1) `estimateGoalFinishTimeFromEfficiency()` (primär) — VO2max-Modell nach Daniels & Gilbert (1979) + ACSM-Beziehung, liest die aktuelle aerobe Fitness aus Tempo/Puls normaler Läufe, braucht keinen Maximaleinsatz; (2) `estimateGoalFinishTime()` (Fallback) — Riegel-Hochrechnung vom nächstgelegenen echten Lauf/Strava-PR. Voraussetzung: `saveStravaPrsIfPresent()`/`backfillStravaPrs()` erfassen jetzt alle von Strava erkannten Bestzeiten (nicht mehr nur 5k) in `athletes.strava_prs` (JSONB), löst die frühere 5k-spezifische Spalten-Lösung vom selben Tag ab (siehe nächster Punkt).

### ✅ Von Strava selbst ermittelte 5k-Bestzeit als Pace-Referenz-Quelle (implementiert 15.8.2026, noch am selben Tag generalisiert)
Strava berechnet `best_efforts` automatisch aus GPS/Zeit-Daten jeder Laufaktivität; Priorität in `buildCoachSystemPrompt()`: manuelle Profil-PB > Strava-PR > Riegel-Schätzung als letzter Fallback. Ursprünglich nur für 5k gebaut (`strava_best_5k_seconds/_at`), noch am selben Tag für die Ziel-Detailseite (siehe oben) auf alle Standarddistanzen generalisiert (`strava_prs` JSONB) — die alten Spalten bleiben ungenutzt in der DB, nicht gedroppt.

### ✅ Phasen-Fortschritt + Erklärungs-Overlay + datenbasierte Fortschrittsbeschreibung auf der Ziel-Detailseite (implementiert 15.8.2026, drei Nachbesserungen am selben Tag)
Nach dem ersten Aufbau der Ziel-Detailseite (siehe oben) drei Verfeinerungen: (1) die Phasen-Balkengrafik füllt sich anteilig statt nur binär aktiv/inaktiv zu sein (`progressPct` aus `calculateSeasonPhase()`); (2) bereits durchlaufene Phasen werden grün mit gelbem Stern markiert statt grau wie kommende Phasen; (3) Klick auf die Zielzeit-Herleitung öffnet ein Overlay mit laienverständlicher Erklärung der Schätzmethode + Quellenangaben, und `calculatePhaseProgressNarrative()` ersetzt die reine "X% dieser Phase geschafft"-Kalenderanzeige, wo möglich, durch einen Satz aus echten Trainingsdaten (Wochenkilometer-Trend in der Grundlage, Tempo-/Schwellenlauf-Anteil in der Wettkampfvorbereitung, echte Trainingspause+Wiedereinstieg bei Readaptation) — Grund: die reine Kalenderrechnung zeigte bei identischem Wochen-Countdown denselben Fortschritt, unabhängig vom tatsächlichen Training.

### ✅ Wochenplan zeigte eingefrorene, teils erfundene Trainingsphase statt der live berechneten (behoben 16.8.2026)
Der Wochenplan zeigte im Summary-Banner "Phase 1 Woche 7: …", während die neue Ziel-Detailseite (live berechnet, siehe oben) zur selben Zeit "Phase 2 — Grundlagenaufbau" auswies. Ursache: `plan_json.summary` wird von Claude einmalig bei Plan-Generierung frei formuliert und danach unverändert gespeichert — Claude schrieb dabei zusätzlich zum eigentlichen Wochen-Überblick eine eigene Phasen-Einschätzung inkl. einer erfundenen "Woche N"-Zählung hinein (kein Wochenzähler existiert im Code), die mit der Zeit von der live berechneten Phase abweichen konnte. Fix: `WeeklyPlan.tsx` zeigt die Phase jetzt wie die Ziel-Detailseite live über `calculateSeasonPhase()` als eigenes Badge; der `summary`-Prompt (Plan-Generierung **und** Dashboard.tsx's Echtzeit-Konflikt-Anpassung) verbietet Claude seitdem explizit, Phase/Wochenzahl zu nennen.

### ✅ Dynamische Pace-Kalibrierung (implementiert 5.7.2026)
Statt (nur) statischer 5k-Bestzeit berechnet der Coach die aktuelle Z2-Pace aus den letzten echten Läufen. `calculateDynamicZ2Pace()` (`coachContext.ts`) filtert Läufe mit Ø-HF in der Z2-Range (letzte 8 qualifizierende, ab 3 aktiv), distanzgewichteter Pace-Durchschnitt statt einfachem Mittelwert. Fallback auf die bisherige Formel (aus 5k-PB), solange zu wenig qualifizierende Läufe vorliegen. Zielpace/Schwellenpace bleiben unverändert formelbasiert aus der 5k-PB, da sie Zielwerte für ein zukünftiges Event sind, keine Ist-Werte der aktuellen Form.

### ✅ Chat-Kontext Erweiterung (behoben 4.8.2026)
Gewählte Option: mehr Nachrichten statt Zusammenfassung/Segmentierung — `buildCoachContext()` berücksichtigt jetzt die letzten 20 statt 10 Chat-Nachrichten (siehe "Chat lud dauerhaft die ältesten..." oben, selber Commit).

### ✅ Grafik zur Entwicklung der geschätzten Zielzeit (implementiert 19.8.2026)
Die Zielzeit-Schätzung auf der Ziel-Detailseite (siehe oben) war bisher nur eine Momentaufnahme — kein Hinweis darauf, ob sich die Form verbessert. `calculateFinishTimeProgression()` (`coachContext.ts`) rechnet dieselbe Methodenkette (Effizienz-Modell → Distanz-Anker-Fallback) rückwirkend an 8 Zeitpunkten im 14-Tage-Abstand neu (letzte 98 Tage) — jeweils nur mit den Läufen/Strava-PRs, die zum jeweiligen Zeitpunkt bereits vorlagen, damit kein späterer Formfortschritt fälschlich in frühere Punkte durchsickert. `GoalDetail.tsx` zeigt das als Recharts-Linienchart mit invertierter Y-Achse (oben = schneller).

### ✅ Saisonziel-Woche und Review-Einschränkungen hart in der Wochenplan-Generierung abgesichert (behoben 13.9.2026)
Zwei reale Fehlplanungen: (1) Ein Saisonziel konnte trotz korrekt genanntem Datum in der falschen Woche als Renntag landen, weil Claude Wochentag↔Datum selbst verrechnen musste (Vorfall: „Tiroler Firmenlauf" eine Woche zu früh eingetragen). Fix: `checkGoalPlacement()` prüft nach der Generierung deterministisch anhand von `event_date`, ob/an welchem Wochentag ein Ziel in der aktuellen Planwoche steht, plus ein fest berechneter Prompt-Abschnitt, der Claude die Wochentag-Zuordnung von vornherein abnimmt. (2) Im Wochenreview eingetragene körperliche Einschränkungen flossen nur unpriorisiert im Freitext ein und konnten bei der nächsten Plan-Generierung untergehen. Fix: Claude liefert beim Review jetzt explizit ein `constraint`-Feld; gesetzt landet es als eigener `coach_decisions`-Eintrag in derselben Höchste-Priorität-Regel wie automatisch erkannte Verletzungssignale.

### ✅ Intervallstruktur-Erkennung in der Aktivitäts-Analyse ohne brauchbare Rundendaten (implementiert 16.9.2026, Lauf + Rad)
Fehlen Runden oder sind die vorhandenen nur generische geräteseitige Auto-Splits (feste 1km-/Zeit-Laps statt echter Intervall-Runden), UND der Plantag gibt Z4/Z5 vor oder die Aktivität ist manuell als Intervalltraining markiert (neuer Toggle „Intervalltraining?" in `ActivityDetail.tsx`), segmentiert `detectEffortSegments()` den ohnehin vorhandenen Sekundenverlauf (Tempo/Watt + Puls) deterministisch in Belastungs-/Erholungsblöcke — Schwelle und Mindest-Intervalldauer ergeben sich aus der Aktivität selbst statt aus festen Zonen-Grenzen. Ersetzt den ursprünglichen Ansatz, Claude eine rohe Sekundentakt-Liste zum Selbst-Erkennen zu geben — der war in der Praxis zu ungenau (ein echtes 6×1km-Schwellentraining wurde daraus als 5 Blöcke à 7-15 Min statt der tatsächlichen 6 Wiederholungen gelesen). Beim Testen zusätzlich aufgefallen und mitbehoben: der Coach nannte Empfehlungen für einen anderen Plantag als heute fälschlich „heute" — neue Prompt-Regel verlangt jetzt die explizite Wochentag-Nennung.

### ✅ Sportspezifische Periodisierung Rad/Lauf nach Trainingsphilosophie (implementiert 16.9.2026)
Anlass: Vorbereitung auf ein Rad-Event ab Ende Oktober mit Ziel im April (~24-26 Wochen Vorlauf) — der Plan sollte nach validierten sportwissenschaftlichen Prinzipien statt rein freiem Claude-Ermessen laufen. Zwei Lücken geschlossen: (1) `calculateSeasonPhase()` nutzte für jedes A-Ziel dieselben, ursprünglich rein für Laufen geschriebenen Phasentexte ("Sehnen, Gelenke und Laufmuskulatur readaptieren" o.ä.) — bekommt jetzt einen optionalen `sportType`-Parameter, der bei einem Rad-Ziel passende Formulierungen liefert (Grundlage/Aufbau/Wettkampfvorbereitung/Taper). (2) Die eigentliche Zonen-/Intervallverteilung pro Woche war komplett Claudes freiem Ermessen überlassen, ohne kodierte Periodisierungslogik. Neue harte Regel „SPORTSPEZIFISCHE PERIODISIERUNG" in `generatePlan()` (nur wenn Rad oder Laufen das primäre A-Ziel ist) gibt phasenabhängig den passenden Intervalltyp vor (Coggan/Allen-Zonen fürs Rad, Daniels/Pfitzinger fürs Laufen, Seiler-Polarisierung für den 80/20-Zweig), bewusst ohne starre Prozent-Zonen-Vorgabe. Neues optionales Profil-Feld „Ø Std./Woche" pro Sportart steuert zusätzlich `determineTrainingPhilosophy()`: Polarisiert 80/20 ab 8h/Woche (Rad) bzw. 5h/Woche (Lauf), darunter ein effizienzfokussierter Ansatz (Sweet-Spot-Base/Schwellen-fokussiert). Im selben Zug die bisher falsch fixe Taper-Regel ("-30% Woche 13, -50% Woche 14", unpassend für Blöcke ungleich ~14 Wochen) auf eine relative Formulierung zum echten Event-Datum umgestellt.

### ✅ Muskelgruppe-Pill fehlte bei deutsch benannten Hevy-Übungen (behoben 16.9.2026)
`primaryMuscleLabel()` (`ActivityDetail.tsx`) rät die Muskelgruppen-Pille der Übungskarten rein aus dem Übungsnamen über eine Keyword-Liste (Hevy überträgt selbst keine Muskelgruppen-Metadaten) — die Liste enthielt bisher nur englische Keywords. Bei deutsch benannten Übungen wie „Fliegende", „Vorgebeugtes Rudern", „Seitheben", „Einbeiniges Beckenheben", „Trizepsdrücken", „Clamshell" und „Pallof Press" blieb die Pille dadurch leer, während englisch benannte Übungen ("Chin Up", "Bulgarian Split Squat", "Hammer Curl") korrekt funktionierten. Fix: deutsche Keyword-Äquivalente je Wortfamilie ergänzt, spezifische Begriffe mit abweichendem Label (z. B. „enges Bankdrücken" → Trizeps) vor dem generischen Fallback derselben Familie (z. B. „Bankdrücken" → Brust) platziert — analog zur bestehenden Reihenfolge bei den englischen Keywords.

### ✅ Wochenplan: Tages-Keys mit Datum ("Sa 26.9.2026") führten zu leeren Karten und falscher Ziel-Warnung (behoben 20.9.2026)
Folgefehler der Datums-Verbesserung vom 2. Juli: `planJsonWithDates()` zeigt Claude den Plan mit Datum im Key, Claude übernahm das Format in die eigene Plan-Ausgabe. Die UI suchte weiter nach `Mi`/`Do`/… und fand nichts (leere Tageskarten), `checkGoalPlacement()` meldete „Tiroler Firmenlauf steht am Sa 26.9.2026, gehört aber an Sa". Fix: `normalizePlanDayKeys()` (`weeklyPlan.ts`) normalisiert die Keys direkt nach dem Parsen, in `WeeklyPlan.tsx` und in der Konflikt-Anpassung in `Dashboard.tsx`.

### ✅ Lokale Entwicklung: Dev-Login und API-Weiterleitung (implementiert 20.9.2026)
Anlass: Strava leitet nach dem Login immer auf die Live-Adresse um; für Tests auf `localhost` musste bisher der Session-Zustand per Browser-Konsole gesetzt werden. Neu: Button „Dev-Login (ohne Strava)" auf `Home.tsx` (nur bei `import.meta.env.DEV`, `devLoginAs()` in `strava.ts`). Zusätzlich leitet die Dev-Middleware (`vite.config.ts`, `forwardToLive()`) `/api/analyse` und `/api/strava-token` an `peakform-wheat.vercel.app` weiter, wenn lokal `ANTHROPIC_API_KEY`/`STRAVA_CLIENT_SECRET` fehlen. Beides teilt die Live-Datenbank; lokale Claude-Calls laufen über den Live-Zugang.

### ✅ Analysen nach Modellwechsel auf claude-sonnet-5 stillschweigend leer (behoben 2.10.2026)
Seit dem Modellwechsel vom 1.10. wurden keine Analysen mehr gespeichert, ohne Fehlermeldung. Ursache: Sonnet 5 denkt ohne `thinking`-Angabe standardmäßig nach (adaptive thinking) und liefert dann zuerst einen leeren `thinking`-Block; `/api/analyse` las nur `content[0].text` → `undefined` → Antwort `200 {}`, `analyzeActivity()` schrieb `claude_analysis: undefined` (von supabase-js weggelassen). Bei kurzen Prompts (kein Nachdenken) fiel es nicht auf. Fix (`api/analyse.ts` + Dev-Middleware in `vite.config.ts`): `thinking: { type: 'disabled' }` (Verhalten wie vor dem Wechsel, Denken verbraucht kein max_tokens-Budget mehr), Text wird gezielt aus allen `text`-Blöcken gelesen, leere Antwort ergibt `502` statt `200 {}`.

### ✅ Kraft-Workout-Rotation fest per Code statt per Prompt (implementiert 2.10.2026)
Die Rotation I → II → III stand nur im Prompt; Claude begann in der Praxis jede Woche wieder bei Workout I. Bei 2 Kraft-Tagen/Woche wäre Workout III nie drangekommen. Neu: `applyWorkoutRotation()` (`weeklyPlan.ts`) setzt nach jeder Plan-Generierung (WeeklyPlan + Dashboard-Echtzeit-Anpassung) die Kraft-Tage der Reihe nach und setzt die Rotation über Wochengrenzen fort (Basis: letztes geplantes Workout der jüngsten Vorwoche mit Kraft-Tag — bewusst Plan, nicht absolvierte Aktivität). Ergebnis bei 2 Tagen: I,II | III,I | II,III — nie dasselbe Workout direkt hintereinander. Claude legt nur noch fest, an welchen Tagen Kraft stattfindet.

### ✅ Krafttraining-Analyse komplett ohne Lauf-/Rad-Bezüge (behoben 2.10.2026)
Trotz Fix vom 3.7./17.9. enthielten Kraft-Analysen weiter Lauf-Bezüge ("stärkt deine Laufökonomie", "nach deiner Laufpause"). Drei Quellen: `KRAFT_COACH_PROMPT` verlangte selbst eine "Laufsynergie"; die allgemeinen Coaching-Prinzipien waren lauf-spezifisch; der Kontext enthielt Lauf-Historie, ganzen Wochenplan, frühere Lauf-Analysen, Coach-Entscheidungen und Chat. Fix: eigene Kraft-Variante von `buildCoachSystemPrompt()`, Kraft-Kontext nur mit Kraft-eigenen Daten (inkl. nur der noch kommenden Kraft-Tage — sonst empfahl Claude vergangene Tage), `KRAFT_COACH_PROMPT` mit Prioritäten-Abgleich (Volumen ↔ Muskelgruppen-Prioritäten) statt Laufsynergie.

### ✅ Intervall-Analyse: Rundenreste, Ende-Puls und Tempo/Puls-Regel (implementiert 2.10.2026)
Anlass: Schwellenlauf 4×6 Min wurde als "KEIN Schwellenlauf, Z1/Z2" abgewertet, obwohl das Tempo im Ziel lag. Ursachen: (1) Auto-km kurz vor dem manuellen Intervall-Ende zerhackte Intervalle in "5:50 + 0:09"; (2) Runden enthielten kein Tempo; (3) Claude bewertete nach Ø-Puls, der in 6-Min-Intervallen wegen der Puls-Verzögerung systematisch zu niedrig ist. Fix (`activityAnalysis.ts`, `coachPrompt.ts`): `mergeLapFragments()` (Reste < 30 s und < 10 % der Vorrunde an die Vorrunde anhängen), Tempo pro Runde bei Läufen, `lapEndHr()` (Ø der letzten 60 s je Runde ab 2 Min), feste Bewertungsregel in `LAUF_COACH_PROMPT` (Z1/Z2 Puls, Z4/Z5 Tempo + Ende-HF, Z3 beides, RPE entscheidet bei Widerspruch, Tempo ok + Puls nie im Ziel = Kalibrierungshinweis statt Vorwurf). Nur der Analyse-Prompt ist betroffen, Strava-Daten und Rundentabelle bleiben unverändert.
Offener Nebenbefund: Muffs Profil hat eine Ruhe-HF von 80 — ungewöhnlich hoch, verschiebt alle Karvonen-Zonen nach oben; mit Muff prüfen.

### ✅ Wochenplan zeigte nach einem vergangenen Rennen dauerhaft Taper (behoben 31.10.2026)
Nach Amsterdam 8K (17.10.) blieb das Rennen als aktives A-Ziel stehen; alle "nächstes A-Ziel"-Abfragen nahmen das früheste Datum und damit das vergangene Ziel → Phase Taper statt Rad-Grundlage für Mallorca 312. Fix: Abfragen filtern `event_date >= heute`; zusätzlich `deactivatePastGoals()` (`src/lib/goals.ts`) beim App-Start.

### ✅ Vergangene Ziele: Archiv + Rückblick mit Coach-Fazit (implementiert 31.10.2026)
Zugeklappter Bereich "Vergangene Ziele" in Goals.tsx; GoalDetail.tsx zeigt für vergangene Ziele `GoalRecap.tsx`: Rennergebnis (Aktivität automatisch oder manuell gewählt), Prognose vs. Realität (Laufen, für die echte Distanz), Vorbereitung der letzten 12 Wochen inkl. Plantreue, Zielzeit-Kurve mit Rennzeit als gelbem Punkt, eigener Text "Wie lief's für dich?" und gespeichertes Coach-Fazit. Fazit bewusst ohne Ausblick auf kommende Ziele/andere Sportarten (Nutzerwunsch).

### ✅ Oura-Ring-Anbindung (implementiert 31.10.2026)
OAuth wie Strava (`/api/oura`, `src/lib/oura.ts`), tägliche Werte in `oura_daily` (Readiness, Schlaf, HRV, niedrigster Puls, Temperatur), Sync beim App-Start (erst 60 Tage, dann immer die letzten 14). Coach-Kontext `[ERHOLUNG (OURA-RING)]` (7 Nächte + 28-Tage-Normalwert), Analyse sieht die Nacht davor. Ruhepuls automatisch = Ø niedrigster Nachtpuls 14 Nächte (Nutzerentscheidung). Morgen-Hinweise in Dashboard + Wochenplan: Readiness < 60 bei harter Einheit → "Heute locker machen" (Z2, gleiche Dauer); Temperatur ≥ +0,7 °C → "Krank melden?" (Schwellen bewusst zurückhaltend). Für die Oura-App-Registrierung statische Seiten `/datenschutz.html` + `/nutzungsbedingungen.html`. Erster echter Sync: 40 Nächte ab 1.9.2026, Lücken = Ring nicht getragen.

### 🟢 Oura: Morgen-Push mit Erholungs-Hinweis + Sync per Cron
Oura-Sync an den 07:00-Cron (`send-daily-reminder`) hängen und bei niedriger Readiness die Push-Erinnerung entsprechend formulieren. Bewusst zurückgestellt: Push ist beim Nutzer aktuell deaktiviert, ohne Push bringt der Server-Sync nichts (die App holt beim Öffnen ohnehin ab).

### 🟡 Validiertes Regelwerk für Radtraining (in Planung, Stand 20.9.2026, noch kein Code)
Ziel: Plan-Struktur (Blöcke, Belastungssteigerung, Einheitentypen, Taper) kommt aus festem, belegtem Regelwerk im Code; Claude wählt/erklärt nur innerhalb der Grenzen (Vorbild TrainerRoad/Runna). Erstes Anwendungsbeispiel: Mallorca 312 am 24.4.2027 (~31 Wochen, FTP 205 W, Winter ca. 6 h/Woche indoor, ab März outdoor mit mehr Stunden). Recherche (Studien, Coggan/Seiler/Rønnestad/Bosquet, Praxis inkl. TrainerRoad, rennrad-news.de, speed-ville.de) abgeschlossen; Ergebnis: `docs/regelliste_rad_v1.md` mit drei Klassen (FEST/LEITPLANKEN/BEWUSST KEINE REGEL) und Evidenz-Noten. Wichtige Befunde: die 8-h/Woche-Grenze in `determineTrainingPhilosophy()` ist nicht belegt (Faustregel); `calculateSeasonPhase()` kennt nur die letzten 14 Wochen vor dem Event (für 31 Wochen zu grob); Taper-Regel (2 Wochen, −41–60 % Volumen, Intensität gleich) ist belegt (Bosquet 2007). Geplant zusätzlich: Indoor/Outdoor-Funktion für Radeinheiten (Strava liefert `VirtualRide` vs. `Ride`, im Code bisher gleich behandelt). Offene Entscheidungen: Märzstunden, FTP getestet/geschätzt, Blocklängen 12/10/7/2, Indoor-Obergrenze 2/2,5 h. **Stand 24.10.2026 — Schritt 1+2 umgesetzt:** Watt-Vorgaben pro Rad-Einheit aus FTP (per Code) + Indoor/Outdoor (`src/lib/cyclingPower.ts`), Indoor-Obergrenze auf 3 h festgelegt, FTP auf 210 W (geschätzt, Zwift-Test steht aus). Schritt 3 (fester Wochenaufbau: lange Ausfahrt, 1–2 harte Einheiten, Minuten-Budget aus Wochenstunden) ebenfalls umgesetzt, Schritt 4 (Blockplan mit Stufen + Entlastungswochen, datengetrieben) ebenfalls. Rad ohne Wattmessung (Vorgaben über Puls + Gefühl) umgesetzt. Indoor/Outdoor pro Rad-Tag manuell umschaltbar (Lange-Drücken-Menü; Inhalt bleibt gleich, nach Indoor auf max. 180 Min gekürzt). FTP-Test im Blockplan eingeplant (13.12.2026: Rampentest in den Entlastungswochen 29/21/13/9/5 Wochen vor dem Event, nur mit Wattmessung). Ideen für später: Fitness-/Wellness-Daten aus Intervals.icu (API), Plan als strukturierte Workouts nach Intervals.icu/Garmin schreiben.

### 🟢 Langzeit-Trainingshistorie
Aktuell nur 4-8 Wochen Kontext. Monatliche Zusammenfassungen automatisch generieren und als Langzeitgedächtnis speichern.
Aufwand: Mittel

---

## 3. UX & Mobile

### 🟡 Admin-Panel für Feature-Flags
Einfacher passwortgeschützter Screen in der App um User und Feature-Flags zu verwalten statt manuell in Supabase. Sinnvoll ab 3-4 Usern.
Aufwand: Mittel

### 🟢 Leistungsentwicklung Dashboard
Eigener Screen mit Langzeit-Trends: FTP-Verlauf, 5k Bestzeit-Entwicklung, wöchentliches Volumen (km + TSS), Verhältnis Laufen/Rad/Kraft.
Aufwand: Mittel

### 🟢 Dark/Light Mode Toggle
App ist aktuell nur Dark Mode.
Aufwand: Mittel

### 🟢 Offline-Modus
Gecachte Daten (letzter Plan, letzte Aktivitäten) ohne Internetverbindung anzeigen.
Aufwand: Mittel

---

## 4. Statistik & Automatisierung

### 🟡 Statistik-Screen: Grafische Trainingsübersicht
Eigener Screen (neuer Tab oder von Dashboard erreichbar) mit wöchentlichen Trainingsdaten pro Sportart — letzte 8 Wochen als Recharts-Diagramme.

Laufen: wöchentliche km (Balkendiagramm), Pace-Trend, Gesamtzeit, HF-Zonen-Verteilung (Z1–Z5 als Stacked Bar).
Radfahren: wöchentliche km + Höhenmeter, TSS-Verlauf, NP-Trend, Gesamtzeit.
Krafttraining: Anzahl Einheiten pro Woche, Gesamtzeit, Workout I/II/III Verteilung.
Gesamt: Trainingszeit aller Sportarten gestapelt, Verhältnis Laufen/Rad/Kraft über Zeit.

Datenquelle: activities Tabelle in Supabase — alle Daten bereits vorhanden, nur Aggregierung und Darstellung fehlt.
Aufwand: Mittel

### 🟡 Automatische Wochenzusammenfassung durch Coach
Nach Wochenabschluss (Montag der neuen Woche) generiert der Coach automatisch einen kurzen Kommentar zu den Statistiken — ohne manuellen Trigger.

Ablauf: Strava-Sync erkennt neue Woche → Claude-Call mit Wochendaten → Kurzkommentar (max 150 Tokens) in Supabase → erscheint im Statistik-Screen oder Dashboard.
Unterschied zum Review: kein Freitext-Input, rein datengetrieben, kein neuer Plan.
Aufwand: Klein bis Mittel

### 🟡 Halbautomatische Wochenplan-Erstellung
Vollautomatisch bewusst nicht umgesetzt — Coach braucht subjektives Feedback für gute Planung.

Halbautomatischer Flow: User öffnet App (eigenständig, kein automatischer Trigger) → sieht Wochen-Statistik + Coach-Kurzkommentar → füllt kurz Freitext aus → tippt "Plan generieren".
Voraussetzung: Statistik-Screen. (Push-Notification-Trigger entfernt, siehe unten)
Aufwand: Klein (wenn Statistik-Screen vorhanden)

---

### ✅ Roast Me (implementiert 3.7.2026 — finale Form nach mehreren Iterationen)
Ursprüngliche Idee (Spaß-Modus, 3 Presets: Sarkastisch/Roast/Sexy) wurde gebaut, getestet und dann bewusst vereinfacht: EIN Modus "Roast Me" statt drei — bitterböser, South-Park-artiger Ton, sportart-spezifische Zahlen (Pace/HF beim Laufen, Watt/Trittfrequenz beim Rad, Gewicht/Wiederholungen/Muskelgruppen bei Kraft), personalisiert mit Namen. Einzelner Flammen-Button (🔥 Roast Me 🔥, orange→rot-Gradient) unterhalb der ernsten KI-Analyse, Ergebnis-Card im Flammen-Look, Auto-Scroll zum Ergebnis nach Generierung.

Wichtige Architektur-Entscheidung (wie ursprünglich geplant): komplett isoliert von buildCoachContext()/coach_decisions — rein ephemer im React-State, kein Einfluss auf zukünftige ernsthafte Coaching-Entscheidungen.

Iterationsverlauf (zur Nachvollziehbarkeit): Sexy-Modus wurde in mehreren Schritten deutlicher/zweideutiger gemacht, dann zusammen mit Sarkastisch komplett gestrichen zugunsten des einen fokussierten Roast-Modus — einfacher, konsistenter, weniger Entscheidungsparalyse beim Nutzen.

Kosten: pro Roast ein zusätzlicher Sonnet-Call (~$0.01), vernachlässigbar.

### ✅ Erkenntnisse aus Aktivitätsbewertung wirken jetzt auf den bestehenden Wochenplan (behoben 2.7.2026 Abend, Commit ec362aa)
War: Coach-Erkenntnisse (z.B. Erholungsempfehlung) landeten zwar in coach_decisions, veränderten aber den laufenden Wochenplan nicht automatisch/sichtbar — erst beim nächsten manuellen "Plan generieren"/"Wochenreview".

Fix — zwei Lücken im bereits bestehenden Echtzeit-Alert-Mechanismus (Kapitel 18.3) geschlossen:
1. "Plan anpassen" gab bisher nur Claude-Freitext ins Modal aus, ohne Persistierung. Fordert jetzt strukturiertes Plan-JSON an (gleiches Format wie generatePlan()), speichert als neue weekly_plans-Version (INSERT, version++, change_reason) + coach_decisions-Eintrag (plan_adjusted). Modal zeigt "Plan aktualisiert ✓" mit Link zum Wochenplan.
2. Der Konflikt-Check-Claude-Call lud bisher nur die neueste Strava-Aktivität. Lädt jetzt zusätzlich recovery_required-Einträge der letzten 48h — Gate-Bedingung erweitert von plan && latestAct auf plan && (latestAct || hasRecovery), Alert kann jetzt auch ohne neue Strava-Aktivität ausgelöst werden.

Lösungsrichtung wie vorab entschieden: sichtbarer Hinweis + bewusste Bestätigung (kein stiller Auto-Umbau) — Amber-Banner mit "Plan anpassen"-Button, User bestätigt aktiv, neue Version wird nachvollziehbar in der Historie gespeichert.

Noch zu verifizieren: voller Live-Flow gegen echte Supabase-Daten/Strava-Sync wurde noch nicht getestet (lief nicht gegen echten Account während der Implementierung).

## 5. Daten & Integrationen

### 💡 Wetterintegration
Wetterdaten (Temperatur, Wind, Regen) in Aktivitätsanalyse einbeziehen. "HF war heute höher als sonst" könnte an 28°C liegen, nicht an Übertraining. Open-Meteo API (kostenlos).
Aufwand: Klein

### 💡 Apple Health / Garmin Connect
**Teilweise erledigt über den Oura-Ring (31.10.2026)** — HRV/Schlaf/Readiness kommen jetzt von Oura, siehe Abschnitt 2. Apple Health/Garmin nur noch relevant, falls ohne Oura gewünscht.
HRV und Schlafqualität als Erholungs-Indikatoren. Coach könnte "schlechte Nacht + hohe HRV-Abweichung = heute locker trainieren" automatisch erkennen.
Aufwand: Groß

### 💡 Strava-Segmente
Bestzeiten auf häufig gefahrenen Segmenten tracken — zeigt Leistungsentwicklung auf bekannten Strecken.
Aufwand: Mittel

### 💡 Ernährungsempfehlungen
Coach gibt Empfehlungen basierend auf Trainingsbelastung (z.B. Carb-Loading vor hartem Training). Datenbasis (Gewicht, Ziele) bereits vorhanden.
Aufwand: Klein (nur Prompt-Erweiterung)

---

## 6. Soziale Features

### 💡 Geteilte Ziele / Challenges
Zwei User können dasselbe Event als Ziel setzen und gegenseitig Trainingsfortschritt sehen.
Aufwand: Mittel bis Groß

### 💡 Coach-Modus
Ein User (Markus) sieht die Daten aller seiner Athleten — Coach-Dashboard mit Übersicht über alle aktiven User. Sinnvoll ab 5+ Athleten.
Aufwand: Groß (komplett neues Rollenkonzept)

### 💡 Tenniscoach / Schwimmcoach
Weitere Spezialcoaches wenn entsprechende Sportarten hinzugefügt werden. Tennis bereits im Gespräch.
Aufwand: Klein (nur neuer Prompt, Coach-Routing erweitern)

---

## 7. Technische Schulden

### 💡 mondayOf() in Dashboard.tsx nutzt weiterhin toISOString().slice(0,10)
Entdeckt als Nebenbefund beim Dashboard-Alert-Datumsfix (4.7.2026). Dritte Stelle mit demselben UTC-Slice-Bug-Typ wie der ursprüngliche Wochengrenzen-Bug (30.6.) — betrifft hier nur den week_start-String für den Session-Gate-Key des Echtzeit-Alerts, nicht die Plan-Zuordnung selbst. Aktuell kein bekannter sichtbarer Fehler, aber latentes Risiko bei Aktivitäten nahe der lokalen Mitternachtsgrenze. Sollte bei Gelegenheit auf getISOMonday()/toLocalDateString() (dateUtils.ts) vereinheitlicht werden, analog zu den bereits behobenen Stellen.
Aufwand: Klein


### ✅ Wochengrenzen-Bug (behoben 30.6.2026)
ISO 8601 Wochenstart (Montag) implementiert via dateUtils.ts. Supabase-Migration: alle week_start Sonntage um +1 Tag korrigiert. Fallback-Query in WeeklyPlan.tsx bis Ende Juli 2026 aktiv.

### 🟡 Error Handling
Fehlgeschlagene Claude-Calls, Strava-API-Fehler und Supabase-Fehler nur in Console geloggt. User sieht bei Fehlern nichts. Toast-Notifications für häufige Fehlertypen.
Aufwand: Klein

### 🟢 Unit Tests
Tests für kritische Funktionen: matchActivityToDay(), buildCoachContext(), calculateHRZones(), Constraint-Validierung.
Aufwand: Mittel

### 💡 iOS Safari Service-Worker-Cache-Verzögerung (breiteres Muster)
Ursprünglich nur beim Splash-Screen beobachtet (PWA am Homescreen zeigte alten Code), inzwischen auch bei normalen Bugfixes reproduziert: Activity-ID-Mismatch-Fix funktionierte sofort am Desktop, auf iPhone Safari (auch als reiner Browser-Link, nicht nur PWA) erst nach manuellem "Verlauf und Websitedaten löschen". Ursache: iOS Service Worker Cache hält alte JS-Bundles länger vor als Desktop-Browser.
Teilfix 1.7.2026: skipWaiting/clientsClaim/cleanupOutdatedCaches in vite-plugin-pwa ergänzt + manueller Update-Check beim App-Start — reduziert die Verzögerung, eliminiert sie aber laut Erfahrungswerten nicht vollständig (iOS bleibt eigenwillig).
Workaround falls ein Fix nach Deploy nicht ankommt: Safari-Cache manuell leeren.
Aufwand: Mittel — laufend beobachten, niedrige Priorität solange der Workaround zuverlässig funktioniert.

### 🟢 TypeScript Strict Mode
Strict Mode aktivieren und alle Type-Errors beheben.
Aufwand: Mittel

---

## Priorisierungs-Matrix

| Feature | Nutzen | Aufwand | Priorität |
|---|---|---|---|
| ✅ Wochengrenzen-Bug | Behoben | — | 30.6.2026 |
| ✅ Kraftcoach Lauf-Begriffe | Behoben | — | 3.7.2026 |
| ✅ Dashboard-Alert veraltete Warnungen | Behoben | — | 3.7.2026 |
| ✅ Icon-Größe Aktivitätsliste | Behoben | — | 3.7.2026 |
| ✅ Wochen-Kennzahlen-Leiste | Umgesetzt | — | 3.7.2026 |
| ✅ Roast Me | Umgesetzt | — | 3.7.2026 |
| ✅ Extra-Status Ruhetage | Umgesetzt | — | 4.7.2026 |
| ✅ SPORT_DISPLAY.other Fallback | Behoben | — | 4.7.2026 |
| ✅ Dashboard-Alert falscher Wochentag | Behoben | — | 4.7.2026 |
| 💡 mondayOf() UTC-Slice-Risiko | Niedrig | Klein | 💡 Beobachten |
| ✅ Pagination | Umgesetzt | — | 4.7.2026 |
| ✅ iOS Auto-Zoom Feedback-Feld | Behoben | — | 4.7.2026 |
| ✅ Coach-Stile überarbeitet | Umgesetzt | — | 5.7.2026 |
| ✅ Wochenreview/Plan-Generierung entkoppelt | Umgesetzt | — | 6.7.2026 |
| ✅ Wochenreview-Ergebnis-Karte | Umgesetzt | — | 6.7.2026 |
| ✅ Plan generieren für Altwochen entfernt | Behoben | — | 8.7.2026 |
| ✅ Uhrzeit/Tageszeit-Halluzination | Behoben | — | 8.7.2026 |
| ✅ Datenintegritäts-Vorfall korrigiert | Behoben | — | 8.7.2026 |
| 🐛 Kraft-Workout-Label-Validierung | Mittel | Klein | Offen |
| ✅ recovery_checked Cache-Fix | Behoben | — | 8.7.2026 |
| ✅ Manuelles Verschieben von Trainingstagen | Umgesetzt | — | 4.7.2026 |
| ✅ Roast Me Freischalt-Logik | Umgesetzt | — | 5.7.2026 |
| ✅ Push Notifications | Umgesetzt | — | 20.7.2026 |
| ✅ OAuth CSRF-Schutz | Behoben | — | 1.7.2026 |
| ✅ Multi-User Session-Restore | Behoben | — | 1.7.2026 |
| Supabase Auth (vollständiger Datenschutz) | Sicherheit | Mittel | 🟡 Vor öffentlichem Onboarding |
| ✅ Mid-Week Check-in | Behoben | — | 2.7.2026 |
| ✅ Dynamische Pace-Kalibrierung | Umgesetzt | — | 5.7.2026 |
| ✅ Onboarding-Flow | Behoben | — | 1.7.2026 |
| ✅ Automatische Aktivitäts-Analyse | Behoben | — | 3.7.2026 |
| ✅ Activity-ID-Mismatch (Plan→Detail) | Behoben | — | 2.7.2026 |
| ✅ Datums-Bug Coach-Analysen (3 Fundstellen) | Behoben | — | 2.7.2026 |
| Body Check-in | — | — | ❌ Entfernt |
| Error Handling | Mittel | Klein | 🟡 Bald |
| Statistik-Screen | Hoch | Mittel | 🟡 Bald |
| Automatische Wochenzusammenfassung | Mittel | Mittel | 🟡 Bald |
| Halbautomatischer Wochenplan | Mittel | Klein | 🟡 Nach Push+Statistik |
| CTL/ATL/TSB Kurve | Mittel | Mittel | 🟢 Später |
| Leistungsentwicklung Dashboard | Mittel | Mittel | 🟢 Später |
| Strava-Bestzeiten Import | Mittel | Klein | 🟢 Später |
| Wetterintegration | Mittel | Klein | 💡 Evaluieren |
| Coach-Modus | Hoch | Groß | 💡 Zukunft |
| iOS Safari Service-Worker-Cache | Niedrig | Mittel | 💡 Laufend beobachten |
| Apple Health / Garmin | Hoch | Groß | 💡 Zukunft |
| ✅ "Zurück"-Button ActivityDetail (Hard-Redirect) | Behoben | — | 12.7.2026 |
| ✅ Coach-Empfehlung in Wochenplan übernehmen | Umgesetzt | — | 29.7.2026 |
| ✅ Zielzeit-Progressions-Grafik | Umgesetzt | — | 19.8.2026 |
| ✅ Saisonziel-Woche/Review-Einschränkungen hart abgesichert | Behoben | — | 13.9.2026 |
| ✅ Intervallstruktur-Erkennung ohne Rundendaten | Umgesetzt | — | 16.9.2026 |
| ✅ Sportspezifische Periodisierung Rad/Lauf | Umgesetzt | — | 16.9.2026 |
| ✅ Wochenplan-Tages-Keys mit Datum normalisiert | Behoben | — | 20.9.2026 |
| ✅ Dev-Login + API-Weiterleitung lokal | Umgesetzt | — | 20.9.2026 |
| 🟡 Validiertes Regelwerk Radtraining (Regelliste v1) | In Planung | Groß | 20.9.2026 |
