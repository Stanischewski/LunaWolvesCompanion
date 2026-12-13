import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReport,
  permissionNames,
  splitCritical,
  type ReportInput,
} from "./backupReport.js";

// Administrator = 1 << 3, ManageChannels = 1 << 4, ViewChannel = 1 << 10,
// SendMessages = 1 << 11
const ADMIN = String(1n << 3n);
const MANAGE_CHANNELS = String(1n << 4n);
const VIEW_CHANNEL = String(1n << 10n);
const SEND_MESSAGES = String(1n << 11n);
const HARMLESS = String((1n << 10n) | (1n << 11n));

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    erzeugt: "2026-12-13T10:00:00.000Z",
    guild: {
      id: "100",
      name: "Luna Wolves",
      owner_id: "900",
      mfa_level: 0,
      verification_level: 1,
    },
    roles: [
      { id: "1", name: "@everyone", color: 0, hoist: false, position: 0, permissions: HARMLESS, managed: false, mentionable: false },
      { id: "2", name: "Officer", color: 0x3498db, hoist: true, position: 5, permissions: MANAGE_CHANNELS, managed: false, mentionable: true },
      { id: "3", name: "Gildenmeister", color: 0xe74c3c, hoist: true, position: 9, permissions: ADMIN, managed: false, mentionable: false },
      { id: "4", name: "LunaBot", color: 0, hoist: false, position: 7, permissions: MANAGE_CHANNELS, managed: true, mentionable: false },
    ],
    channels: [
      { id: "10", name: "Allgemein", type: 4, position: 0 },
      { id: "11", name: "chat", type: 0, position: 0, parent_id: "10", topic: "Plauderei" },
      { id: "12", name: "officer-intern", type: 0, position: 1, parent_id: "10", nsfw: false, rate_limit_per_user: 5,
        permission_overwrites: [
          { id: "1", type: 0, allow: "0", deny: VIEW_CHANNEL },
          { id: "2", type: 0, allow: VIEW_CHANNEL, deny: "0" },
          { id: "901", type: 1, allow: SEND_MESSAGES, deny: "0" },
        ] },
      { id: "13", name: "regeln", type: 0, position: 3 },
    ],
    members: [
      { user: { id: "900", username: "gruender" }, roles: ["3"] },
      { user: { id: "901", username: "zweiter_officer" }, nick: "Zwei", roles: ["2"] },
      { user: { id: "902", username: "mitglied" }, roles: [] },
    ],
    membersMissing: null,
    webhooks: null,
    auditLog: null,
    ...over,
  };
}

test("dekodiert Rechte-Bitmasken in Namen", () => {
  assert.deepEqual(permissionNames(ADMIN), ["Administrator"]);
  assert.ok(permissionNames(HARMLESS).includes("ViewChannel"));
  assert.ok(permissionNames(HARMLESS).includes("SendMessages"));
});

test("eine unlesbare Bitmaske geht nicht verloren", () => {
  const out = permissionNames("keine-zahl");
  assert.equal(out.length, 1);
  assert.match(out[0]!, /unlesbar: keine-zahl/);
});

test("trennt kritische von harmlosen Rechten", () => {
  assert.deepEqual(splitCritical(ADMIN).critical, ["Administrator"]);
  assert.deepEqual(splitCritical(HARMLESS).critical, []);
  assert.ok(splitCritical(HARMLESS).other.length >= 2);
  assert.deepEqual(splitCritical(MANAGE_CHANNELS).critical, ["ManageChannels"]);
});

test("Rollen stehen nach Rangfolge absteigend", () => {
  const md = buildReport(input());
  const order = ["Gildenmeister", "LunaBot", "Officer", "@everyone"].map((n) =>
    md.indexOf(`### ${n}`),
  );
  assert.ok(order.every((i) => i !== -1), "jede Rolle kommt vor");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "Reihenfolge ist absteigend nach position");
});

test("markiert kritische Rechte und zaehlt Traeger", () => {
  const md = buildReport(input());
  assert.match(md, /\*\*Kritisch: Administrator\*\*/);
  assert.match(md, /\*\*Kritisch: ManageChannels\*\*/);
  // @everyone traegt nichts Kritisches
  const everyone = md.slice(md.indexOf("### @everyone"));
  assert.ok(!everyone.includes("**Kritisch"), "@everyone wird nicht als kritisch markiert");
  assert.match(md, /Mitglieder mit dieser Rolle: 1/);
});

test("kennzeichnet von Integrationen verwaltete Rollen", () => {
  assert.match(buildReport(input()), /### LunaBot _\(von einer Integration verwaltet\)_/);
});

test("baut den Kanalbaum mit Kategorie und Kindern", () => {
  const md = buildReport(input());
  const cat = md.indexOf("### Allgemein _(Kategorie");
  const chat = md.indexOf("**chat**");
  const officer = md.indexOf("**officer-intern**");
  assert.ok(cat !== -1 && chat !== -1 && officer !== -1);
  assert.ok(cat < chat && chat < officer, "Kinder folgen der Kategorie, nach position sortiert");
  assert.match(md, /Thema: Plauderei/);
  assert.match(md, /Langsamer Modus: 5s/);
});

test("Kanaele ohne Kategorie landen im eigenen Abschnitt", () => {
  const md = buildReport(input());
  const section = md.indexOf("### Ohne Kategorie");
  assert.ok(section !== -1);
  assert.ok(md.indexOf("**regeln**") > section);
});

test("loest Ausnahmen zu Rollen- und Mitgliedsnamen auf", () => {
  const md = buildReport(input());
  assert.match(md, /Rolle @everyone/);
  assert.match(md, /verweigert: ViewChannel/);
  assert.match(md, /Rolle Officer/);
  assert.match(md, /erlaubt: ViewChannel/);
  // Typ 1 ist ein Mitglied, nicht eine Rolle
  assert.match(md, /Mitglied zweiter_officer/);
});

test("eine unbekannte Ausnahme-ID wird als ID ausgegeben statt zu verschwinden", () => {
  const i = input();
  i.channels[2]!.permission_overwrites = [{ id: "99999", type: 0, allow: VIEW_CHANNEL, deny: "0" }];
  assert.match(buildReport(i), /Rolle 99999/);
});

/** Schneidet genau einen `## `-Abschnitt heraus, nicht den Rest der Datei. */
function section(md: string, heading: string): string {
  const start = md.indexOf(heading);
  assert.notEqual(start, -1, `Abschnitt fehlt: ${heading}`);
  const next = md.indexOf("\n## ", start + heading.length);
  return next === -1 ? md.slice(start) : md.slice(start, next);
}

test("listet Mitglieder mit kritischen Rollen auf", () => {
  const md = buildReport(input());
  const sec = section(md, "## Mitglieder mit kritischen Rollen");
  assert.match(sec, /### Gildenmeister \(1\)/);
  assert.match(sec, /gruender/);
  assert.match(sec, /### Officer \(1\)/);
  assert.match(sec, /zweiter_officer \(Zwei\)/);
  assert.ok(!sec.includes("@everyone"), "@everyone traegt nichts Kritisches");
  assert.ok(!sec.includes("LunaBot") || sec.includes("### LunaBot"), "verwaltete Rolle erscheint nur als eigene Ueberschrift");
});

test("nennt den Inhaber mit Namen, wenn die Mitgliederliste vorliegt", () => {
  assert.match(buildReport(input()), /Inhaber: `900` \(gruender\)/);
});

test("warnt, wenn die 2FA-Pflicht aus ist", () => {
  assert.match(buildReport(input()), /2FA-Pflicht fuer Moderation: \*\*nein\*\*/);
  const on = input();
  on.guild.mfa_level = 1;
  assert.match(buildReport(on), /2FA-Pflicht fuer Moderation: ja/);
});

test("ohne Mitgliederliste: Hinweis statt stiller Luecke", () => {
  const md = buildReport(input({ members: [], membersMissing: "Missing Access" }));
  assert.match(md, /Ohne Mitgliederliste \(Missing Access\)/);
  assert.match(md, /SERVER MEMBERS INTENT/);
  assert.ok(!md.includes("Mitglieder mit dieser Rolle:"), "keine irrefuehrende Null-Zaehlung");
  assert.ok(!md.includes("## Mitglieder mit kritischen Rollen"));
  // Der Kanalbaum muss trotzdem vollstaendig sein.
  assert.match(md, /\*\*officer-intern\*\*/);
  // Die Mitglieds-Ausnahme faellt auf die ID zurueck.
  assert.match(md, /Mitglied 901/);
});

test("Webhook-Abschnitt weist auf fremde Eintraege hin", () => {
  const md = buildReport(
    input({ webhooks: [{ id: "77", name: "Unbekannt", channel_id: "11", user: { username: "angreifer" } }] }),
  );
  assert.match(md, /## Webhooks/);
  assert.match(md, /Unbekannt · Kanal `11` · angelegt von angreifer/);
  assert.match(md, /Zugriff zu behalten/);
});

test("leere Webhook-Liste wird als solche benannt", () => {
  const md = buildReport(input({ webhooks: [] }));
  assert.match(md, /## Webhooks/);
  assert.match(md, /Keine vorhanden/);
});

test("Audit-Log wird als Tabelle mit aufgeloesten Namen ausgegeben", () => {
  const md = buildReport(
    input({
      auditLog: {
        audit_log_entries: [
          { id: "1", action_type: 30, user_id: "900", target_id: "3", reason: "Rolle angelegt" },
          { id: "2", action_type: 10, user_id: null, target_id: null },
        ],
        users: [{ id: "900", username: "gruender" }],
      },
    }),
  );
  assert.match(md, /## Audit-Log/);
  assert.match(md, /\| 30 \| gruender \| 3 \| Rolle angelegt \|/);
  assert.match(md, /\| 10 \| — \| — \|  \|/);
});

test("Abschnitte ohne Daten erscheinen gar nicht", () => {
  const md = buildReport(input());
  assert.ok(!md.includes("## Webhooks"));
  assert.ok(!md.includes("## Audit-Log"));
});

test("die Grenzen des Wiederherstellens stehen drin", () => {
  const md = buildReport(input());
  assert.match(md, /OFFICER_ROLE_IDS/);
  assert.match(md, /unter\*\* seiner eigenen/);
  assert.match(md, /Nachrichten, Threads und Anhaenge sind hier \*\*nicht\*\* enthalten/);
});
