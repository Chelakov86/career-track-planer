# CareerTrack · Produktspezifikation für Filter und Ansichten

**Produktspezifikation 1.0 · Entscheidungsstand Q1–Q61**

**Geltungsbereich** — Bewerbungen mit Board und Tabelle beziehungsweise mobiler Liste, Timeline, Tagesplan und Statistik. Die Integrationsverwaltung bleibt unverändert.

Nutzer sollen Bewerbungen mit wenigen Schritten finden, wiederkehrende Auswahlen geräteübergreifend verwenden und erkennen, welche Daten jede Kennzahl erklärt. Auf allen vier Seiten gelten dieselben Bedienmuster. Jede Seite behält ihren eigenen fachlichen Kontext.

Die [Konsistenzprüfung](filter-redesign-review.md) dokumentiert die Abweichungen vom Ist-Zustand und die ergänzenden Entscheidungen. Alle acht ergänzenden Regeln sind durch Q54–61 bestätigt. Die Begriffe folgen dem [Projektglossar](../../CONTEXT.md).

### Lesebeispiel

Eine Person wählt „Nachfassen“, grenzt auf Berlin ein, sortiert die ältesten Bewerbungen zuerst und speichert die Auswahl als Tabelle. Beim Öffnen auf dem Smartphone erscheint die entsprechende Liste. Eine vorübergehende Einschränkung auf eine Firma bleibt auf diesem Gerät. Die Timeline kann die kompatiblen Regeln ausdrücklich übernehmen. Die Statistik erklärt, welche Eingrenzungen für ihre Quoten gelten.

## 1. So funktioniert die Auswahl

**Q1–5, Q8, Q12–14, Q17–22, Q24, Q29, Q50**

Auf beiden Geräten gilt Variante A mit den vier direkten Filterkategorien aus B. Die [Desktop-Referenz](filter-redesign/desktop.png) und die [Smartphone-Referenz](filter-redesign/smartphone.png) zeigen dieselbe Auswahl mit 11 von 26 fiktiven Bewerbungen in Berlin. Die schwarze Leiste zum Variantenwechsel gehört nur zum Prototyp. Die bestehende Navigation, das mobile Board mit aufklappbaren Statusbereichen und die übrigen App-Funktionen bleiben erhalten.

1. Tabs zeigen Schnellfilter und angeheftete eigene Ansichten mit Trefferzahl. Jede Zahl bezieht sich auf die Regeln des jeweiligen Tabs einschließlich seines Sitzungsentwurfs. Eine unbekannte Zahl erscheint als „–“. Leere Trefferlisten bieten eine direkte Rückkehr zur ungefilterten Auswahl.
2. Suche, Filtermenü, Sortierung und Ansichtswechsel bleiben direkt erreichbar. **Status**, **Standort**, **Beworben am** und **Nächstes Interview** öffnen den jeweiligen Editor ohne Zwischenschritt. Auf schmalen Geräten ist die Kategorienleiste horizontal scrollbar.
3. Das durchsuchbare Filtermenü gruppiert Felder nach Bewerbung, Zeitraum und Interviews. Ein Klick auf einen aktiven Chip öffnet denselben Editor. Das × entfernt nur dieses Kriterium. Überzählige Chips erscheinen unter „+N weitere“. Bei leerer Auswahl entfällt die Zeile.
4. Am Desktop aktualisieren vollständige Regeln die Ergebnisse sofort. Mobil arbeitet der Dialog mit einer Kopie, zeigt die aktuelle Trefferzahl und übernimmt erst über „N Bewerbungen anzeigen“. Schließen, Abbrechen und Escape verwerfen die Dialogkopie. Der zuvor bestätigte Stand bleibt erhalten.
5. Auswahl und Sortierung gelten für Board und Tabelle/Liste gemeinsam. Firma, Position, Hinzufüge- und Aktualisierungsdatum lassen sich jeweils auf- oder absteigend sortieren. Nach einer Regeländerung beginnt die Seitennavigation wieder am Anfang. Trefferzahlen berücksichtigen auch weitere Seiten. Kein Datenbestand, keine Treffer, laufender Abruf und fehlgeschlagener Abruf erhalten unterschiedliche Anzeigen.
6. Bei aktiven Filtern entfallen leere Spalten automatisch. „Alle Spalten“ stellt sie wieder her. Beim Ziehen sowie im zugänglichen Verschieben-Menü bleiben alle Zielstatus erreichbar. Nach einem erfolgreichen Wechsel aus der Auswahl verschwindet die Karte mit kurzer Animation. Bestätigung und vorhandenes „Rückgängig“ bleiben erreichbar, auch auf einer nun leeren letzten Seite. Bei einem Fehler bleibt die Bewerbung im bisherigen Zustand.
7. Rückgängig erzeugt weiterhin einen Gegenwechsel im Event Log. Q50D ersetzt die frühere Einschränkung aus Q29. Eine echte Ereignisstornierung bleibt eine eigene, spätere Entscheidung. Die unmittelbare Rückgängig-Aktion stellt die bisherige Frist oder Deaktivierung wieder her (Q54).

### Schnellfilter für Bewerbungen

| Tab | Auswahl | Sichtbarkeit zu Beginn |
|---|---|---|
| Alle | Keine Einschränkung | R1 |
| Aktiv | Zu bewerben, Beworben, Interview, Angebot | R1 |
| Nachfassen | Aktuell Beworben, Wiedervorlage aktiv und heute fällig oder überfällig | R3 |
| Interviews | Mindestens ein anstehender geplanter Termin | R1 |
| Zu bewerben, Angebote, Abgelehnt | Jeweils der entsprechende aktuelle Status | Über das Menü |
| Feedback offen | Mindestens eine Runde mit ausstehendem Feedback | Über das Menü |

„Alle“ ist als uneingeschränkter Zustand erkennbar. Ausgehend von „Alle“ wählt ein Klick auf einen Status genau diesen aus. Weitere Klicks ergänzen oder entfernen Werte. Bei uneingeschränkter Statusauswahl entfällt der Statuschip. „Ist nicht · Abgelehnt“ blendet Absagen in einem Schritt aus. Benutzer können Regeln eines Schnellfilters vorübergehend verfeinern und das Ergebnis als eigene Ansicht speichern.

## 2. Gemeinsame Filterregeln

**Q6–9, Q18, Q46–49**

| Feld | Bedeutung und unterstützte Eingaben |
|---|---|
| Unternehmen, Position, Standort | Textsuche, enthält, enthält nicht, ist, ist nicht, Mehrfachauswahl vorhandener Werte |
| Aktueller Status | Ein- und Ausschluss der sechs Bewerbungsstatus |
| Hinzugefügt, aktualisiert | Lokales Kalenderdatum. Aktualisiert verwendet denselben Zeitstempel wie Sortierung und Anzeige, bei fehlendem gültigem updatedAt das Datum lastUpdated |
| Beworben am, abgelehnt am | Mindestens ein entsprechendes Ereignis im Bereich, einschließlich direkter Anlage im Zielstatus |
| Tage im Status, Tage seit Bewerbung | Ganze lokale Kalendertage seit letztem belegtem Eintritt beziehungsweise letzter Einreichung. Heute entspricht 0. Mindestens, höchstens und zwischen |
| Interviewrunden | Anzahl, nächster geplanter Termin und Rundenstatus geplant, abgeschlossen oder Feedback offen. Bei kombinierter Termin- und Statusregel muss der früheste anstehende Termin selbst den geforderten Status haben (Q59). Ohne Terminregel genügt eine passende Runde |
| Notizen, Gehaltsangabe, Stellenlink | Vorhanden oder leer. Notizen zusätzlich als Text. Freitextgehälter bleiben Text |
| Wiedervorlage ab R3 | Datum, fällig, überfällig oder deaktiviert |

- Innerhalb einer positiven Werteliste gilt ODER, zwischen Kriterien UND. Ausschluss mehrerer Werte schließt jeden Treffer der Liste aus. Verschachtelte frei definierte Gruppen entfallen.
- Optionale Felder unterstützen „ist leer“ und „ist nicht leer“. Fehlende Werte erfüllen einen negativen Vergleich nur mit „Leere Werte einschließen“. Leere Zeichenketten und reiner Leerraum zählen als leer. Null Interviewrunden ist eine bekannte Anzahl. Ein Ladefehler ist kein leerer Wert.
- Die Freitextsuche durchsucht Unternehmen, Position, Standort und Bewerbungsnotizen. Alle Wörter müssen vorkommen, auch verteilt über mehrere Felder. Großschreibung, Umlaute und übliche Ersatzschreibweisen werden vereinheitlicht. „munchen“ und „muenchen“ finden „München“, „strasse“ findet „Straße“. Keine Tippfehlerkorrektur. Vorschläge bieten Freitext oder eine Feldregel mit passender Trefferzahl. Die Auswahl einer Feldregel ersetzt den übernommenen Suchtext. Für einen Standort wie „Berlin (Hybrid)“ findet „enthält Berlin“ den zusammengesetzten Wert. Aus Freitext wird kein eigener Arbeitsorttyp abgeleitet.
- Datumseingaben unterstützen Bereiche einschließlich beider Grenzen, offene Grenzen, heute, gestern, diese und letzte Woche, diesen und letzten Monat, letzte 7/14/30/90 Tage und eigene relative Fenster. Für Interviews sind auch künftige Zeiträume möglich. „Letzte N Tage“ reicht von heute minus N−1 bis heute. „Nächste N Tage“ beginnt heute. Wochen starten montags. Ungültige Bereiche erklären und die letzte gültige Auswahl behalten.
- Relative Regeln beim Öffnen, Tageswechsel und bei Rückkehr zur App anhand lokaler Kalendertage neu bewerten. Feste Daten bleiben unverändert. Ein geplanter Termin ohne Uhrzeit gilt am gesamten Termintag als anstehend. Mit Uhrzeit gilt die lokale Startzeit.
- Bei wiederholten Einreichungen zählt im Board jede passende Bewerbung einmal. Historische Ereignisse bleiben einzeln. Eine spätere Einreichung verdrängt frühere Zeitraumtreffer nicht. Statusdauern nutzen den jeweils letzten passenden Eintritt.
- Rekonstruierte Ereignisse einbeziehen und betroffene Auswahlen, Fristen und Kennzahlen als Näherung kennzeichnen. Ohne belegten Eintritt bleibt die Dauer unbekannt. Änderungen an Notizen oder Gehalt ersetzen keinen Statuswechsel.

## 3. Persönliche Ansichten und Datenhaltung

**Q4, Q15–16, Q23–27, Q38–43, Q45**

Eine gespeicherte Ansicht gehört einer Person und einer Seite. Sie enthält Name, Icon, Regeln, Sortierung und Darstellung, soweit die Seite diese unterstützt. Relative Regeln bleiben relativ. Die Treffer werden neu berechnet. Auf dem Smartphone entspricht die Liste der Desktop-Tabelle.

| Handlung | Erwartetes Ergebnis |
|---|---|
| Neue Sitzung | Persönliche Standardansicht, anfänglich Alle. Beim Seitenwechsel innerhalb der Sitzung jeweils letzte Ansicht wiederherstellen |
| Ansicht verändern | Blauer Punkt und zugängliche Kennzeichnung „Geändert“. Eigenen Entwurf pro Ansicht beim Tabwechsel behalten |
| Speichern | Eigene Ansicht ausdrücklich aktualisieren oder als neue Kopie speichern. Eingebaute Vorlagen bleiben unverändert |
| Verwerfen | Gespeicherte Regeln, Sortierung und Darstellung wiederherstellen. Zurücksetzen stellt nur die Filter des Tabs wieder her und behält Sortierung und Darstellung bei (Q56) |
| Organisieren | Eigene Ansichten umbenennen, duplizieren, löschen, anheften, ausblenden, per Drag-and-drop oder Tasten verschieben, Icon und Standard wählen. Keine Ordner oder freien Statusfarben |
| Link öffnen | Nur die Ansichts-ID im Parameter `?view=…`. Keine Suchtexte oder Kriterien in der URL. Eigentümer prüfen. Ein gültiger Link hat Vorrang vor der letzten Sitzungsansicht, der persönlichen Standardansicht und „Alle“ (Q58). Bei ungültigem Link neutral informieren und auf den eigenen Standard zurückfallen |
| Auf andere Seite übertragen | Nur auf ausdrückliche Aktion. Kompatible Regeln übernehmen, ausgelassene Kriterien benennen und die ausgewertete Menge zeigen. Die übertragene Auswahl separat öffnen und den Entwurf der Zielseite erhalten. Fehlen kompatible Regeln, die Auswahl als ungefiltert kennzeichnen (Q58) |

### Speicherorte und Konflikte

- **Supabase** speichert Ansichten, Reihenfolge, angeheftete und ausgeblendete Tabs, Standard, Icons, persönliche Frist und individuelle Wiedervorlagen. Zugriffe über die angemeldete Person, Eigentümerfilter und RLS absichern. Querverweise müssen derselben Person gehören. Keine neuen Rechte für Integrationstokens.
- **Lokale Sitzung** hält temporäre Suchtexte, Entwürfe und letzte Auswahl getrennt nach Person, Seite und Ansicht. Scrollposition bleibt lokal. Beim Abmelden oder Kontowechsel keine fremden Werte anzeigen. Den alten ungebundenen Schlüssel `careertrack.boardState` nicht in ein Konto übernehmen. Bei gesperrtem Browserspeicher bleibt die aktuelle Bedienung möglich.
- **Synchronisierung** beim Start, bei Rückkehr zur App und nach Änderungen. Keine permanente Echtzeitverbindung. Speichervorgänge prüfen die erwartete Revision atomar. Bei Konflikt bleiben lokale Änderungen erhalten. Nutzer können neu laden, eine Kopie anlegen oder die eigene Version ausdrücklich auf Basis des aktuellen Stands übernehmen. Bei erneutem Konflikt erneut entscheiden.
- **Ausfälle** lassen bereits geladene Daten lokal filterbar. Fehlgeschlagene Speicherungen erhalten den Entwurf und bieten Wiederholung. Keine automatische Offline-Warteschlange. Wenn benötigte Daten fehlen, betroffene Regeln, Trefferzahlen, Kennzahlen und davon abhängige Exporte als nicht verfügbar kennzeichnen. Ursache und „Erneut versuchen“ anbieten. Unabhängige Funktionen bleiben nutzbar.

Die Umsetzung folgt [ADR-0002](../adr/0002-account-saved-views.md) und [ADR-0004](../adr/0004-filter-evaluation-and-sync.md). Regeln zentral im Client auswerten. Nur benötigte Historie nachladen. Der normale Boardstart erfordert keinen vollständigen Event Log. Tabellen und Spalten bleiben im Datenbankzugriff in snake_case, UI-Modelle in camelCase. Schemaänderungen als getrennte, manuell anzuwendende Supabase-Migrationen planen.

## 4. Wiedervorlagen und Tagesplan

**Q10, Q32–33, Q44**

Der letzte Eintritt in Beworben startet die persönliche Frist, anfangs 14 Kalendertage. Das gilt auch bei direkter Anlage in Beworben. Ein manuelles Datum hat Vorrang. Ab Fälligkeit erscheint die Bewerbung unter Nachfassen und im Tagesplan. Ab dem Folgetag bleibt sie als überfällig sichtbar. Bearbeitungen an Notizen ändern keine Frist.

Nach Kontaktaufnahme kann die Person neu terminieren oder deaktivieren. Verlassen von Beworben deaktiviert die Wiedervorlage. Ein regulärer Wiedereintritt beginnt eine neue automatische Frist. Die Regel gilt für Statusänderungen über App und Integration. Die beim Eintritt geltende Frist bleibt bei späteren Änderungen der Standardfrist erhalten. Unmittelbares Rückgängig stellt die alte Frist oder Deaktivierung wieder her, auch wenn ein Gegenereignis entsteht (Q54–55). Siehe [ADR-0003](../adr/0003-follow-up-date.md).

Heute, morgen, frei wählbare Einzeltage und eine Wochenübersicht zeigen Termine und Wiedervorlagen. Routine und Fokus beziehen sich ausschließlich auf heute. Termin- und Routinefilter sind unabhängig. Terminüberschneidungen und Termine ohne Uhrzeit bleiben erkennbar. Navigation und Filtern verändern weder Timer noch Fortschritt. Ein allgemeiner Aufgabenmanager gehört nicht zum Umfang.

## 5. Timeline und Statistik

**Q11, Q27, Q30–31, Q34–37, Q57**

Die Timeline bietet Alle, Bewerbungen, Interviews, Angebote, Absagen, Bevorstehend und Statusänderungen sowie eigene Ansichten. Direkte Kategorien sind Ereignistyp, Ereigniszeitraum, Unternehmen und Standort. „Bewerbung abgeschickt“ bezieht sich auf ein Ereignis. „Aktueller Status“ entspricht dem heutigen Zustand der zugehörigen Bewerbung. So lassen sich im März eingereichte und inzwischen abgelehnte Bewerbungen finden.

Termine erscheinen mit ihrem heutigen Rundenstatus am Termindatum. Sie erzeugen keinen künstlichen Statuswechsel. Bevorstehende Termine bleiben von der Historie getrennt. Die bestehenden Sortierregeln aus [ADR-0001](../adr/0001-application-event-log.md) bleiben erhalten.

### Geltungsbereich der Kennzahlen

Neben jeder betroffenen Kennzahl ist erkennbar, welche Kriterien wirken und welche ausgeklammert sind. Ein Klick öffnet die zugrunde liegenden Details. Gerundete Quoten ersetzen keine Angabe von Zähler und Nenner.

| Kriterium | Aktuelle Pipeline | Aktivität im Zeitraum | Interview- und Angebotsquote |
|---|---|---|---|
| Unternehmen, Standort, Position | Ja | Ja | Ja |
| Auswertungszeitraum | Nein | Ereignis- oder Termindatum | Eintritt in die Kohorte |
| Tag, ISO-Woche, Monat | Nein | Gruppierung | Keine Änderung der Gesamtquote |
| Aktueller Status | Ja | Nein | Nein |
| Zusätzlicher Einreichungszeitraum (Q60) | Nein | Bewerbungen mit mindestens einer Einreichung im zusätzlichen Fenster | Schnittmenge für den Eintritt |
| Anzahl der Interviewrunden (Q60) | Nur Detailauswahl | Nur Detailauswahl | Kein Einfluss auf die Quote |
| Erreichte Interviewtiefe bei Absage | Nein | Aufschlüsselung der Absagen | Nein |

- Die **aktuelle Pipeline** nutzt den heutigen Status. „Aktiv“ umfasst Zu bewerben, Beworben, Interview und Angebot. Die Zahl aktiver Interviews zählt Bewerbungen im Status Interview. Der Board-Tab „Interviews“ verwendet dagegen anstehende Termine. Beide Beschriftungen müssen diesen Unterschied erklären.
- **Aktivität** zählt Einreichungen und Absagen einzeln und Interviewtermine nach ihrem Datum. Die Absagetiefe zählt Runden bis einschließlich Absagetag in den Gruppen 0, 1, 2 und 3+.
- **Kohorten** zählen jede Bewerbung mit mindestens einer Einreichung im gültigen Zeitraum einmal. Anker ist die erste passende Einreichung. Ein Interview oder Angebot ab diesem Datum bis einschließlich heute zählt auch nach Ende des Zeitraums. Für rekonstruierte Einreichungen gelten die bestehenden Ausnahmen für abgeschlossene oder auf Feedback wartende Runden. Angebote erfordern ein belegtes Ereignis. Bei leerer Kohorte ist die Quote undefiniert und erscheint als „–“.
- **Weiterverwendung** öffnet Details, Board, Timeline, Export oder „Als Ansicht speichern“. Kennzahl, fachliche Auswahl und Zeitraum bleiben nachvollziehbar. Im Board werden Bewerbungen dedupliziert. Eine aus der Statistik gespeicherte Ansicht berechnet dieselben Regeln bei jedem Öffnen neu. Sie speichert keine eingefrorene Liste von IDs.
- **Vergleich ab R6** ist optional. Die bisherige Einzelansicht bleibt verfügbar. Zeiträume und die jeweils angewandten Kriterien sind sichtbar. Zur Wahl stehen die unmittelbar vorangehende gleich lange Periode in lokalen Kalendertagen und ein frei gewählter Vergleichszeitraum (Q61). Beide Längen angeben. Absolute Änderungen zeigen, relative Änderungen nur bei einer Basis ungleich null. Quoten in Prozentpunkten vergleichen und auf unterschiedliche Beobachtungszeiten der Kohorten hinweisen.

### Export

Bei aktiver Filterung bietet der CSV-Dialog alle Treffer über sämtliche Seiten hinweg als Vorauswahl sowie den Gesamtbestand. Die angezeigte Anzahl zählt Bewerbungen. Der bestehende [CSV-Aufbau](../../src/lib/csvExport.ts) kann mehrere Interviewzeilen je Bewerbung enthalten. Eine Bewerbung ohne Runde belegt eine Zeile. Statistische Detailausgaben benennen ihre Einheit ausdrücklich und unterscheiden Ereignisse von eindeutigen Bewerbungen.

## 6. Bedienbarkeit und Leistung

**Q51–52**

- Deutsche und englische Texte in [src/constants.ts](../../src/constants.ts), Deutsch als Vorgabe. Hell- und Dunkelmodus, Kontraste, sichtbarer Fokus und reduzierte Bewegung nach [DESIGN.md](../../DESIGN.md). Keine ausschließlich farbige Zustandsanzeige.
- Alle Aktionen per Tastatur, einschließlich Neuordnung und Statuswechsel. Fokus beim Öffnen in den Dialog setzen, dort halten und beim Schließen zurückgeben. Verschwindet der Auslöser, Fokus auf den nächsten sinnvollen Eintrag oder die Ergebnisüberschrift setzen. Screenreader erhalten verständliche Namen, Auswahlzustände und aktualisierte Trefferzahlen.
- `/` fokussiert die Suche, `F` öffnet die Filter. Einzelzeichentasten sind abschaltbar und greifen nicht in Eingabefeldern oder Texteditoren. Pfeiltasten navigieren Vorschläge, Enter bestätigt, Escape schließt die oberste Ebene. Keine globale Command Palette.
- Mobile Bedienelemente mit gut erreichbaren Zielen, im Regelfall mindestens 44 × 44 CSS-Pixel. Keine horizontale Überbreite der Seite. Das Board und die gekennzeichneten horizontalen Leisten dürfen separat scrollen.

| Messung bei bereits geladenen Daten | Ziel |
|---|---|
| Auslösen bis zum bedienbaren Filtermenü | unter 100 ms |
| Gültige lokale Regeländerung bis zur sichtbaren Aktualisierung | unter 100 ms |
| Letzte Sucheingabe bis zur sichtbaren Trefferliste einschließlich Wartezeit | unter 300 ms |
| Wechsel zwischen geladenen Ansichten bis zur Darstellung | unter 200 ms |
| Weitere Datenabrufe allein durch lokale Filterung | 0 |

Für die Abnahme 1.000 Bewerbungen und 10.000 Ereignisse mit verteilten Status, Terminen und fehlenden Werten verwenden. Auf Desktop und Mobilprofil in einem Produktionsbuild messen. Als Messprotokoll nach dem Aufwärmen 30 Wiederholungen je Aktion, das 95. Perzentil, Gerät, Browser und Datenumfang festhalten. Initialabruf, notwendiges Nachladen und ausdrückliches Speichern separat ausweisen. Größere Datenbestände auf Vollständigkeit prüfen. Die [Messwerte für R1](../board-performance.md) dokumentieren Board, Tabelle und mobile Liste.

## 7. Releases und Abnahmekriterien

**Q53** · Jede Zeile ist eine eigenständig zu prüfende Auslieferung. Die Prüffälle sind Bedingungen für die spätere Implementierung.

| Release | Lieferumfang | Freigabekriterium |
|---|---|---|
| R1 | Gemeinsame Regeln, Suche, Board und Liste, drei erste Standardtabs, direkte Kategorien, Datum, Sortierung, CSV | A1–A6 und A13 für das Board. A4 ab R5 auch für die Statistik. Bestehende Navigation, Drag-and-drop und Rückgängig funktionieren |
| R2 | Eigene Ansichten, persönliche Tabs, Supabase, Links, Entwürfe und Konflikte | A7–A8. Zugriff mit zwei getrennten Konten und konkurrierenden Geräten geprüft |
| R3 | Fristen, manuelle Eingriffe, Nachfassen und Historienbedarf | A9–A10. Automatik, Deaktivierung und Rückgängig liefern reproduzierbare Ergebnisse |
| R4 | Timeline, Tages- und Wochenplan, Übertragung zwischen verfügbaren Seiten | A11. Timer und heutiger Fortschritt bleiben unverändert |
| R5 | Statistik, Geltungsbereich, Detailauswahl, Transfer und Export | A12. Kennzahlen und Details lassen sich mit einem bekannten Datensatz nachrechnen |
| R6 | Optionale Zeitraumvergleiche | A14. Vergleichsgrenzen und leere Ausgangswerte sind eindeutig |

Ab jedem Release bleiben die früheren Kriterien verbindlich. Für jede betroffene Oberfläche zusätzlich deutsche und englische Texte, beide Farbschemata, Tastatur, Desktop und Smartphone prüfen. Vor Schemaänderungen Migration, Eigentümerzugriff und Wiederherstellung in einer Testumgebung prüfen. Keine Migration durch den Frontend-Build.

### Prüffälle

| ID | Ausgangslage und erwartetes Verhalten |
|---|---|
| A1 | „Siemens Manager“ findet Unternehmen Siemens mit Position Sales Manager. „muenchen“ und „munchen“ finden München. Ein Treffer nur in Notizen erscheint in der Freitextsuche und entfällt bei Auswahl des Standortvorschlags. |
| A2 | Berlin oder Hamburg zusammen mit Beworben liefert nur die Schnittmenge. „Ist nicht Berlin“ lässt ein leeres Feld zunächst aus. Die Zusatzoption nimmt es auf. Nicht geladene Daten bleiben unbekannt. „Nächstes Interview diese Woche“ und „Feedback offen“ ergeben keinen Treffer, wenn nur eine frühere Runde auf Feedback wartet. |
| A3 | Am 27. Dezember umfasst „Letzte 7 Tage“ den 21.–27. Dezember, „Letzte 30 Tage“ den 28. November bis 27. Dezember. Nach Mitternacht wandert nur das relative Fenster. Anzeige, Sortierung und Tagesfilter für Aktualisiert stimmen auch nahe Mitternacht überein. |
| A4 | Einreichung am 1. März, Absage am 10., erneute Einreichung am 20. Der Zeitraum 1.–15. findet die Bewerbung. Im ganzen März erscheinen im Board eine Bewerbung, in der Aktivität zwei Einreichungen und in der Kohorte ein Mitglied mit Anker 1. März. Die Dauer seit Bewerbung zählt ab 20. März. |
| A5 | Mobil ändert eine Auswahl zunächst nur die Vorschau. Schließen verwirft sie. Bestätigen übernimmt sie. Desktop reagiert direkt. Nach dem Wechsel des letzten Treffers einer Seite bleiben Navigation, Fokus und Rückgängig erreichbar. |
| A6 | Bei 26 Treffern und 25 Einträgen pro Seite exportiert die Vorauswahl alle 26 Bewerbungen. Bei genau einer Bewerbung mit zwei Runden und sonst keinen Runden entstehen 27 Datenzeilen. Die Gesamtoption enthält zusätzlich ausgefilterte Bewerbungen. |
| A7 | Eigene Ansicht speichern, temporär ändern, Tab wechseln und zurückkehren. Der Entwurf bleibt erhalten. Zurücksetzen stellt die gespeicherten Filter bei aktueller Sortierung wieder her. Verwerfen stellt auch Sortierung und Modus wieder her. Ein gültiger Link öffnet die angegebene Ansicht trotz abweichender Sitzungsansicht. Ein fremder oder gelöschter Link führt zum eigenen Standard. Ein fremdes Konto erhält weder die Ansicht noch lokale Entwürfe. |
| A8 | Zwei Geräte ändern dieselbe Revision. Das zweite Speichern erzeugt einen Konflikt mit erhaltener lokaler Kopie. Netzverlust erlaubt lokales Filtern, fehlgeschlagenes Speichern kann wiederholt werden. Fehlende Interviewdaten erzeugen keine falschen Treffer für „keine Interviews“. |
| A9 | Beworben am 1. März bei 14 Tagen Frist ergibt 15. März. Eine Notiz am 12. und die Änderung des Standards auf 7 Tage ändern diese Frist nicht. Am 16. ist sie überfällig. Regulärer Wiedereintritt am 20. ergibt 27. März. |
| A10 | Manuelles Datum oder Deaktivierung vor einem Statuswechsel bleibt nach unmittelbarem Rückgängig erhalten. Der Gegenwechsel bleibt ein Ereignis. Bei rekonstruiertem Datum erscheint ein Hinweis, bei fehlendem Eintritt keine erfundene Dauer. |
| A11 | Eine im März eingereichte, heute abgelehnte Bewerbung ist über Ereignistyp und aktuellen Status auffindbar. Die Wochenansicht zeigt Termine und Wiedervorlagen. Ausgelassene Kriterien beim Seitenwechsel werden benannt. Beim Verlassen der übertragenen Auswahl bleibt der bisherige Zielentwurf verfügbar. |
| A12 | Bei 100 eindeutigen Einreichungen und 20 Bewerbungen mit Interview bleibt die Quote bei 20 %, auch wenn die aktuelle Pipeline auf Interview eingeschränkt wird. Ein nach Periodenende belegtes Interview zählt. Eine leere Kohorte zeigt „–“. Nach erneutem Öffnen einer gespeicherten Auswertung fließen neue passende Daten ein. Im März mit Einreichungsfenster 16.–31. März bleibt die Bewerbung aus A4 mit beiden März-Einreichungen in der Aktivität. Der Kohortenanker ist der 20. März. Die Rundenzahl grenzt nur die Detailauswahl ein. |
| A13 | Die Messreihe aus Abschnitt 6 erfüllt die Ziele. Das Board lädt ohne historische Auswahl keinen vollständigen Event Log. Die Suchergebnisse sind auch bei Eingaben in schneller Folge aktuell. |
| A14 | Der Vergleich des 8.–14. März verwendet den 1.–7. März oder eigene Grenzen. Bei einem eigenen Vergleich mit dem 1.–5. März werden 7 und 5 Tage ausgewiesen. Eine Quote von 20 % gegenüber 15 % unterscheidet sich um 5 Prozentpunkte. Aus einem Ausgangswert von 0 wird keine relative Wachstumsrate errechnet. |

### Technische Abnahme

Für die Umsetzung separat `npx tsc --noEmit` und `npm run build` ausführen. Bestehende Playwright-Suiten für Board, Tabelle, Mobilansicht, Netzwerkabrufe, CSV, Timeline, Tagesplan und Statistik um die Prüffälle erweitern. Supabase-Tests müssen vollständige paginierte Ergebnisse, Zugriffsgrenzen und Versionskonflikte abdecken. Diese Spezifikation dokumentiert keine bereits erfolgte Produktivfreigabe.

Außerhalb der sechs Releases bleiben ein allgemeiner Aufgabenmanager, zusätzliche Tags oder Prioritäten, unscharfe Tippfehlersuche, frei verschachtelte Regeln, Echtzeitsynchronisierung, vollständige Offline-Synchronisierung und die fachliche Stornierung von Ereignissen.
