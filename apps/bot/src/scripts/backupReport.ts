/**
 * Baut aus den Rohdaten der Discord-API einen lesbaren Bericht.
 *
 * Bewusst getrennt von backup.ts und ohne Netzwerkzugriff: Das Aufbereiten ist
 * der Teil mit Logik (Rechte dekodieren, Kanalbaum zusammensetzen, Ausnahmen
 * den Rollen zuordnen) und damit der Teil, der sich testen laesst.
 */

import { PermissionsBitField } from "discord.js";

export interface Role {
  id: string;
  name: string;
  color: number;
  hoist: boolean;
  position: number;
  permissions: string;
  managed: boolean;
  mentionable: boolean;
}

export interface Overwrite {
  id: string;
  type: number; // 0 = Rolle, 1 = Mitglied
  allow: string;
  deny: string;
}

export interface Channel {
  id: string;
  name: string;
  type: number;
  position?: number;
  parent_id?: string | null;
  topic?: string | null;
  nsfw?: boolean;
  rate_limit_per_user?: number;
  bitrate?: number;
  user_limit?: number;
  permission_overwrites?: Overwrite[];
}

export interface Member {
  user?: { id: string; username: string; global_name?: string | null };
  nick?: string | null;
  roles: string[];
  joined_at?: string;
}

export interface Guild {
  id: string;
  name: string;
  owner_id: string;
  mfa_level: number;
  verification_level: number;
  features?: string[];
}

export interface Webhook {
  id: string;
  name?: string | null;
  channel_id: string;
  user?: { username: string };
}

export interface AuditLog {
  audit_log_entries?: Array<{
    id: string;
    action_type: number;
    user_id: string | null;
    target_id: string | null;
    reason?: string;
  }>;
  users?: Array<{ id: string; username: string }>;
}

export interface ReportInput {
  guild: Guild;
  roles: Role[];
  channels: Channel[];
  /** Leer, wenn der Intent SERVER MEMBERS fehlt. */
  members: Member[];
  /** Grund, falls die Mitgliederliste nicht gelesen werden konnte. */
  membersMissing?: string | null;
  webhooks?: Webhook[] | null;
  auditLog?: AuditLog | null;
  erzeugt: string;
}

/** Rechte, mit denen sich ein Server beschaedigen laesst. */
export const CRITICAL: readonly string[] = [
  "Administrator",
  "ManageGuild",
  "ManageRoles",
  "ManageChannels",
  "ManageWebhooks",
  "ManageGuildExpressions",
  "BanMembers",
  "KickMembers",
  "ManageMessages",
  "MentionEveryone",
];

export const CHANNEL_TYPES: Record<number, string> = {
  0: "Text",
  2: "Sprache",
  4: "Kategorie",
  5: "Ankuendigungen",
  13: "Buehne",
  15: "Forum",
  16: "Medien",
};

/** Dekodiert eine Rechte-Bitmaske in Namen. Unlesbare Werte gehen nicht verloren. */
export function permissionNames(bits: string): string[] {
  try {
    return new PermissionsBitField(BigInt(bits)).toArray();
  } catch {
    return [`<unlesbar: ${bits}>`];
  }
}

/** Trennt dekodierte Rechte in kritische und uebrige. */
export function splitCritical(bits: string): { critical: string[]; other: string[] } {
  const names = permissionNames(bits);
  return {
    critical: names.filter((n) => CRITICAL.includes(n)),
    other: names.filter((n) => !CRITICAL.includes(n)),
  };
}

export function buildReport(input: ReportInput): string {
  const { guild, roles, channels, members, membersMissing, webhooks, auditLog } = input;
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const memberById = new Map(members.map((m) => [m.user?.id ?? "", m]));
  const haveMembers = !membersMissing;
  const L: string[] = [];

  const describeHolder = (o: Overwrite): string =>
    o.type === 0
      ? `Rolle ${roleById.get(o.id)?.name ?? o.id}`
      : `Mitglied ${memberById.get(o.id)?.user?.username ?? o.id}`;

  // --- Kopf ------------------------------------------------------------------
  L.push(`# Discord-Sicherung — ${guild.name}`, "");
  L.push(`Erzeugt: ${input.erzeugt}`, "");
  const ownerName = memberById.get(guild.owner_id)?.user?.username;
  L.push(`- Server-ID: \`${guild.id}\``);
  L.push(`- Inhaber: \`${guild.owner_id}\`${ownerName ? ` (${ownerName})` : ""}`);
  L.push(`- 2FA-Pflicht fuer Moderation: ${guild.mfa_level === 1 ? "ja" : "**nein**"}`);
  L.push(`- Verifizierungsstufe: ${guild.verification_level}`);
  if (membersMissing) {
    L.push("");
    L.push(
      `> Ohne Mitgliederliste (${membersMissing}). Die Zuordnung Rolle→Person ` +
        "fehlt daher. Im Entwicklerportal unter Bot den Schalter " +
        "SERVER MEMBERS INTENT aktivieren und erneut ausfuehren.",
    );
  }
  L.push("");

  // --- Rollen ----------------------------------------------------------------
  L.push("## Rollen", "");
  L.push("Von oben nach unten in der Rangfolge. Kritische Rechte sind **fett**.", "");
  for (const r of [...roles].sort((a, b) => b.position - a.position)) {
    const { critical, other } = splitCritical(r.permissions);
    L.push(`### ${r.name}${r.managed ? " _(von einer Integration verwaltet)_" : ""}`);
    L.push(
      `- ID: \`${r.id}\`  ·  Position: ${r.position}  ·  Farbe: #${r.color
        .toString(16)
        .padStart(6, "0")}`,
    );
    L.push(
      `- getrennt angezeigt: ${r.hoist ? "ja" : "nein"}  ·  erwaehnbar: ${
        r.mentionable ? "ja" : "nein"
      }`,
    );
    if (haveMembers) {
      L.push(`- Mitglieder mit dieser Rolle: ${members.filter((m) => m.roles.includes(r.id)).length}`);
    }
    if (critical.length) L.push(`- **Kritisch: ${critical.join(", ")}**`);
    L.push(`- Weitere Rechte: ${other.length ? other.join(", ") : "keine"}`);
    L.push(`- Rechte-Bitmaske: \`${r.permissions}\``);
    L.push("");
  }

  // --- Kanaele ---------------------------------------------------------------
  L.push("## Kanaele", "");
  const byPosition = (a: Channel, b: Channel): number => (a.position ?? 0) - (b.position ?? 0);

  const renderChannel = (c: Channel): void => {
    L.push(`- **${c.name}** · ${CHANNEL_TYPES[c.type] ?? `Typ ${c.type}`} · \`${c.id}\``);
    if (c.topic) L.push(`  - Thema: ${c.topic}`);
    if (c.nsfw) L.push(`  - NSFW: ja`);
    if (c.rate_limit_per_user) L.push(`  - Langsamer Modus: ${c.rate_limit_per_user}s`);
    if (c.bitrate) L.push(`  - Bitrate: ${c.bitrate}`);
    if (c.user_limit) L.push(`  - Nutzerlimit: ${c.user_limit}`);
    const ow = c.permission_overwrites ?? [];
    if (ow.length) {
      L.push(`  - Berechtigungs-Ausnahmen:`);
      for (const o of ow) {
        const allow = permissionNames(o.allow);
        const deny = permissionNames(o.deny);
        L.push(`    - ${describeHolder(o)}`);
        if (allow.length) L.push(`      - erlaubt: ${allow.join(", ")}`);
        if (deny.length) L.push(`      - verweigert: ${deny.join(", ")}`);
      }
    }
  };

  const categories = channels.filter((c) => c.type === 4).sort(byPosition);
  for (const cat of categories) {
    L.push(`### ${cat.name} _(Kategorie, \`${cat.id}\`)_`, "");
    const ow = cat.permission_overwrites ?? [];
    if (ow.length) {
      L.push("Ausnahmen der Kategorie:");
      for (const o of ow) {
        const allow = permissionNames(o.allow);
        const deny = permissionNames(o.deny);
        L.push(
          `- ${describeHolder(o)}` +
            (allow.length ? ` · erlaubt: ${allow.join(", ")}` : "") +
            (deny.length ? ` · verweigert: ${deny.join(", ")}` : ""),
        );
      }
      L.push("");
    }
    for (const c of channels.filter((c) => c.parent_id === cat.id).sort(byPosition)) {
      renderChannel(c);
    }
    L.push("");
  }

  const loose = channels.filter((c) => c.type !== 4 && !c.parent_id).sort(byPosition);
  if (loose.length) {
    L.push("### Ohne Kategorie", "");
    for (const c of loose) renderChannel(c);
    L.push("");
  }

  // --- Webhooks --------------------------------------------------------------
  if (webhooks) {
    L.push("## Webhooks", "");
    L.push(
      webhooks.length
        ? "Pruefen, ob hier etwas steht, das niemand angelegt hat — ein eigener " +
            "Webhook ist ein verbreiteter Weg, Zugriff zu behalten."
        : "Keine vorhanden.",
      "",
    );
    for (const h of webhooks) {
      L.push(
        `- ${h.name ?? "(ohne Namen)"} · Kanal \`${h.channel_id}\` · angelegt von ` +
          `${h.user?.username ?? "unbekannt"} · \`${h.id}\``,
      );
    }
    L.push("");
  }

  // --- Audit-Log -------------------------------------------------------------
  if (auditLog) {
    const userById = new Map((auditLog.users ?? []).map((u) => [u.id, u.username]));
    const entries = auditLog.audit_log_entries ?? [];
    L.push("## Audit-Log, die letzten Eintraege", "");
    L.push(
      "Discord haelt das Audit-Log nur 90 Tage. Bei einem uebernommenen Konto " +
        "ist das die Quelle dafuer, was bereits geaendert wurde.",
      "",
    );
    L.push("| Aktion | ausgefuehrt von | Ziel | Grund |", "|---|---|---|---|");
    for (const e of entries.slice(0, 100)) {
      const who = e.user_id ? userById.get(e.user_id) ?? e.user_id : "—";
      L.push(`| ${e.action_type} | ${who} | ${e.target_id ?? "—"} | ${e.reason ?? ""} |`);
    }
    L.push("");
  }

  // --- Wer darf zu viel ------------------------------------------------------
  if (haveMembers) {
    L.push("## Mitglieder mit kritischen Rollen", "");
    const critRoles = roles
      .filter((r) => splitCritical(r.permissions).critical.length > 0)
      .sort((a, b) => b.position - a.position);
    if (!critRoles.length) L.push("Keine Rolle traegt kritische Rechte.", "");
    for (const r of critRoles) {
      const holders = members.filter((m) => m.roles.includes(r.id));
      L.push(`### ${r.name} (${holders.length})`);
      for (const m of holders) {
        L.push(`- ${m.user?.username ?? m.user?.id}${m.nick ? ` (${m.nick})` : ""} · \`${m.user?.id}\``);
      }
      L.push("");
    }
  }

  // --- Grenzen ---------------------------------------------------------------
  L.push("## Beim Wiederherstellen beachten", "");
  L.push(
    "- IDs lassen sich nicht erhalten. Neu angelegte Rollen und Kanaele bekommen " +
      "neue IDs; `ADMIN_DISCORD_ROLE_ID`, `OFFICER_ROLE_IDS`, `RAID_CHANNEL_ID` " +
      "und `OFFICER_CHANNEL_ID` muessen danach neu gesetzt werden.",
  );
  L.push(
    "- Ein Bot kann nur Rollen anlegen und vergeben, die **unter** seiner eigenen " +
      "hoechsten Rolle liegen, und keine Rechte vergeben, die er selbst nicht hat.",
  );
  L.push("- `@everyone` existiert immer und wird geaendert, nicht angelegt.");
  L.push("- Von Integrationen verwaltete Rollen (oben markiert) legt deren Bot selbst an.");
  L.push("- Nachrichten, Threads und Anhaenge sind hier **nicht** enthalten.");
  L.push("");

  return L.join("\n");
}
