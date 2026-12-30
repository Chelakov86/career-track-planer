# Filterprüfung für R1 (#155)

Gemessen am 30.12.2026 auf macOS 27.3.1 (arm64) mit Chromium 145.0.7632.6 im Headless-Modus. Desktop nutzt 1280 × 720 CSS-Pixel, die Pixel-5-Emulation 393 × 727. Die Emulation läuft auf demselben Rechner ohne CPU-Drosselung. Die Werte beschreiben den lokalen Vite-Produktionsbuild mit simuliertem Backend.

## Messwerte in Millisekunden

| Startprofil | Menü p95 | Regel p95 | Suche p95 | Ansichtswechsel p95 | Kaltstart | Historie |
|---|---:|---:|---:|---:|---:|---:|
| Desktop, Board | 44,6 | 35,0 | 17,2 | 27,2 | 525,8 | 228,0 |
| Desktop, Tabelle | 11,4 | 15,7 | 28,7 | 77,1 | 313,4 | 216,1 |
| Pixel 5, Board | 17,7 | 17,8 | 38,3 | 15,5 | 358,7 | 293,2 |
| Pixel 5, Liste | 25,3 | 18,8 | 15,6 | 19,2 | 271,9 | 257,7 |

Die Grenzen liegen bei 100 ms für Menü und Regel, 300 ms für die Suche und 200 ms für den Ansichtswechsel. Während der lokalen Filterung gab es in allen vier Fällen **0 Fetch- oder XHR-Anfragen**.

## Verfahren

- [Playwright-Test](../e2e/boardPerformance.spec.ts) mit 1.000 fiktiven Bewerbungen in sechs Status, 600 Interviewterminen, teilweise fehlenden Angaben und 10.000 Ereignissen. Die Firmen sind bereits zugeordnet, damit die Reparatur fehlender Zuordnungen die Messung nicht beeinflusst.
- Der Test begrenzt jede Antwort auf 500 Einträge. Beim Start prüft er je zwei Seiten Bewerbungen und Termine sowie null Historienabrufe. Die Regel „Tage im Status ≥ 0“ lädt 20 Seiten nach. Erst die letzten beiden enthalten für jede Bewerbung den aktuellen Status. Alle 1.000 müssen danach die Regel erfüllen.
- Kaltstart und Nachladen sind Einzelmessungen einschließlich Playwright-Steuerung bis zur vollständigen Trefferzahl. Beim Nachladen ist mobil auch die Bestätigung enthalten. Die Zeiten erlauben keine Aussage über die Latenz des Live-Backends.
- Nach vier Aufwärmrunden folgen je 30 Messungen pro Aktion und Profil. p95 ist der 29. sortierte Wert. Die Zeit läuft ab dem programmgesteuerten Klick oder Eingabeereignis bis zum ersten geprüften Frame mit dem erwarteten DOM-Zustand (requestAnimationFrame und anschließender Timer). Das ist eine Näherung für die sichtbare Aktualisierung.
- Das Menü muss den Fokus übernehmen, der Schnellfilter „Aktiv“ muss 667 Treffer liefern und die Suche nach „Company 996“ genau eine dargestellte Bewerbung der zweiten Seite. Zwischen Regel und Suche wird die Auswahl zurückgesetzt.
- Nach dem Leeren der Suche misst der Test den Wechsel vom Startprofil zur jeweils anderen Darstellung, bis die erste Karte oder Zeile ein Layoutrechteck hat. Der Rückwechsel stellt das Startprofil wieder her. Jede Richtung hat eine eigene Messreihe.

## Lokal wiederholen

Im Projektverzeichnis in einem Terminal den Build mit Testkonfiguration starten. Das separate Ausgabeverzeichnis hält die Testkonfiguration aus dem regulären Build heraus.

```sh
VITE_SUPABASE_URL=https://netbudget.supabase.co VITE_SUPABASE_ANON_KEY=test-anon-key npm run build -- --outDir /tmp/ct155-dist
npx vite preview --outDir /tmp/ct155-dist --host localhost --port 4175 --strictPort
```

In einem zweiten Terminal das im Projekt verwendete Tailwind-Skript zwischenspeichern und den Test seriell ausführen. Wie bei den übrigen Playwright-Projekten muss die lokale Auth-Datei aus dem Setup vorhanden sein. Die Testseite nutzt eine eigene simulierte Sitzung.

```sh
curl -fsSL https://cdn.tailwindcss.com -o /tmp/ct155-tailwind.js
TEST_TAILWIND_PATH=/tmp/ct155-tailwind.js BOARD_BENCH_URL=http://localhost:4175 npx playwright test e2e/boardPerformance.spec.ts --project=chromium --project=mobile --workers=1 --no-deps --reporter=line
```
