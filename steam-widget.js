// Steam → Discord Widget Updater
// GitHub Actions – CommonJS

const { STEAM_API_KEY, STEAM_ID, BOT_TOKEN, APPLICATION_ID, DISCORD_USER_ID } = process.env;

for (const s of ["STEAM_API_KEY","STEAM_ID","BOT_TOKEN","APPLICATION_ID","DISCORD_USER_ID"]) {
    if (!process.env[s]) throw new Error(`Missing secret: ${s}`);
}

// Veřejné repo, kam nahraješ JEN obsah složky pictures/ (samotné WebP soubory, žádné secrety) –
// hlavní repo zůstává private, ale raw.githubusercontent.com bez tokenu funguje jen
// u veřejných repozitářů, proto level ikonky jedou z tohohle samostatného public repa.
const ICONS_REPO   = "glominek/level-icons";
const ICONS_BRANCH = "main";
const ICONS_FOLDER = "pictures";
const ICONS_EXT    = "webp"; // lossless WebP funguje, menší soubory než PNG při stejné kvalitě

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

// Formátuje minuty na zaokrouhlené celé hodiny, bez mezery a bez desetinné čárky (75762 min -> "1263")
function formatHoursDecimal(totalMinutes) {
    return String(Math.round(totalMinutes / 60));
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
// Discord API auth
// ---------------------------------------------------------------------------

const DISCORD = "https://discord.com/api/v10";
const AUTH    = { Authorization: `Bot ${BOT_TOKEN}` };

// ---------------------------------------------------------------------------
// Dynamické ikonky
// ---------------------------------------------------------------------------

async function getDynamicIconUrl(category, value) {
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

    // Level – WebP v samostatném veřejném repu (pictures/0.webp, pictures/10.webp atd.),
    // servírované přímo přes raw.githubusercontent.com. Žádný upload na Discord potřeba –
    // stejný princip jako u since/game, jen jiný zdrojový CDN. Soubory už nejsou v tomhle
    // (private) repu, takže se tu jejich existence nekontroluje – 404 se pozná až z Discordu.
    const url = `https://raw.githubusercontent.com/${ICONS_REPO}/refs/heads/${ICONS_BRANCH}/${ICONS_FOLDER}/${threshold}.${ICONS_EXT}`;
    log(`  ✓ level: ${ICONS_FOLDER}/${threshold}.${ICONS_EXT} → GitHub raw (${ICONS_REPO}@${ICONS_BRANCH})`);
    return url;
}

// ---------------------------------------------------------------------------
// Steam data
// ---------------------------------------------------------------------------

// Datum založení účtu: primárně "timecreated" z oficiálního API (GetPlayerSummaries),
// veřejný XML profil jen jako záloha.
async function getProfileAge(timecreated) {
    let created = timecreated ? new Date(timecreated * 1000) : null;

    if (!created) {
        try {
            const res = await fetch(`https://steamcommunity.com/profiles/${STEAM_ID}/?xml=1`);
            const xml = await res.text();
            const match = xml.match(/<memberSince>(.*?)<\/memberSince>/);
            if (match) created = new Date(match[1]);
            else log(`  ! memberSince v XML chybí (HTTP ${res.status})`);
        } catch (err) {
            log(`  ! XML profil se nepodařilo načíst: ${err.message}`);
        }
    }

    if (!created || isNaN(created.getTime())) {
        log("  ! Datum založení není dostupné – je profil veřejný?");
        return { text: "Unknown", years: 0 };
    }

    const msPerYear = 1000 * 60 * 60 * 24 * 365.25;
    const decimal   = Math.max((Date.now() - created.getTime()) / msPerYear, 0);
    // Zaokrouhlení dolů, aby text (3.9y) odpovídal ikonce (3 roky)
    const decimalFloored = Math.floor(decimal * 10) / 10;
    return { text: `${decimalFloored.toFixed(1)}y`, years: Math.floor(decimal) };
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

    const [summary, owned, recent, level, badges] = await Promise.all([
        steamFetch(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${STEAM_API_KEY}&steamids=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}&include_appinfo=1&include_played_free_games=1`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetSteamLevel/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
        steamFetch(`https://api.steampowered.com/IPlayerService/GetBadges/v1/?key=${STEAM_API_KEY}&steamid=${STEAM_ID}`),
    ]);

    const player      = summary.response.players[0];
    const profileAge  = await getProfileAge(player.timecreated);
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

    log("Fetching dynamic icons...");
    const [iconLevel, iconSince, iconGame] = await Promise.all([
        getDynamicIconUrl("level", steamLevel),
        getDynamicIconUrl("since", profileAge.years),
        getDynamicIconUrl("game",  ownedCount),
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
