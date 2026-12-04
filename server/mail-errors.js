export function mailError(code, message) {
  return Object.assign(new Error(message), { code, publicMessage: message })
}

// Raw SMTP/SQL errors may contain credentials, recipients or row values.
export function mailFailure(error) {
  const code = error?.code
  if (error?.publicMessage) return { code, error: error.publicMessage }
  const messages = {
    '42P01': 'Die Versandtabellen fehlen. Bitte die Migration 20261103_complete_mail_queue_repair.sql in Supabase ausführen.',
    PGRST205: 'Die Versandtabellen fehlen im API-Schema. Bitte die Mail-Migration ausführen und den PostgREST-Schemacache neu laden.',
    '42883': 'Eine Versandfunktion fehlt. Bitte die Mail-Migrationen in Supabase ausführen.',
    PGRST202: 'Eine Versandfunktion fehlt im API-Schema. Bitte die Mail-Migrationen ausführen und den Schemacache neu laden.',
    '42703': 'Eine benötigte Datenbankspalte fehlt. Bitte Termin-, Teilnehmerstatus- und Mail-Migrationen prüfen.',
    PGRST204: 'Eine benötigte Datenbankspalte fehlt im API-Schema. Bitte die Migrationen anwenden und den Schemacache neu laden.',
    '22023': 'Die Bestätigung kann für diese Anmeldung nicht nachgeholt werden. Vereinszuordnung, Anmeldestatus, Terminarchiv und Check-in-Grundlage prüfen.',
    '42501': 'Der Server darf die Versanddaten nicht lesen oder schreiben. SUPABASE_SERVICE_ROLE_KEY und Datenbankberechtigungen prüfen.',
    EAUTH: 'Die SMTP-Anmeldung wurde abgelehnt. SMTP_USER und SMTP_PASS in Vercel prüfen.',
    SMTP_CONFIG: 'Die SMTP-Konfiguration ist unvollständig oder ungültig. SMTP_HOST, SMTP_PORT, SMTP_USER und SMTP_PASS in Vercel prüfen.',
    APP_URL_CONFIG: 'Die öffentliche App-Adresse fehlt oder ist ungültig. APP_URL oder die unterstützte Produktions-URL in Vercel prüfen und neu bereitstellen.',
    EDNS: 'Der SMTP-Servername konnte nicht aufgelöst werden. SMTP_HOST prüfen.',
    ECONNECTION: 'Die Verbindung zum SMTP-Server ist fehlgeschlagen. Host, Port und TLS prüfen.',
    ESOCKET: 'Die sichere SMTP-Verbindung ist fehlgeschlagen. Host, Port und TLS prüfen.',
    ETIMEDOUT: 'Die SMTP-Verbindung hat das Zeitlimit überschritten. Den Versandstatus vor einem weiteren Versuch prüfen.',
    EENVELOPE: 'Der SMTP-Server hat Absender oder Empfänger abgelehnt.',
    EMESSAGE: 'Der SMTP-Server hat die Nachricht abgelehnt.',
    ESMTP: 'Der SMTP-Server hat die Anfrage abgelehnt.',
    CHECKIN_TOKEN_INVALID: 'Der Check-in-QR-Code dieser Anmeldung fehlt oder ist ungültig.',
    MAIL_DATA: 'Anmeldung oder Impftermin konnte für den Versand nicht geprüft werden.',
    MAIL_BUILD: 'Die Bestätigung konnte aus den vorhandenen Anmeldedaten nicht erstellt werden.',
    INTERRUPTED: 'Der Versandlauf wurde unterbrochen. Zustellung anhand des SMTP-Protokolls prüfen; kein automatischer Neuversand.',
    MAIL_FAILURE: 'Die Zustellung konnte nicht bestätigt werden. Versandstatus und Serverprotokoll prüfen.'
  }
  return { code: Object.hasOwn(messages, code) ? code : 'MAIL_ERROR', error: messages[code] || 'Die E-Mail-Anfrage ist fehlgeschlagen. Versandstatus und Serverprotokoll prüfen.' }
}
