# Automatische Zeitfenstervergabe im Impfgruppenmanager

**Lokaler Prüfstand vom 26.12.2026 · Keine Produktionsfreigabe**

Die Änderungen liegen im lokalen Arbeitsverzeichnis. Es gab keinen Push, kein Deployment, keine produktive SQL-Ausführung, keinen Abruf produktiver Teilnehmerdaten und keinen echten E-Mail-Versand. Für den 10.01.2027 wurde ausschließlich ein synthetischer Testfall angelegt. Die produktive Anwendung wurde weder verändert noch live überprüft.

## Nutzung und Entscheidungen

- Unter „Aktive Impftermine“ erscheint die Option „Automatische Zeitfenstervergabe“ beim Anlegen und Bearbeiten. Sie ist standardmäßig ausgeschaltet. Beim Einschalten sind 10:00 Uhr, 15 Personen, 15 Minuten, 0 Minuten Puffer und keine Endgrenze voreingestellt.
- Die späteste Abholzeit schließt das **Ende** des letzten Fensters ein. Der Puffer folgt nur zwischen zwei Gruppen. Ohne Endgrenze können Fenster rechnerisch in den Folgetag reichen. Die Anzeige kennzeichnet den Tagesversatz. Bei einem festen Betriebsschluss sollte eine Endgrenze gesetzt werden.
- Die öffentliche Anmeldung bietet keine Zeitauswahl. Das persönliche Fenster erscheint in der Bestätigung, die mit Zeitfenster geöffnet bleibt, und im Verwaltungslink. Persönliche Kalenderabrufe berücksichtigen den Beginn des Fensters. Der gemeinsame Veranstaltungszeitpunkt steuert wie bisher Anmeldeschluss und Erinnerungsfristen. Fehlt bei der Aktivierung eine Uhrzeit, ergänzt die Datenbank den Ausgabebeginn.
- Unter „Teilnehmer verwalten“ stehen die Gesamtverteilung, Auslastung, freien Plätze, Check-ins, ausstehenden Personen und der Zeitfensterfilter. Angezeigt werden belegte Fenster. Freigewordene, vollständig leere Fenster sind bei der nächsten Vergabe wieder buchbar. Die Übersicht basiert auf der vollständigen, seitenweise geladenen Terminliste. Die Such- und Zahlungsfilter wirken auf die Liste.
- „Umbuchen“ verwendet die ab 1 gezählte Fensternummer. Die Zielzeit erscheint vor der Rückfrage. Die Bestätigungsmail ist abwählbar. Nach erfolgreicher Umbuchung lädt die Liste neu. Wer außerhalb des Fensters kommt, kann eingecheckt werden. Eine automatische Bewertung als zu früh oder verspätet wurde weggelassen.
- Bei nachträglicher Aktivierung erscheint eine Vorschau mit Anzahl, Verteilung, Ende und Anzahl zusätzlicher E-Mails. Standardmäßig erfolgt die bestätigte Zuteilung ohne zusätzliche E-Mail. Nur bei gesetztem Häkchen wird je ein Änderungsauftrag eingereiht. Die regulären Erinnerungen enthalten das aktuelle Zeitfenster. Der 10.01.2027 ist im Formular und in SQL gesperrt. Solange verbindliche Buchungen bestehen, sind Änderungen am Plan und die Deaktivierung gesperrt. Bei aktiviertem Plan ist auch die Änderung des Datums gesperrt. Bei leerem Termin ist vor einer Datumsänderung die Vergabe zu deaktivieren.

## Ergänzung zur nachträglichen Aktivierung

Für den neuen Dialog ist zusätzlich **supabase/migrations/20261227_pickup_notification_opt_in.sql** erforderlich. Sie ersetzt zwei Triggerfunktionen und ändert weder bestehende Zuteilungen noch Versandaufträge. Die Versandentscheidung gilt nur für die bestätigte Erstzuteilung im jeweiligen Termin. Sie wird nicht als Einstellung für spätere Anmeldungen übernommen. Manuelle Umbuchungen behalten ihre eigene Versandoption.

Nach Freigabe zuerst den Migrationsstand prüfen. Ist die Basismigration bereits vorhanden, nur die Folgemigration anwenden. Andernfalls beide in Datumsreihenfolge anwenden. Danach die zugehörige Oberfläche aktualisieren. Bei gemischten Versionsständen wird die Erstzuteilung für belegte Termine wegen des unterschiedlichen Bestätigungsformats abgewiesen. Die bisherige Kombination aus alter Oberfläche und alter Datenbank würde weiterhin zusätzliche E-Mails einreihen.

Im lokalen PostgreSQL-Test erhielten vier bestehende Anmeldungen ohne Versandfreigabe das erste Zeitfenster. Der vollständige Vergleich aller Versandaufträge dieses Termins vor und nach der Zuteilung ergab keine Änderung. Bei ausdrücklicher Versandfreigabe entstand für eine Testanmeldung genau ein Änderungsauftrag.

## Architektur und Datenfluss

Die bisherige Serveranmeldung prüft Termin, Duplikate und Mitgliedstarif und ruft eine PostgreSQL-Funktion mit dauerhaftem Bestätigungsauftrag auf. Die neue Funktion register_with_pickup delegiert an die bisherigen Tarif- bzw. Einwilligungsfunktionen und liefert die Zuteilung aus derselben Transaktion zurück. Fehlt die neue Spalte im alten Schema, wählt der Server weiterhin die bisherigen Funktionen direkt.

Die einmalige Migration **supabase/migrations/20261226_pickup_windows.sql** setzt den vorhandenen Stand einschließlich QR-Schutz, Vereinsrollen, Mailwarteschlange, Tarifregistrierung und Zukunftseinwilligung voraus. Sie ist als Transaktion mit fünf Sekunden Sperrwartezeit ausgeführt. Sie enthält keinen nachträglichen Datenabgleich und keine Änderung bestehender Versandaufträge.

| Datenbankobjekt | Aufgabe |
| --- | --- |
| vaccination_dates.pickup | Nullable JSONB. Öffentlich wird nur der Aktivierungswert true bzw. NULL gespeichert. Der Trigger entfernt Plan und Vorschau-IDs vor der Speicherung. |
| pickup_settings | Ein Plan je Termin und Verein, nur lesbar im berechtigten Kontext. Der Fremdschlüssel bindet ihn an den gemeinsamen Termin. |
| participants.pickup_slot | Nullable, intern ab 0 gezählt. Partieller Index auf Verein, Termin und Fenster. |
| pickup_changes | Protokoll mit Zeitpunkt, Akteur, Verein, Termin, Teilnehmer-ID, altem und neuem Fenster, Plan und Benachrichtigungsentscheidung. Keine E-Mail-Adressen. Zugriff für Browserrollen gesperrt. Das Benachrichtigungsfeld bezeichnet den Auftrag, den Zustellstatus führt die bestehende Queue. |
| pickup_roster und move_pickup | Rollen- und Vereinsprüfung, Vergleich der Vorschau bzw. des bisherigen Fensters, Buchung und Protokollierung. |
| assign_pickup, check_pickup_settings, activate_pickup, record_pickup | Trigger für Vergabe, Validierung, bestätigte Erstzuteilung und Änderungsaufträge. |

Die Buchung hält eine gemeinsame Sperre auf dem Termin und eine transaktionsgebundene PostgreSQL-Advisory-Lock pro Termin. Unter READ COMMITTED wird nach dem Erwerb der Sperre neu gezählt. Die niedrigste Nummer mit freier Kapazität gewinnt. Die Zahl der geprüften Kandidaten ergibt sich aus der tatsächlichen Belegung. Gleichzeitige Eingänge folgen der Reihenfolge am Datenbank-Lock. Beim nachträglichen Einteilen gilt created_at mit ID als eindeutigem zweiten Sortierschlüssel. Stornierungen löschen die Belegung, Löschungen entfernen sie mit der Teilnehmerzeile. Kein anderer Teilnehmer wird verschoben.

Verbindlich sind wie in der bisherigen Teilnehmerverwaltung bar_registered und completed. Offene Onlinezahlungen zählen erst ab verbindlichem Status. Die aktive öffentliche Anmeldung nutzt Barzahlung. Das Verfahren schützt die bestehenden 5-/10-Euro-Tarife, Zahlungsstände und QR-Token, indem es bei der Umbuchung ausschließlich die Fensterzuordnung aktualisiert.

Die bestehende Mailwarteschlange bleibt zuständig für Einwilligungen, Widerruf, Wiederholungen und Versandstatus. Für Umbuchungen wird der vorhandene Typ changed mit eigener Ereignis-ID verwendet. Der Worker lädt vor Versand die aktuelle Zuordnung. Veraltete Umbuchungsaufträge werden übersprungen. Laufende persönliche Sendungen sperren die Änderung bis zum Abschluss. Einladungen für noch nicht angemeldete Personen nennen keine persönliche Uhrzeit. Der tatsächliche Versand erfolgt im bisherigen Worker-Takt.

Es gibt keine separaten Impftermine. CSV und Listen-PDF verwenden die gefilterte Ansicht. Die Impfbescheinigung erhält die vollständige Terminliste und wählt ausschließlich verbindliche, eingecheckte Personen des Vereins und Termins. Die Auswahlfunktion wurde unverändert in das bestehende Teilnehmermodul verschoben, damit sie separat testbar ist. Quittungen, Zahlungsanbieter, Gesamtstatistik, Archiv und Versand unterschriebener Bescheinigungen behalten ihre bisherige Zuordnung.

## Lokale Prüfung

| Prüfung | Beobachtung |
| --- | --- |
| npm test | 71 bestanden, 0 fehlgeschlagen. Enthalten sind 67 bestehende Tests und vier neue Testgruppen. |
| Lokaler Vite-Build | Erfolgreich im separaten tmp-Verzeichnis. Vite weist auf JavaScript-Pakete über 500 kB hin. |
| PostgreSQL 19, 500 gleichzeitig eingereichte INSERTs, Pool mit zehn Verbindungen | 33 × 15 und 1 × 5 Personen. Kein überbuchtes Fenster. Bei den Standardwerten endet Fenster 34 um 18:30 Uhr. |
| Alter Datensatz und abgeschaltete Vergabe | Vorher-/Nachher-Vergleich aller bisherigen Spalten identisch. Aktivierung am geschützten Datum abgewiesen. API-Anmeldung ohne Fenster auch nach Migration erfolgreich. HTML der simulierten Bestätigung mit NULL-Plan und altem Schema identisch. |
| Aktivierung und Grenzen | Fehlende oder veraltete Zustimmung abgewiesen. Aktivierung eines belegten Testtermins mit passender Vorschau erfolgreich. Leerer Termin als authentifizierter Admin anlegbar und wieder deaktivierbar. Kapazität 0 abgewiesen. Mit Puffer 5 und Endgrenze 10:35 Uhr zweites Fenster 10:20–10:35 Uhr, weiterer Versuch HTTP 409. |
| Freigabe und Umbuchung | Volles Ziel, falscher Verein, laufender Versand und archivierter Termin abgewiesen. Erfolgreicher Wechsel protokolliert. Freie Plätze nach Wechsel und Storno wieder belegt. QR-Token unverändert. |
| Mail | Bestehende SQL-Funktion erzeugte 1.000 fällige Aufträge für 500 Personen, Wiederholung 0. Beide Erinnerungstypen vor Umbuchung eingereiht und danach mit 18:15–18:30 Uhr simuliert. Registrierung, Änderungsbestätigung, Einladung ohne persönliche Zeit und identischer QR-Anhang geprüft. Ausschließlich Mock-Transport. |
| Check-in | QR-Auflösung und Check-in mit Zeitfenster, außerhalb der Ausgabe möglich. Zweiter Versuch HTTP 409. |
| Vereine und RLS | Mit lokalen Rollen und nachgebildeter auth.uid geprüft. Fremde Teilnehmer unsichtbar, fremde Terminänderung wirkungslos, Vorschau für fremden Verein verweigert. Anonym kein Zugriff auf Plan, Teilnehmer oder Vorschau. Registrierungs-RPC für Browserrolle gesperrt. |
| Gemeinsame Bescheinigung, Einnahmen und Archiv | Zwei eingecheckte Personen aus unterschiedlichen Fenstern berücksichtigt, nicht erschienene, stornierte und fremde ausgeschlossen. Mitglied und zwei Gäste ergeben 25 Euro. Archivierung erhält beide Testanmeldungen. Quittungs- und Bescheinigungstests der bestehenden Suite bestanden. |
| Oberfläche | Chrome mit isolierten React-Komponenten, Original-CSS und 37 synthetischen Datensätzen. Bei 390 und 1100 Pixeln kein horizontaler Seitenüberlauf. Umschalten, Filterauswahl und Zielzeit getestet. Beide Bildschirmaufnahmen visuell geprüft. |

Die zehn bestehenden PGlite-Integrationsskripte für Check-in, Mitglieder, Mailkampagnen, Maildatenbank, Queue-Reparatur, Mitgliedschaftslimits, Tarife, Teilnehmerlöschung, Registrierung und Terminspeicherung wurden lokal ausgeführt. Das Maildatenbankskript benötigte den expliziten Pfad zum lokal vorhandenen PGlite-Modul. Die Ergebnisse sind keine Prüfung des produktiven Supabase-Projekts.

### Vorschauen

[Desktop, 1100 Pixel](zeitfenster-1100.png) · [Mobil, 390 Pixel](zeitfenster-390.png)

Die Beispielseite zeigt mehrere reale Komponenten zusammen, damit die Änderungen im direkten Zusammenhang überprüfbar sind. In der Anwendung befinden sie sich in ihren jeweiligen bestehenden Ansichten.

## Dateiverzeichnis

| Bereich | Geändert | Neu |
| --- | --- | --- |
| Oberfläche und Terminverwaltung | main.jsx, styles.css, QrCheckinLanding.jsx, vaccination-date-save.js, appointment-participants.js | Pickup.jsx, pickup.js |
| API und Server | api/create-registration.js, api/checkin.js, server/registration-confirmation.js, server/participant-mail.js, server/mail-delivery.js, server/manage-registration.js, server/appointment-calendar.js | – |
| Datenbank | – | supabase/migrations/20261226_pickup_windows.sql |
| Test und Dokumentation | .gitignore | tests/pickup.integration.mjs, tests/pickup.test.js, tests/pickup-browser.mjs, tests/fixtures/pickup-preview.jsx, docs/zeitfenster-abschlussbericht.md, docs/zeitfenster-390.png, docs/zeitfenster-1100.png |

Die lokalen PostgreSQL-, pg- und Playwright-Werkzeuge, der lokale Datenbankcluster, Testprotokolle und Test-Builds liegen unter tmp/slot-tools und sind von Git ausgeschlossen. Die Laufzeitabhängigkeiten der Anwendung blieben unverändert. Der Datenbanktest verwendet ausschließlich 127.0.0.1 auf Port 55439 mit einem eigenen Passwort aus diesem Testordner und erstellt eine temporäre Datenbank. Er ist nur für einen isolierten Wegwerfcluster bestimmt. Die Testdatenbank wurde entfernt und der Server gestoppt.

## Grenzen und offene Prüfungen

- Der Paralleltest prüft den Datenbankpfad mit realen Verbindungen. Er simuliert keine 500 Browser oder HTTP-Verbindungen. Die API wurde gesondert geprüft. Für die Zuteilung ist READ COMMITTED vorgesehen. Strengere Isolation wird abgewiesen, um veraltete Zählstände auszuschließen.
- Die lokale Datenbank enthält das benötigte Testschema und die relevanten Richtlinien. Geprüft wurde kein vollständiges Supabase-System mit PostgREST, echten JWTs und der konkreten Produktionshistorie. Vor einer Freigabe die Migration zusätzlich auf einer getrennten, anonymisierten Kopie mit identischen Rechten erproben.
- Die Browserprüfung deckt die Komponenten ab. Ein vollständiger manueller Durchlauf mit mehreren angemeldeten Vereinsrollen, einem echten Smartphone, Kamera, physischem Ausdruck und kompletter PDF-Erstellung aus der Oberfläche steht aus. Die Tests haben keine echte Zustellung oder Zahlung ausgelöst.
- Die bestehende Terminzeit bleibt maßgeblich für den Erinnerungszeitpunkt. Für die Zustellung gelten weiterhin Cron-Takt, Wiederholungen und eventuelle Rückstände. Bereits beim Mailanbieter akzeptierte Nachrichten lassen sich nicht zurückholen. Ein Versandauftrag, der dauerhaft im Status sending hängen bleibt, muss nach dem bisherigen Verfahren geklärt werden.
- Die neue Übersicht lädt den aktuellen Stand beim Laden bzw. nach Umbuchung. Bei mehreren Arbeitsplätzen vor Entscheidungen aktualisieren. Sehr große Erstzuteilungen können die Laufzeitgrenze einer einzelnen Transaktion oder die sichtbare Länge des Bestätigungsdialogs erreichen. Bei einem Fehler wird die Transaktion zurückgerollt. Aufbewahrungsfrist und Zugriff auf das Änderungsprotokoll vor Inbetriebnahme festlegen.

## Spätere Freigabe, Sicherung und Rückweg

1. **Bis nach Abschluss des Termins am 10.01.2027 und bis zur ausdrücklichen Freigabe keine Veröffentlichung, keine produktive Migration und keine Aktivierung.** Der Bericht selbst stellt keine Freigabe dar.
2. Vorbereitend den bisherigen Anwendungsversionstand, Datenbankschema, Rollen, RLS, Funktionen, Trigger, Cron-Konfiguration und Versandstatus dokumentieren. Eine geschützte Sicherung einschließlich Teilnehmern, Token, Zahlungen, Quittungen, Einwilligungen und Queue erstellen. Wiederherstellung isoliert prüfen. Externe Transporte in der Kopie sperren.
3. In der Testkopie den vollständigen Freigabetest durchführen. Bei Abweichungen stoppen. Nach gesonderter Freigabe die additive Migration einmalig in einem verkehrsarmen Wartungsfenster anwenden. Schemacache, Rollen und unveränderte Bestandszahlen vergleichen. Bei Sperrzeitüberschreitung abbrechen und Ursache prüfen.
4. Erst danach die geprüfte Anwendung ausrollen. Bestehende Termine ausgeschaltet lassen. Den ersten neuen Termin nur mit Zustimmung des zuständigen Vereins aktivieren. Anmeldefehler, Belegung, Versandrückstände und Check-in beobachten.
5. Scheitert die Migration vor dem Commit, die Transaktion zurückrollen. Vor der ersten Aktivierung kann die vorige Anwendung mit den ungenutzten zusätzlichen Datenbankobjekten weiterlaufen. Keine historischen Nachrichten erneut einreihen.
6. Bei bereits bestätigten Zeitfenstern zuerst betroffene Neuanmeldungen und Versandprozesse kontrolliert anhalten, aktuellen Datenstand sichern und offene bzw. bereits akzeptierte Sendungen abgleichen. Eine ältere Anwendung könnte allgemeine Uhrzeiten verschicken. Daher die fensterfähige Versandlogik bis zur Klärung beibehalten. Bevorzugt den Fehler gezielt korrigieren. Keine belegten Pläne löschen oder still zurücksetzen.
7. Einen Datenbank-Restore nur nach gesonderter Freigabe und mit Abgleich aller seit der Sicherung eingegangenen Anmeldungen, Zahlungen, QR-Token, Check-ins und Versandereignisse durchführen. Vor Wiederaufnahme Doppelversand, verlorene Buchungen und geänderte Zeitangaben ausschließen.
