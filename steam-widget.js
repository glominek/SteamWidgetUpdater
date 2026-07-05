// Steam → Discord Widget Updater
// GitHub Actions – CommonJS

const { readFile, access } = require("fs/promises");
const path = require("path");

const { STEAM_API_KEY, STEAM_ID, BOT_TOKEN, APPLICATION_ID, DISCORD_USER_ID } = process.env;

for (const s of ["STEAM_API_KEY","STEAM_ID","BOT_TOKEN","APPLICATION_ID","DISCORD_USER_ID"]) {
    if (!process.env[s]) throw new Error(`Missing secret: ${s}`);
}

const ICONS_DIR = path.resolve(__dirname, "icons");

// Prahy pro výběr ikonky – vždy nejvyšší který nepřesáhne hodnotu
const THRESHOLDS = {
    // level: každý level zvlášť 0-1090
    level: (function() {
        const t = [];
        for (let i = 0; i <= 1090; i++) t.push(i);
        return t;
    })(),
    // since: 1-22 po roce
    since: (function() {
        const t = [];
        for (let i = 1; i <= 22; i++) t.push(i);
        return t;
    })(),
    // game: Steam game collector badge tiers
    game: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 3000, 4000, 5000,
           10000, 15000, 20000, 25000, 30000, 35000, 40000],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(msg) { console.log(`[${new Date().toISOString()}] ${msg}`); }
function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

// Formátuje číslo s mezerou jako oddělovačem tisíců (2681 -> "2 681")
function formatThousands(n) {
    return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

// Formátuje minuty na hodiny s 1 desetinným místem (75762 min -> "1 262.7")
function formatHoursDecimal(totalMinutes) {
    const [intPart, decPart] = (totalMinutes / 60).toFixed(1).split(".");
    return `${formatThousands(intPart)}.${decPart}`;
}

async function steamFetch(url, retries = 3) {
    let lastErr;
    for (let i = 1; i <= retries; i++) {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Steam ${res.status}: ${await res.text()}`);
            return await res.json();
        } catch (err) {
            lastErr = err;
            if (i < retries) await delay(1500);
        }
    }
    throw lastErr;
}

function pickThreshold(value, thresholds) {
    let picked = thresholds[0];
    for (const t of thresholds) {
        if (value >= t) picked = t;
        else break;
    }
    return picked;
}

// ---------------------------------------------------------------------------
// Discord App Assets
// ---------------------------------------------------------------------------

const DISCORD = "https://discord.com/api/v10";
const AUTH    = { Authorization: `Bot ${BOT_TOKEN}` };

async function listAssets() {
    const res = await fetch(`${DISCORD}/applications/${APPLICATION_ID}/assets`, { headers: AUTH });
    if (!res.ok) { log(`listAssets failed (${res.status})`); return []; }
    return res.json();
}

async function deleteAsset(id) {
    await fetch(`${DISCORD}/applications/${APPLICATION_ID}/assets/${id}`,
        { method: "DELETE", headers: AUTH });
}

async function uploadAsset(name, buffer) {
    const res = await fetch(`${DISCORD}/applications/${APPLICATION_ID}/assets`, {
        method: "POST",
        headers: { ...AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({ name, type: "1",
            image: `data:image/png;base64,${buffer.toString("base64")}` }),
    });
    if (!res.ok) { log(`uploadAsset ${name} failed (${res.status})`); return null; }
    return res.json();
}

// ---------------------------------------------------------------------------
// Dynamické ikonky
// ---------------------------------------------------------------------------

async function getDynamicIconUrl(category, value, existingAssets) {
    if (!value || value <= 0) return null;

    const threshold = pickThreshold(value, THRESHOLDS[category]);

    // Steam CDN – game collector badge
    if (category === "game") {
        const url = `https://community.fastly.steamstatic.com/public/images/badges/13_gamecollector/${threshold}_80.png?v=4`;
        log(`  ✓ game: Steam CDN (${threshold}+)`);
        return url;
    }

    // Steam CDN – years of service badge
    if (category === "since") {
        const url = `https://community.fastly.steamstatic.com/public/images/badges/02_years/steamyears${threshold}_80.png`;
        log(`  ✓ since: Steam CDN (${threshold} years)`);
        return url;
    }

    // Level – lokální soubory z repozitáře (icons/level/0.png, 10.png atd.)
    const filePath = path.join(ICONS_DIR, category, `${threshold}.png`);
    try { await access(filePath); }
    catch {
        log(`  ⚠ ikona nenalezena: icons/${category}/${threshold}.png`);
        return null;
    }

    const assetName = `dyn_${category}`;
    const buffer    = await readFile(filePath);

    const old = existingAssets.find(a => a.name === assetName);
    if (old) await deleteAsset(old.id);

    const result = await uploadAsset(assetName, buffer);
    if (!result || !result.id) return null;

    const url = `https://cdn.discordapp.com/app-assets/${APPLICATION_ID}/${result.id}.png`;
    log(`  ✓ level: icons/${category}/${threshold}.png → Discord CDN`);
    return url;
}

// ---------------------------------------------------------------------------
// Steam data
// ---------------------------------------------------------------------------

async function getProfileAge() {
    try {
        const res = await fetch(`https://steamcommunity.com/profiles/${STEAM_ID}/?xml=1`);
        if (!res.ok) return { text: "Unknown", years: 0 };
        const xml   = await res.text();
        const match = xml.match(/<memberSince>(.*?)<\/memberSince>/);
        if (!match) return { text: "Unknown", years: 0 };
        const created = new Date(match[1]);
        if (isNaN(created.getTime())) return { text: "Unknown", years: 0 };
        const now = new Date();
        const msPerYear = 1000 * 60 * 60 * 24 * 365.25;
const decimal   = Math.max((now.getTime() - created.getTime()) / msPerYear, 0);
        return { text: `${decimal.toFixed(1)}y`, years: Math.floor(decimal) };
    } catch {
        return { text: "Unknown", years: 0 };
    }
}

async function updateWidget(payload) {
    const res = await fetch(
        `https://discord.com/api/v9/applications/${APPLICATION_ID}/users/${DISCORD_USER_ID}/identities/0/profile`,
        {
            method: "PATCH",
            headers: { ...AUTH, "Content-Type": "application/json",
                "User-Agent": "DiscordBot (https://github.com/discord/discord-api-docs, 1.0.0)" },
            body: JSON.stringify(payload),
        }
    );
    if (!res.ok) throw new Error(`Discord ${res.status}: ${await res.text()}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
    log("Fetching Steam data...");

    const [summary, owned, recent, level, badges, profileAge] = await Promise.all([
        steamFetch(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${STEAM_API_KEY}&steamids=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}&include_appinfo=1&include_played_free_games=1`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetSteamLevel/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetBadges/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        getProfileAge(),
    ]);

    const player      = summary.response.players[0];
    const games       = owned.response.games        || [];
    const recentGames = recent.response.games       || [];
    const steamLevel  = level.response.player_level || 0;
    const badgeCount  = (badges.response.badges     || []).length;
    const ownedCount  = owned.response.game_count   || games.length;

    const totalMin  = games.reduce((s, g) => s + (g.playtime_forever || 0), 0);
    const recentMin = recentGames.reduce((s, g) => s + (g.playtime_2weeks || 0), 0);
    const mostPlayed = games.reduce((h, c) =>
        (c.playtime_forever || 0) > (h.playtime_forever || 0) ? c : h, games[0] || {});
    const mostPlayedHours = Math.round((mostPlayed.playtime_forever || 0) / 60);
    const mostPlayedHoursDecimal = formatHoursDecimal(mostPlayed.playtime_forever || 0);

    log(`${player.personaname} | Level ${steamLevel} | ${ownedCount} games | ${profileAge.text}`);

    log("Uploading dynamic icons...");
    const existingAssets = await listAssets();
    const [iconLevel, iconSince, iconGame] = await Promise.all([
        getDynamicIconUrl("level", steamLevel,       existingAssets),
        getDynamicIconUrl("since", profileAge.years, existingAssets),
        getDynamicIconUrl("game",  ownedCount,       existingAssets),
    ]);

    const dynamic = [
        { type: 1, name: "display_name", value: player.personaname },
        { type: 1, name: "steam_level",  value: String(steamLevel) },
        { type: 1, name: "most_played",  value: mostPlayed.name || "No Games" },
        { type: 1, name: "most_played_sub", value: mostPlayed.name
            ? `${mostPlayed.name}  •  ${formatThousands(mostPlayedHours)}h`
            : "No Games" },
        { type: 1, name: "most_played_time", value: mostPlayed.name
            ? `${mostPlayed.name} (${mostPlayedHoursDecimal}h)`
            : "" },
        { type: 3, name: "pfp",          value: { url: player.avatarfull } },
        { type: 2, name: "playtime",     value: totalMin  * 60000 },
        { type: 2, name: "playtime_2w",  value: recentMin * 60000 },
        { type: 1, name: "badge_count",  value: String(badgeCount) },
        { type: 1, name: "owned_games",  value: String(ownedCount) },
        { type: 1, name: "profile_age",  value: profileAge.text },
    ];

    if (iconLevel) dynamic.push({ type: 3, name: "icon_level", value: { url: iconLevel } });
    if (iconSince) dynamic.push({ type: 3, name: "icon_since", value: { url: iconSince } });
    if (iconGame)  dynamic.push({ type: 3, name: "icon_game",  value: { url: iconGame  } });

    await updateWidget({ data: { dynamic } });
    log("✓ Widget updated successfully.");
}

main().catch(err => { console.error(err); process.exit(1); });
