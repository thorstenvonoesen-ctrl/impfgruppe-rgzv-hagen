# Noch nicht angemeldete Teilnehmer erinnern

Der Button öffnet die Vorschau für den ausgewählten Impftermin. Erst die Bestätigung legt den einmaligen Versandauftrag an. Nach zehn Minuten oder bei einer geänderten Empfängerliste muss die Vorschau erneuert werden.

## Auswahl und Zählweise

- Frühere Teilnehmer sind eindeutige Kontaktgruppen mit Check-in und Status `completed` oder `bar_registered` bei einem vergangenen regulären Termin desselben Vereins. Archivierte Termine zählen mit. Maßgeblich ist die Berliner Uhrzeit, bei fehlender Uhrzeit der Ablauf des Kalendertags.
- E-Mail-Adressen werden getrimmt und kleingeschrieben. Die Anmeldungs-ID gilt nur für einen Termin. Als ergänzenden Abgleich bei Adresswechseln nutzt die Auswahl den vollständigen Namen mit gültiger TSK-Betriebsnummer. Diese Kombination ist keine garantierte Personen-ID.
- Jede zusätzliche frühere Teilnahme innerhalb einer Gruppe zählt als Dublette. Bereits angemeldet zählt nur Gruppen mit gültiger Anmeldung zum Zieltermin. Eine Stornierung sperrt den Versand nicht.
- Pro verbleibender Gruppe zählt die jüngste gültige E-Mail-Adresse einmal. Gruppen ohne gültige Adresse entfallen. Bei mehreren Namen für dasselbe Postfach enthält die Vorschau alle zugehörigen Namen und die E-Mail eine neutrale Anrede.

## Schutz vor Fehlversand

Die API prüft die Vereinsberechtigung und gibt zur Auswahl nur Zähler und Namen zurück. Die signierte Vorschau bindet Verein, Termin und Empfänger. Änderungen können die tatsächliche Versandzahl verkleinern. Der Schutz gegen eine zweite Kampagne je Impftermin bleibt erhalten.

Nur für die jüngste gültige Kontaktadresse der Gruppe zählt eine aktive Einwilligung beim jeweiligen Verein. Die Vorschau zählt fehlende und widerrufene Einwilligungen zusammen, nach Abzug bereits angemeldeter Gruppen mit gültiger Anmeldung. Eine frühere Adresse wird bei fehlender Zustimmung nicht ersatzweise verwendet.

Vor der SMTP-Übergabe prüft der Server auch bei Wiederholungen Termin, Verein, tatsächliche Teilnahme, Anmeldestatus, Adresse, Anrede und Einwilligungs-ID. Die Funktion `future_mail_contact` lädt über indizierte Adressen und Betriebsnummern nur verknüpfte Datensätze. Die Namensprüfung erfolgt wie in der Vorschau. Die Datenbank prüft Einwilligung und Anmeldungen im selben Lesevorgang. Alte Aufträge ohne Einwilligungs-ID werden übersprungen. Eine bereits begonnene SMTP-Übertragung kann nicht zurückgerufen werden.

## Einwilligung und Betreiberprüfung vor Freigabe

**Sichtbarkeit in Schritt 04.** Im öffentlichen Formular `PublicSignup` blendete die Bedingung `hasSupabase` die Checkbox und ihren Hinweis aus, sobald die Supabase-URL oder der öffentliche Schlüssel fehlte. Das ließ sich lokal im Browser unter `/rgzv-hagen#signup` reproduzieren. Beide Elemente werden jetzt unabhängig von der Konfiguration direkt unter der Datenschutzzustimmung angezeigt. Die Prüfung der Datenbankverbindung beim Absenden bleibt bestehen. Nach Neuladen im Browser war die Checkbox sichtbar, leer, freiwillig und unabhängig von der Datenschutzzustimmung bedienbar.

Version `2026-12-18-v1` der freiwilligen, anfänglich leeren Checkbox in `main.jsx` lautet

> Ich möchte künftig per E-Mail über weitere Impftermine des Vereins informiert werden. Diese Einwilligung kann ich jederzeit mit Wirkung für die Zukunft widerrufen.

Der Betreiber sollte diese Fassung und den in `main.jsx` mit „Betreiberprüfung“ markierten Abschnitt der Datenschutzerklärung vor der Veröffentlichung prüfen. Das betrifft insbesondere Zweck, Rechtsgrundlage, Nachweispflicht, Umgang mit gemeinsam genutzten Postfächern, Aufbewahrungsfristen und den Prozess für direkt beim Verein eingehende Widerrufe. Die Checkbox dokumentiert eine Formularangabe. Eine gesonderte Verifikation der Postfachinhaberschaft per Double-Opt-in erfolgt nicht. Es gibt keine automatische Löschung. Bei Textänderungen Version in Migration beziehungsweise neuer Folgemigration und Empfängerfilter abstimmen.

Ein aktiver Eintrag bleibt bei Folgeanmeldungen unverändert. Kein erneutes Ankreuzen erforderlich. Auch ein erneutes Ankreuzen überschreibt einen Widerruf nicht. Eine erneute Freigabe nach Widerruf ist nicht Bestandteil dieses Stands. Die Anwendung gibt den Einwilligungsstatus fremder Adressen im öffentlichen Formular nicht preis.

Der Link enthält eine zufällige Einwilligungs-ID und eine HMAC-SHA256-Signatur im URL-Fragment. Die Abmeldung erfordert kein Konto. Erst „Jetzt abbestellen“ sendet den signierten POST, damit automatische Linkprüfer keinen Widerruf auslösen. Die Sperre gilt mit dem Speichern sofort und nur für diesen Verein und diese Adresse. Wiederholte Aufrufe verändern den Widerrufszeitpunkt nicht. Wer den Link erhält, kann diese Einwilligung widerrufen. Links vertraulich behandeln. Optional vor dem ersten Versand einen stabilen serverseitigen Schlüssel `FUTURE_CONSENT_SECRET` setzen. Sonst wird `SUPABASE_SERVICE_ROLE_KEY` verwendet. Bei Schlüsselwechsel werden alte Links ungültig.

## Lokale Änderungsliste und Migration

- `supabase/migrations/20261218_future_appointment_consent.sql` ist vor einer späteren Freigabe erforderlich. Sie setzt die bestehende Tarif-Anmeldefunktion voraus und ergänzt eine leere Tabelle mit RLS, zwei Suchindizes und drei Serverfunktionen. Keine Übernahme von Bestandsdaten. Die Rollen anon und authenticated erhalten weder Tabellenzugriff noch Ausführungsrechte. Die Service-Rolle ruft die Funktionen auf. Die Einwilligung entsteht gemeinsam mit der Anmeldung in einer Transaktion. Ohne Häkchen bleibt der bisherige Anmeldeweg aktiv. Keine produktive Ausführung im Rahmen dieser Änderung.
- `main.jsx`, `MailAdmin.jsx` enthalten Formular, Datenschutztext, Abmeldeseite und zusätzlichen Ausschlusszähler.
- `api/create-registration.js`, `server/registration-confirmation.js` wählen bei explizitem Opt-in die neue Datenbankfunktion. Die bestehende Bestätigung und die Tariflogik bleiben erhalten. Die API nimmt außerdem Widerrufe entgegen.
- `server/future-consent.js`, `server/participant-mail.js` erstellen und prüfen signierte Abmeldelinks für manuelle Einladungen.
- `server/reminder-audience.js`, `server/mail-delivery.js` filtern Vorschau und Versand und führen die gezielte Prüfung aus.
- `tests/mail-workflows.test.js`, `tests/mail-campaign.integration.mjs`, `tests/registration-confirmation.integration.mjs` prüfen Auswahl, Anmeldung, Widerruf und Zustellung. `tests/pg-mail-client.mjs` bildet den Archivfilter für die Versandstatusabfrage nach.
- `supabase/diagnostics/historical_attendance.sql` enthält die aggregierte Leseabfrage für fehlende Check-ins. `docs/manuelle-teilnehmererinnerung.md` dokumentiert diesen Stand.

## Historische Prüfung am 18.12.2026

Zwei reine SELECT-Abfragen für rgzv-hagen, vor dem aktuellen Berliner Kalendertag, ohne Testtermine. Von 63 Anmeldungen waren 60 bar_registered und 3 completed. Alle Termine waren archiviert. Alle 63 Einträge hatten einen Check-in. Keine Fälle ohne Check-in, auch keine mit alternativem Zeitstempel, erfasster Methode, Quittung, Zahlung oder versandter Bescheinigung. Eine Zahlung allein wäre kein sicherer Teilnahmenachweis. Gezählt wurden Anmeldungen, keine eindeutigen Personen. Keine Änderungen an historischen Daten oder zusätzliche Teilnahmefelder.

## Lokales Prüfergebnis am 18.12.2026

57 von 57 Unit-Tests und alle zehn Integrationstests erfolgreich. Die zehn Skripte unter `tests/*.integration.mjs` wurden mit `tmp/vaccination-db-deps/node_modules/@electric-sql/pglite/dist/index.js` als Argument ausgeführt. Lokale Datenbank, simulierte Zustellungen. Geprüft wurden unter anderem die wiederholte Migration, fehlende und vereinsfremde Einwilligung, unveränderter Nachweis bei Folgeanmeldung, Widerruf vor Zustellung, manipulierte Links und der Adresswechsel. ESLint 9 mit den unten aufgeführten Regeln für alle geänderten JS-, MJS- und JSX-Dateien sowie git diff --check erfolgreich. Vite-Build erfolgreich mit bestehender Größenwarnung für das Hauptpaket (1.042,48 kB, gzip 312,82 kB). Keine Optimierung des Builds.

## Prüfung

`npm test` prüft unter anderem Adresswechsel und gemeinsame Postfächer. `node tests/mail-campaign.integration.mjs` benötigt die lokale PGlite-Testinstallation unter `tmp/vaccination-db-deps` und simuliert den SMTP-Versand. Der Test umfasst archivierte Termine, Vereinsgrenzen, ungültige Bestätigungen, nachträgliche Anmeldungen und Wiederholungsversuche. Produktionsbuild mit `npm run build`. Für die geänderten JS- und JSX-Dateien wurde ESLint 9 mit JSX und den Regeln no-dupe-keys, no-unreachable, no-redeclare und no-const-assign ausgeführt.
