// Steam → Discord Widget Updater
// Runs in GitHub Actions

const { readFile, access } = require("fs/promises");
const path = require("path");

const {
    STEAM_API_KEY,
    STEAM_ID,
    BOT_TOKEN,
    APPLICATION_ID,
    DISCORD_USER_ID
} = process.env;

for (const secret of ["STEAM_API_KEY","STEAM_ID","BOT_TOKEN","APPLICATION_ID","DISCORD_USER_ID"]) {
    if (!process.env[secret]) throw new Error(`Missing GitHub Secret: ${secret}`);
}

const ICONS_DIR = path.resolve(__dirname, "icons");

// Prahy pro výběr ikonky
const THRESHOLDS = {
    level: await (async () => {
        try {
            const files = await require("fs").promises.readdir(path.join(ICONS_DIR, "level"));
            return files
                .filter(f => f.endsWith(".png"))
                .map(f => parseInt(f))
                .filter(n => !isNaN(n))
                .sort((a, b) => a - b);
        } catch { return [0]; }
    })(), // načte automaticky z icons/level/ složky
    since: Array.from({ length: 22 },  (_, i) => i + 1), // 1-22 po roce
    game:  [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 3000, 4000, 5000,
            10000, 15000, 20000, 25000, 30000, 35000, 40000],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function log(msg) { console.log(`[${new Date().toISOString()}] ${msg}`); }
function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function steam(url, retries = 3) {
    let lastError;
    for (let i = 1; i <= retries; i++) {
        try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Steam API ${res.status}: ${await res.text()}`);
            return await res.json();
        } catch (err) {
            lastError = err;
            log(`Steam request failed (${i}/${retries})`);
            if (i !== retries) await delay(1500);
        }
    }
    throw lastError;
}

// ---------------------------------------------------------------------------
// Discord App Assets – pro dynamické ikonky
// ---------------------------------------------------------------------------

const DISCORD_API = "https://discord.com/api/v10";
const AUTH = { Authorization: `Bot ${BOT_TOKEN}` };

async function listAssets() {
    const res = await fetch(`${DISCORD_API}/applications/${APPLICATION_ID}/assets`, { headers: AUTH });
    if (!res.ok) { log(`Varování: listAssets selhalo (${res.status})`); return []; }
    return res.json();
}

async function deleteAsset(id) {
    const res = await fetch(`${DISCORD_API}/applications/${APPLICATION_ID}/assets/${id}`,
        { method: "DELETE", headers: AUTH });
    if (!res.ok && res.status !== 404) log(`Varování: smazání assetu ${id} selhalo (${res.status})`);
}

async function uploadAsset(name, buffer) {
    const res = await fetch(`${DISCORD_API}/applications/${APPLICATION_ID}/assets`, {
        method: "POST",
        headers: { ...AUTH, "Content-Type": "application/json" },
        body: JSON.stringify({ name, type: "1", image: `data:image/png;base64,${buffer.toString("base64")}` }),
    });
    if (!res.ok) { log(`Varování: upload assetu ${name} selhalo (${res.status})`); return null; }
    return res.json();
}

// ---------------------------------------------------------------------------
// Výběr ikonky podle prahu
// ---------------------------------------------------------------------------

function pickThreshold(value, thresholds) {
    const sorted = [...thresholds].sort((a, b) => a - b);
    let picked = sorted[0];
    for (const t of sorted) {
        if (value >= t) picked = t;
        else break;
    }
    return picked;
}

async function getDynamicIconUrl(category, value, existingAssets) {
    if (!value || value <= 0) return null;

    const threshold = pickThreshold(value, THRESHOLDS[category]);

    // Pro hry a roky – přímo Steam CDN, žádné lokální soubory nepotřeba
    if (category === "game") {
        const url = `https://community.fastly.steamstatic.com/public/images/badges/13_gamecollector/${threshold}_80.png?v=4`;
        log(`  ✓ game icon: Steam CDN (${threshold}+)`);
        return url;
    }

    if (category === "since") {
        const url = `https://community.fastly.steamstatic.com/public/images/badges/02_years/steamyears${threshold}_80.png`;
        log(`  ✓ since icon: Steam CDN (${threshold} years)`);
        return url;
    }

    // Pro level – lokální soubory z repozitáře
    const filePath  = path.join(ICONS_DIR, category, `${threshold}.png`);

    try { await access(filePath); }
    catch { log(`  Ikona nenalezena: icons/${category}/${threshold}.png – přeskočeno`); return null; }

    const assetName = `dyn_${category}`;
    const buffer    = await readFile(filePath);

    const old = existingAssets.find(a => a.name === assetName);
    if (old) await deleteAsset(old.id);

    const result = await uploadAsset(assetName, buffer);
    if (!result?.id) return null;

    const url = `https://cdn.discordapp.com/app-assets/${APPLICATION_ID}/${result.id}.png`;
    log(`  ✓ icons/${category}/${threshold}.png → Discord CDN`);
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
        if (isNaN(created)) return { text: "Unknown", years: 0 };
        const now = new Date();
        const totalMonths = (now.getFullYear() - created.getFullYear()) * 12
                          + (now.getMonth()    - created.getMonth());
        const decimalYears = Math.max(totalMonths / 12, 0);
        return { text: `${decimalYears.toFixed(1)}y`, years: Math.floor(decimalYears) };
    } catch {
        return { text: "Unknown", years: 0 };
    }
}

async function updateDiscordWidget(widget) {
    log("Updating Discord widget...");
    const res = await fetch(
        `https://discord.com/api/v9/applications/${APPLICATION_ID}/users/${DISCORD_USER_ID}/identities/0/profile`,
        {
            method: "PATCH",
            headers: { ...AUTH, "Content-Type": "application/json",
                "User-Agent": "DiscordBot (https://github.com/discord/discord-api-docs, 1.0.0)" },
            body: JSON.stringify(widget),
        }
    );
    if (!res.ok) throw new Error(`Discord API ${res.status}: ${await res.text()}`);
    log("Discord widget updated.");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
    log("Fetching Steam data...");

    const [summary, owned, recent, level, badges, profileAge] = await Promise.all([
        steam(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${STEAM_API_KEY}&steamids=${STEAM_ID}`),
        steam(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}&include_appinfo=1&include_played_free_games=1`),
        steam(`https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steam(`https://api.steampowered.com/IPlayerService/GetSteamLevel/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steam(`https://api.steampowered.com/IPlayerService/GetBadges/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        getProfileAge(),
    ]);

    log("Calculating statistics...");

    const player      = summary.response.players?.[0];
    const games       = owned.response.games    || [];
    const recentGames = recent.response.games   || [];
    const steamLevel  = level.response.player_level || 0;
    const badgeCount  = badges.response?.badges?.length || 0;
    const ownedCount  = games.length;

    const totalMinutes  = games.reduce((s, g) => s + (g.playtime_forever || 0), 0);
    const recentMinutes = recentGames.reduce((s, g) => s + (g.playtime_2weeks || 0), 0);
    const mostPlayed    = games.reduce((h, c) =>
        (c.playtime_forever || 0) > (h.playtime_forever || 0) ? c : h, games[0]);

    log(`User: ${player?.personaname} | Level: ${steamLevel} | Games: ${ownedCount} | Gamer Since: ${profileAge.text}`);

    // Dynamické ikonky
    log("Nahrávám dynamické ikonky...");
    const existingAssets = await listAssets();

    const [iconLevel, iconSince, iconGame] = await Promise.all([
        getDynamicIconUrl("level", steamLevel,       existingAssets),
        getDynamicIconUrl("since", profileAge.years, existingAssets),
        getDynamicIconUrl("game",  ownedCount,       existingAssets),
    ]);

    const dynamic = [
        { type: 1, name: "display_name",  value: player?.personaname || "Unknown" },
        { type: 1, name: "steam_level",   value: String(steamLevel) },
        { type: 1, name: "most_played",   value: mostPlayed?.name || "No Games" },
        { type: 3, name: "pfp",           value: { url: player?.avatarfull || "" } },
        { type: 2, name: "playtime",      value: totalMinutes  * 60000 },  // milliseconds → Discord formatuje automaticky
        { type: 2, name: "playtime_2w",   value: recentMinutes * 60000 },
        { type: 1, name: "badge_count",   value: String(badgeCount) },
        { type: 1, name: "owned_games",   value: String(ownedCount) },
        { type: 1, name: "profile_age",   value: profileAge.text },
    ];

    if (iconLevel) dynamic.push({ type: 3, name: "icon_level", value: { url: iconLevel } });
    if (iconSince) dynamic.push({ type: 3, name: "icon_since", value: { url: iconSince } });
    if (iconGame)  dynamic.push({ type: 3, name: "icon_game",  value: { url: iconGame  } });

    await updateDiscordWidget({ data: { dynamic } });
    log("Steam widget update completed successfully.");
}

main()
    .then(() => log("Finished successfully."))
    .catch(err => { console.error(err); process.exit(1); });
