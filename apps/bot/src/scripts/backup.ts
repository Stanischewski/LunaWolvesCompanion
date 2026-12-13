/**
 * Sichert den Aufbau des Discord-Servers in zwei Dateien: die Rohdaten als
 * JSON und einen lesbaren Bericht als Markdown.
 *
 *   pnpm --filter @guild/bot backup
 *   pnpm --filter @guild/bot backup -- --out /pfad/zum/ordner
 *
 * Gelesen wird nur ueber die REST-API — ohne Gateway-Verbindung und ohne
 * Intents. Das Skript schreibt ausschliesslich lokale Dateien und veraendert
 * am Server nichts.
 *
 * Es importiert bewusst NICHT ../config.js: die verlangt per requireEnv auch
 * LUNA_GUILD_ID und BOT_SECRET. Ein Backup soll nicht an einer Variable
 * scheitern, die es nicht braucht — am wenigsten dann, wenn es eilt.
 */

import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { REST, Routes } from "discord.js";
import {
  buildReport,
  type AuditLog,
  type Channel,
  type Guild,
  type Member,
  type Role,
  type Webhook,
} from "./backupReport.js";

/** Liest einen Endpunkt und haelt fehlende Rechte fest, statt abzubrechen. */
async function tryFetch<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`  [uebersprungen] ${label}: ${reason}`);
    return { ok: false, reason };
  }
}

async function main(): Promise<void> {
  const token = process.env.DISCORD_BOT_TOKEN;
  const guildId = process.env.DISCORD_GUILD_ID;
  if (!token) throw new Error("DISCORD_BOT_TOKEN ist nicht gesetzt.");
  if (!guildId) throw new Error("DISCORD_GUILD_ID ist nicht gesetzt.");

  const outArg = process.argv.indexOf("--out");
  const outDir = resolve(outArg !== -1 ? process.argv[outArg + 1] ?? "backups" : "backups");
  await mkdir(outDir, { recursive: true });

  const rest = new REST({ version: "10" }).setToken(token);
  console.log(`Server ${guildId} wird gelesen ...`);

  // Rollen und Kanaele genuegen schon der Basis-Zugriff des Bots.
  const guild = (await rest.get(Routes.guild(guildId))) as Guild;
  const roles = (await rest.get(Routes.guildRoles(guildId))) as Role[];
  const channels = (await rest.get(Routes.guildChannels(guildId))) as Channel[];
  console.log(`  ${guild.name}: ${roles.length} Rollen, ${channels.length} Kanaele`);

  // Alles Folgende haengt an zusaetzlichen Rechten. Fehlt eines, wird das
  // vermerkt und das Backup laeuft weiter — ein unvollstaendiges Backup ist
  // besser als keines.
  const emojis = await tryFetch("Emojis", () => rest.get(Routes.guildEmojis(guildId)));
  const stickers = await tryFetch("Sticker", () => rest.get(Routes.guildStickers(guildId)));
  const webhooks = await tryFetch("Webhooks (braucht Webhooks verwalten)", () =>
    rest.get(Routes.guildWebhooks(guildId)),
  );
  const invites = await tryFetch("Einladungen (braucht Server verwalten)", () =>
    rest.get(Routes.guildInvites(guildId)),
  );
  const bans = await tryFetch("Bans (braucht Mitglieder bannen)", () =>
    rest.get(`${Routes.guildBans(guildId)}?limit=1000`),
  );
  const auditLog = await tryFetch("Audit-Log (braucht Audit-Log einsehen)", () =>
    rest.get(`${Routes.guildAuditLog(guildId)}?limit=100`),
  );

  // Mitglieder brauchen den privilegierten Intent SERVER MEMBERS. Ohne ihn
  // fehlt die Zuordnung "wer hatte welche Rolle" — der Teil, der sich am
  // schlechtesten erraten laesst.
  const members: Member[] = [];
  let membersMissing: string | null = null;
  try {
    let after = "0";
    for (;;) {
      const page = (await rest.get(
        `${Routes.guildMembers(guildId)}?limit=1000&after=${after}`,
      )) as Member[];
      members.push(...page);
      if (page.length < 1000) break;
      const last = page[page.length - 1]?.user?.id;
      if (!last || last === after) break;
      after = last;
    }
    console.log(`  ${members.length} Mitglieder mit Rollenzuordnung`);
  } catch (err) {
    membersMissing = err instanceof Error ? err.message : String(err);
    console.warn(
      `  [uebersprungen] Mitglieder: ${membersMissing}\n` +
        "      Falls das an Rechten liegt: im Entwicklerportal unter Bot den\n" +
        "      Schalter SERVER MEMBERS INTENT aktivieren und erneut ausfuehren.",
    );
  }

  const erzeugt = new Date().toISOString();
  const stamp = erzeugt.replace(/[:.]/g, "-");
  const base = `discord-backup-${guild.name.replace(/[^\w-]+/g, "_")}-${stamp}`;

  const jsonPath = join(outDir, `${base}.json`);
  await writeFile(
    jsonPath,
    JSON.stringify(
      {
        erzeugt,
        hinweis:
          "Rohdaten der Discord-REST-API. Rollen- und Kanal-IDs lassen sich beim " +
          "Wiederherstellen nicht erhalten; Verweise darauf muessen danach neu gesetzt werden.",
        guild,
        roles,
        channels,
        emojis: emojis.ok ? emojis.data : { fehlt: emojis.reason },
        stickers: stickers.ok ? stickers.data : { fehlt: stickers.reason },
        webhooks: webhooks.ok ? webhooks.data : { fehlt: webhooks.reason },
        invites: invites.ok ? invites.data : { fehlt: invites.reason },
        bans: bans.ok ? bans.data : { fehlt: bans.reason },
        auditLog: auditLog.ok ? auditLog.data : { fehlt: auditLog.reason },
        members: membersMissing ? { fehlt: membersMissing } : members,
      },
      null,
      2,
    ),
    "utf8",
  );

  const mdPath = join(outDir, `${base}.md`);
  await writeFile(
    mdPath,
    buildReport({
      erzeugt,
      guild,
      roles,
      channels,
      members,
      membersMissing,
      webhooks: webhooks.ok ? (webhooks.data as Webhook[]) : null,
      auditLog: auditLog.ok ? (auditLog.data as AuditLog) : null,
    }),
    "utf8",
  );

  console.log("");
  console.log("Fertig:");
  console.log(`  ${jsonPath}`);
  console.log(`  ${mdPath}`);
  if (membersMissing) {
    console.log("");
    console.log("Ohne Mitgliederliste — die Zuordnung Rolle→Person fehlt also.");
  }
}

main().catch((err) => {
  console.error(`\nBackup fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
