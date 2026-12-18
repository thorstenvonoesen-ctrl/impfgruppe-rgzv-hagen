# Noch nicht angemeldete Teilnehmer erinnern

Der Button öffnet die Vorschau für den ausgewählten Impftermin. Erst die Bestätigung legt den einmaligen Versandauftrag an. Nach zehn Minuten oder bei einer geänderten Empfängerliste muss die Vorschau erneuert werden.

## Auswahl und Zählweise

- Frühere Teilnehmer sind eindeutige Kontaktgruppen mit Check-in und Status `completed` oder `bar_registered` bei einem vergangenen regulären Termin desselben Vereins. Archivierte Termine zählen mit. Maßgeblich ist die Berliner Uhrzeit, bei fehlender Uhrzeit der Ablauf des Kalendertags.
- E-Mail-Adressen werden getrimmt und kleingeschrieben. Die Anmeldungs-ID gilt nur für einen Termin. Als ergänzenden Abgleich bei Adresswechseln nutzt die Auswahl den vollständigen Namen mit gültiger TSK-Betriebsnummer. Diese Kombination ist keine garantierte Personen-ID.
- Jede zusätzliche frühere Teilnahme innerhalb einer Gruppe zählt als Dublette. Bereits angemeldet zählt nur Gruppen mit gültiger Anmeldung zum Zieltermin. Eine Stornierung sperrt den Versand nicht.
- Pro verbleibender Gruppe zählt die jüngste gültige E-Mail-Adresse einmal. Gruppen ohne gültige Adresse entfallen. Bei mehreren Namen für dasselbe Postfach enthält die Vorschau alle zugehörigen Namen und die E-Mail eine neutrale Anrede.

## Schutz vor Fehlversand

Die API prüft die Vereinsberechtigung und gibt zur Auswahl nur Zähler und Namen zurück. Die signierte Vorschau bindet Verein, Termin und Empfänger. Vor jeder Zustellung einschließlich Wiederholungsversuchen prüft der Server die Auswahl erneut. Änderungen können die tatsächliche Versandzahl verkleinern. Die erneute Abfrage der Vereinshistorie pro Nachricht erhöht bei großen Vereinen den Datenbankaufwand.

Die vorhandenen Versandprüfungen und die Sperre gegen einen zweiten Rundversand bleiben aktiv. Das Anmeldeformular prüft die Datenschutzzustimmung im Browser. Das aktuelle Schema speichert keine separate Einwilligung für diese Rundmail. Die Migration `20260802_remove_season_campaigns.sql` entfernte die früheren Saisonmail-Einstellungen. Eine individuelle Einwilligung lässt sich daraus nicht nachweisen.

## Prüfung

`npm test` prüft unter anderem Adresswechsel und gemeinsame Postfächer. `node tests/mail-campaign.integration.mjs` benötigt die lokale PGlite-Testinstallation unter `tmp/vaccination-db-deps` und simuliert den SMTP-Versand. Der Test umfasst archivierte Termine, Vereinsgrenzen, ungültige Bestätigungen, nachträgliche Anmeldungen und Wiederholungsversuche. Produktionsbuild mit `npm run build`. Für die geänderten JS- und JSX-Dateien wurde ESLint 9 mit JSX und den Regeln no-dupe-keys, no-unreachable, no-redeclare und no-const-assign ausgeführt.
