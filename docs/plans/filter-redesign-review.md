# CareerTrack · Konsistenzprüfung der Filterkonzeption

Die Prüfung vergleicht die acht Entscheidungsrunden mit dem aktuellen Code, den Tests, den Architekturentscheidungen und dem ausgewählten Prototyp. Die [Produktspezifikation](filter-redesign.md) beschreibt das Ziel. Die folgenden Befunde sind keine Testergebnisse einer bereits implementierten Lösung.

## Aufgelöste Widersprüche

| Befund | Konsequenz für die Spezifikation |
|---|---|
| Q29 sah eine Erfolgsmeldung ohne Rückgängig vor. [JobBoard](../../src/components/JobBoard.tsx) und der [Tabellentest](../../e2e/job-table-view.spec.ts) unterstützen bereits die Rückkehr aus einer gefilterten Auswahl. | Q50D hat Vorrang. Animation und Bestätigung ergänzen die bestehende Aktion. Der Gegenwechsel bleibt ein eigenes Ereignis. Eine echte Stornierung gehört in eine spätere Architekturentscheidung. |
| Q8 nennt vier Standardtabs. Q53 ordnet die Wiedervorlage Release 3 zu. | In R1 erscheinen Alle, Aktiv und Interviews. Nachfassen kommt in R3 hinzu. Persönliche Anordnungen bleiben erhalten. |
| Q17 verlangt Verwerfen beim Schließen, Q26 das Behalten beim Tabwechsel. | Der mobile Dialog bearbeitet eine Arbeitskopie. Erst die Bestätigung ändert den Sitzungsentwurf. Dieser überlebt den Tabwechsel. |
| Q24 erlaubt das Ändern eingebauter Regeln. Q15–16 erlauben dauerhaftes Speichern. | Eingebaute Definitionen bleiben erhalten. Dauerhaft personalisieren lässt sich eine Kopie als eigene Ansicht. |
| Q39 trennt persönliche Einstellungen und lokale Suche. Der [Board-Schlüssel](../../src/components/JobBoard.tsx) ist bisher kontenübergreifend. | Den alten, keinem Konto zuordenbaren Zustand verwerfen. Lokale Daten nach Konto und Seite trennen. Nur ausdrücklich gespeicherte Regeln synchronisieren. |
| Q38 benötigt historische Angaben im Board. Der [Netzwerktest](../../e2e/network-fetches.spec.ts) verlangt beim Boardstart keinen vollständigen Event Log. | Beim normalen Start keinen vollständigen Verlauf laden. Bei Bedarf gezielte Historie abrufen. Für Nachfassen ab R3 reicht der letzte relevante Eintritt pro Bewerbung. Die aktive Datumsregel kann weitere Ereignisse benötigen. |
| Q52 fordert Ergebnisse unter 300 ms. [JobBoard](../../src/components/JobBoard.tsx) wartet bereits 300 ms vor dem Filtern. | Die Messung schließt die Wartezeit ein. Lokale Suche früher ausführen, reine Eingaben lösen bei vollständigen Daten keine Abfragen aus. |
| Der Filter für Aktualisiert liest lastUpdated. [Sortierung](../../src/lib/date.ts) und [Anzeige](../../src/lib/jobBoardView.ts) bevorzugen updatedAt. | Für den Kalendertag denselben gültigen Zeitstempel in lokaler Zeit verwenden, ersatzweise lastUpdated. |
| Q48 erlaubt mehrere Einreichungen. [ADR-0001](../adr/0001-application-event-log.md) unterscheidet Ereignisse, Bewerbungen und Kohorten. | Zeitraumtreffer prüfen jeden Vorgang. Eine Bewerbung erscheint im Board einmal, die Aktivität zählt jeden Vorgang, die Kohorte verwendet den ersten passenden Vorgang im Zeitraum. |
| Q49 schließt Altdaten ein. Die [Rückbefüllung](../../migrations/add_application_events.sql) enthält teilweise kein Eintrittsereignis für den heutigen Status. | Vorhandene Schätzungen markieren. Ohne belegbaren Eintritt bleibt die Dauer unbekannt. Keine Ableitung aus einer Notizänderung. |
| Q34 ermöglicht weitreichende Filter. Q35 schützt Kennzahlen vor nachträglicher Auswahl nach Erfolg. | Aktueller Status beeinflusst nur die Momentaufnahme. Ergebnisabhängige Merkmale ändern keine Erfolgsquoten. Den tatsächlichen Geltungsbereich pro Kennzahl anzeigen. |
| Q28 zählt Bewerbungen. Der [CSV-Export](../../src/lib/csvExport.ts) kann mehrere Zeilen je Bewerbung erzeugen. | Die Vorschau zählt eindeutige Bewerbungen. Interviewzeilen bleiben erhalten. Die Anzahl der Datenzeilen darf höher liegen. |
| Q32–33 erweitern den [Tagesplan](../../src/components/ScheduleView.tsx). Routine und Fokus beziehen sich auf heute. | Die Wochenansicht zeigt Termine und Wiedervorlagen. Navigation verändert weder den laufenden Timer noch den heutigen Fortschritt. |
| Im Prototyp sind Ansichten flüchtig, Berlin ist angeheftet und die Geräteleiste ist sichtbar. | Die gewählte Gestaltung ist verbindlich. Beispieldaten, Variantenwechsel und flüchtige Speicherung sind ausschließlich Demonstrationshilfen. |

## Ergänzende Entscheidungen

Alle acht Ergänzungen wurden in Q54–61 bestätigt und in die Produktspezifikation übernommen.

| ID | Fall | Regel und Prüfkriterium |
|---|---|---|
| Q54 | Rückgängig führt zurück zu Beworben | Die unmittelbare Rückgängig-Aktion stellt die vorige Wiedervorlage einschließlich Deaktivierung wieder her. Ein regulärer Wiedereintritt startet eine neue Frist. Die Ereignisse bleiben vollständig erhalten. |
| Q55 | Änderung der persönlichen Frist | Den bei Eintritt geltenden Abstand für laufende Fristen beibehalten. Die neue Einstellung gilt ab dem nächsten regulären Eintritt. Der Startwert beträgt 14 Tage. |
| Q56 | Zurücksetzen innerhalb eines Tabs | Die Filter des aktiven Tabs wiederherstellen und die temporäre Suche löschen. Sortierung und Darstellung bleiben unverändert. „Verwerfen“ stellt auch diese wieder her. „Alle“ bietet den ungefilterten Ausgangspunkt. |
| Q57 | Ansicht aus einer Kennzahl speichern | Regel, Zeitraum und Kennzahlbezug speichern. Beim Öffnen neu auswerten. Für eine unveränderliche Momentaufnahme den Export verwenden. |
| Q58 | Wechsel zur Zielseite oder ungültiger Link | Expliziter gültiger Link vor Sitzung vor Standard vor Alle. Eine Übernahme öffnet einen getrennten temporären Kontext. Bestehende Zielentwürfe bleiben erhalten. Bei ungültigem Link neutral informieren und auf die eigene Standardansicht zurückfallen. |
| Q59 | Interviewkriterien über mehrere Runden | „Nächstes Interview“ bezieht sich auf den frühesten anstehenden Termin. Ein zusätzliches Statuskriterium für diesen Termin muss dieselbe Runde treffen. Ohne Terminregel genügt eine passende Runde. Die Gesamtzahl zählt alle Runden. |
| Q60 | Bewerbungsdatum und Rundenzahl in der Statistik | Bewerbungsdatum grenzt in der Aktivität Bewerbungen mit mindestens einer passenden Einreichung ein. Für Kohorten zählt die Schnittmenge aus Einreichungsfenster und Auswertungszeitraum. Rundenzahl nur in Detailauswahlen anbieten. Beide Regeln neben betroffenen Kennzahlen erklären. |
| Q61 | Vergleichszeiträume | Vorperiode unmittelbar davor mit gleich vielen lokalen Kalendertagen. Bei ungleichen Zeiträumen beide Längen zeigen. Bei Basis null keine prozentuale Veränderung. Quoten in Prozentpunkten vergleichen, Reifezeit der Kohorten angeben. |
