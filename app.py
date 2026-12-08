import csv
import json
import os
import re
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from html import unescape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from theme_sync import FILES as THEME_FILES, load_bundle

ROOT = Path(__file__).resolve().parent
DATA = Path(os.getenv("DATA_DIR", ROOT / "data"))
STEAM_ID = os.getenv("STEAM_ID", "76561199274714375")
STEAM_KEY = os.getenv("STEAM_API_KEY", "")
ASF_URL = os.getenv("ASF_URL", "").rstrip("/")
ASF_BOT = os.getenv("ASF_BOT", "")
ASF_PASSWORD = os.getenv("ASF_PASSWORD", "")
ZONE = ZoneInfo("Europe/Kaliningrad")
INTERVAL = 30
STOP = threading.Event()
LOCK = threading.Lock()
MARKET_LOCK = threading.Lock()
STATE = {}
MARKET = {}
FX = {}
ART = {}
ART_LOCK = threading.Lock()
ART_REQUESTS = threading.BoundedSemaphore(3)
ART_HOSTS = {f"shared.{cdn}.steamstatic.com" for cdn in ("akamai", "fastly", "cloudflare")} | {
    "cdn.akamai.steamstatic.com", "cdn.cloudflare.steamstatic.com",
}
STEAM = "https://steamcommunity.com"
PROFILE = f"{STEAM}/profiles/{STEAM_ID}"
BOT_FIELDS = (
    "BotName", "Nickname", "SteamID", "SSteamID", "IsConnectedAndLoggedOn",
    "KeepRunning", "PlayingPossible", "HasMobileAuthenticator", "WalletBalance",
    "WalletCurrency", "IsLimitedUser", "IsLockedUser", "IsAccountLimited",
    "IsLibraryLocked", "OnlineStatus", "AvatarHash",
)
FARM_FIELDS = ("Paused", "NowFarming", "TimeRemaining", "GamesToFarm", "CurrentGamesFarming")
GAME_FIELDS = (
    "AppID", "GameName", "HoursPlayed", "CardsRemaining", "BadgeLevel",
    "PlayableAppID", "ItemName", "Marketable",
)


def read(url, params=None, headers=None):
    if params:
        url += "?" + urlencode(params, doseq=True)
    request = Request(url, headers={"User-Agent": "SteamProfileDashboard/1.0", **(headers or {})})
    with urlopen(request, timeout=8) as response:
        return response.read(12_000_000).decode("utf-8")


def api(method, **params):
    return json.loads(read("https://api.steampowered.com/" + method, {
        "key": STEAM_KEY, "steamid": STEAM_ID, **params,
    }))


def db():
    return sqlite3.connect(DATA / "stats.sqlite3")


def initialize():
    DATA.mkdir(parents=True, exist_ok=True)
    with db() as connection:
        connection.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS snapshot (
                day TEXT, app INTEGER, minutes INTEGER, PRIMARY KEY(day, app)
            );
            CREATE TABLE IF NOT EXISTS heartbeat (
                id INTEGER PRIMARY KEY CHECK(id=1), at REAL, boot TEXT, status TEXT
            );
            CREATE TABLE IF NOT EXISTS incident (
                id INTEGER PRIMARY KEY, start REAL, end REAL, status TEXT
            );
            CREATE TABLE IF NOT EXISTS cached (key TEXT PRIMARY KEY, value TEXT);
        """)
        for key, value in connection.execute("SELECT key, value FROM cached"):
            STATE[key] = json.loads(value)
        source = DATA / "history.csv"
        if source.is_file():
            with source.open(newline="") as file:
                rows = [
                    (datetime.strptime(row["date"], "%Y-%m-%d").date().isoformat(),
                     int(row["appid"]), int(row["minutes"]))
                    for row in csv.DictReader(file)
                ]
            if any(app <= 0 or minutes < 0 for _, app, minutes in rows):
                raise ValueError("Некоректні appid або minutes у history.csv")
            connection.executemany("INSERT OR IGNORE INTO snapshot VALUES (?, ?, ?)", rows)


def safe_url(value, hosts):
    parsed = urlsplit(value or "")
    if parsed.scheme == "https" and parsed.hostname in hosts:
        return value
    return ""


def steam_snapshot():
    if not STEAM_KEY:
        html = read(PROFILE + "/badges/", {"l": "english"})
        xp = re.search(r'profile_xp_block_xp">XP\s+([\d,]+)', html)
        level = re.search(r'friendPlayerLevelNum">(\d+)', html)
        if not xp or not level:
            raise ValueError("Steam не повернув публічні XP")
        return {"profile": {"name": "El Fill", "url": PROFILE}, "level": int(level[1]),
                "xp": int(xp[1].replace(",", "")), "badges": None, "games": None,
                "scope": "Публічні XP · для бібліотеки потрібен Steam API key"}
    with ThreadPoolExecutor(max_workers=4) as executor:
        profile = executor.submit(api, "ISteamUser/GetPlayerSummaries/v2/", steamids=STEAM_ID)
        owned = executor.submit(api, "IPlayerService/GetOwnedGames/v1/",
                                include_appinfo=1, include_played_free_games=1)
        badges = executor.submit(api, "IPlayerService/GetBadges/v1/")
        recent = executor.submit(api, "IPlayerService/GetRecentlyPlayedGames/v1/")
        user = profile.result()["response"]["players"][0]
        library = owned.result()["response"]
        badge_info = badges.result()["response"]
        if "game_count" not in library:
            raise ValueError("Steam не відкрив бібліотеку профілю")
        recent_info = recent.result()["response"]
        recent_games = recent_info.get("games", [])
        recent_minutes = {game["appid"]: game["playtime_2weeks"] for game in recent_games}
        recent_icons = {game["appid"]: game.get("img_icon_url") for game in recent_games}
    def icon_hash(game):
        for value in (game.get("img_icon_url"), recent_icons.get(game["appid"])):
            if isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{40}", value) and value.strip("0"):
                return value.lower()
        return None
    avatar_hosts = {"avatars.steamstatic.com", "avatars.akamai.steamstatic.com",
                    "avatars.fastly.steamstatic.com", "avatars.cloudflare.steamstatic.com"}
    games = [{
        "id": g["appid"], "name": g.get("name", str(g["appid"])),
        "total": g["playtime_forever"], "recent": recent_minutes.get(
            g["appid"], g.get("playtime_2weeks", 0) if "total_count" in recent_info else g.get("playtime_2weeks")
        ),
        "last": g.get("rtime_last_played"), "icon": icon_hash(g),
    } for g in library.get("games", [])]
    return {
        "profile": {
            "name": user["personaname"], "avatar": safe_url(user.get("avatarfull"), avatar_hosts),
            "url": PROFILE, "created": user.get("timecreated"), "country": user.get("loccountrycode"),
            "presence": user.get("personastate"), "playing": user.get("gameextrainfo"),
            "realname": user.get("realname"), "visibility": user.get("communityvisibilitystate"),
            "lastlogoff": user.get("lastlogoff"),
        },
        "level": badge_info["player_level"], "xp": badge_info["player_xp"],
        "nextXP": badge_info.get("player_xp_needed_to_level_up"),
        "badges": len(badge_info.get("badges", [])),
        "cardLevels": {str(b["appid"]): b["level"] for b in badge_info.get("badges", [])
                       if b.get("appid") and b.get("border_color", 0) == 0},
        "games": games, "scope": "Steam Web API",
    }


def save_steam(snapshot):
    now = datetime.now(ZONE)
    snapshot["at"] = now.timestamp()
    with db() as connection:
        games = snapshot["games"]
        if games is not None:
            connection.executemany("""
                INSERT INTO snapshot VALUES (?, ?, ?)
                ON CONFLICT(day, app) DO UPDATE SET minutes=excluded.minutes
            """, [(now.date().isoformat(), g["id"], g["total"]) for g in games])
        connection.execute("INSERT OR REPLACE INTO cached VALUES (?, ?)", ("steam", json.dumps(snapshot)))
    with LOCK:
        STATE["steam"] = snapshot
        STATE.pop("steamError", None)


def steam_loop():
    while not STOP.is_set():
        try:
            save_steam(steam_snapshot())
        except Exception:
            with LOCK:
                STATE["steamError"] = "Steam тимчасово недоступний. Перевір ключ і видимість ігор."
        STOP.wait(INTERVAL if STEAM_KEY else 120)


def fields(source, names):
    return {name: source[name] for name in names if name in source}


def asf_snapshot():
    if not ASF_URL or not ASF_BOT:
        return "unconfigured", None
    password = {"Authentication": ASF_PASSWORD} if ASF_PASSWORD else {}
    result = json.loads(read(f"{ASF_URL}/Api/Bot/{quote(ASF_BOT, safe='')}", headers=password))
    if not result["Success"]:
        raise ValueError("ASF IPC error")
    bot = result["Result"][ASF_BOT]
    account = str(bot.get("SSteamID") or bot.get("SteamID") or "")
    if account not in ("", "0", STEAM_ID):
        return "mismatch", None
    farmer = fields(bot.get("CardsFarmer") or {}, FARM_FIELDS)
    for name in ("GamesToFarm", "CurrentGamesFarming"):
        if isinstance(farmer.get(name), list):
            farmer[name] = [fields(game, GAME_FIELDS) for game in farmer[name] if isinstance(game, dict)]
    details = fields(bot, BOT_FIELDS)
    details["CardsFarmer"] = farmer
    if bot.get("IsConnectedAndLoggedOn"):
        return "online", details
    return ("disconnected" if bot.get("KeepRunning") else "stopped"), details


def save_asf(status, details):
    now = time.time()
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    failures = {"disconnected", "ipc"}
    with db() as connection:
        previous = connection.execute("SELECT at, boot, status FROM heartbeat WHERE id=1").fetchone()
        active = connection.execute("SELECT id FROM incident WHERE end IS NULL").fetchone()
        if previous and now - previous[0] > INTERVAL * 3:
            gap = "reboot" if previous[1] != boot else "monitor"
            if active:
                connection.execute("UPDATE incident SET end=? WHERE id=?", (previous[0], active[0]))
                active = None
            connection.execute("INSERT INTO incident(start,end,status) VALUES (?,?,?)",
                               (previous[0], now, gap))
        elif active and (status not in failures or not previous or previous[2] != status):
            connection.execute("UPDATE incident SET end=? WHERE id=?", (now, active[0]))
            active = None
        if status in failures and not active:
            connection.execute("INSERT INTO incident(start,status) VALUES (?,?)", (now, status))
        connection.execute("INSERT OR REPLACE INTO heartbeat VALUES (1,?,?,?)", (now, boot, status))
        incidents = connection.execute(
            "SELECT start,end,status FROM incident ORDER BY start DESC LIMIT 30"
        ).fetchall()
    with LOCK:
        STATE["asf"] = {"name": ASF_BOT, "status": status, "details": details,
                        "at": now, "incidents": incidents}


def asf_loop():
    while not STOP.is_set():
        try:
            status, details = asf_snapshot()
        except Exception:
            status, details = "ipc", None
        save_asf(status, details)
        STOP.wait(INTERVAL)


def history():
    with db() as connection:
        rows = connection.execute("""
            SELECT substr(day,1,4), min(day), max(day), count(DISTINCT day)
            FROM snapshot GROUP BY 1 ORDER BY 1 DESC
        """).fetchall()
        result = []
        for year, first, last, days in rows:
            previous = str(int(year) - 1) + "-12-31"
            baseline = previous if connection.execute(
                "SELECT 1 FROM snapshot WHERE day=? LIMIT 1", (previous,)
            ).fetchone() else first
            amounts = connection.execute("""
                SELECT current.app, max(0,current.minutes-coalesce(baseline.minutes,0))
                FROM snapshot AS current LEFT JOIN snapshot AS baseline
                ON current.app=baseline.app AND baseline.day=?
                WHERE current.day=?
            """, (baseline, last)).fetchall() if baseline != last else None
            result.append({"year": year, "from": baseline, "to": last, "days": days,
                           "games": dict(amounts) if amounts is not None else None})
    return result


def usd_uah():
    if FX.get("expires", 0) < time.time():
        try:
            data = json.loads(read("https://open.er-api.com/v6/latest/USD"))
            FX.update(rate=data["rates"]["UAH"], at=data["time_last_update_unix"],
                      expires=time.time() + 3600)
        except Exception:
            return None, None
    return FX.get("rate"), FX.get("at")


def card_set(app):
    html = read(f"{PROFILE}/gamecards/{app}/", {"l": "english"})
    group = html.split('class="badge_card_set_cards"', 1)
    if len(group) != 2:
        raise ValueError("Набір звичайних карток не знайдено")
    names = re.findall(r'badge_card_set_title[^"]*"[^>]*>\s*(?:<div[^>]*>[^<]*</div>\s*)?([^<]+)',
                       group[1])
    names = list(dict.fromkeys(unescape(name.strip()) for name in names if name.strip()))
    if not names:
        raise ValueError("Steam не повернув список карток")
    return names


def card_price(app, name):
    market_name = f"{app}-{name}"
    try:
        data = json.loads(read(f"{STEAM}/market/priceoverview/", {
            "appid": 753, "currency": 1, "market_hash_name": market_name,
        }))
        price = data.get("lowest_price", "")
        cents = re.fullmatch(r"\$([0-9,]+)\.([0-9]{2})\s*(?:USD)?", price)
        amount = int(cents[1].replace(",", "")) * 100 + int(cents[2]) if cents else None
    except (OSError, ValueError, KeyError):
        amount = None
    return {"name": name, "cents": amount,
            "url": f"{STEAM}/market/listings/753/{quote(market_name, safe='')}"}


def quote_set(app):
    with MARKET_LOCK:
        cached = MARKET.get(app)
        if cached and time.time() - cached["at"] < 900:
            return cached
        with LOCK:
            steam = STATE.get("steam", {})
        if not any(game["id"] == app for game in (steam.get("games") or [])):
            raise ValueError("Обери гру зі своєї бібліотеки")
        names = card_set(app)
        with ThreadPoolExecutor(max_workers=3) as executor:
            cards = list(executor.map(lambda name: card_price(app, name), names))
        rate, rate_at = usd_uah()
        result = {"cards": cards, "rate": rate, "rateAt": rate_at, "at": time.time(),
                  "remaining": max(0, 5 - steam.get("cardLevels", {}).get(str(app), 0))}
        MARKET[app] = result
        return result


def store_art(app):
    with LOCK:
        games = (STATE.get("steam") or {}).get("games") or []
        if not any(game["id"] == app for game in games):
            return {}
    with ART_LOCK:
        cached = ART.get(app)
        if cached and cached[0] > time.monotonic():
            return cached[1]
    if not ART_REQUESTS.acquire(blocking=False):
        return {}
    try:
        payload = json.loads(read("https://store.steampowered.com/api/appdetails", {
            "appids": app, "l": "english", "cc": "ua",
        }))
        data = (payload.get(str(app)) or {}).get("data") or {}
        screenshots = data.get("screenshots") or []
        fields = {
            "background": data.get("background_raw"),
            "screenshot": screenshots[0].get("path_full") if screenshots else None,
            "header": data.get("header_image"),
        }
        result = {}
        for field, url in fields.items():
            if not isinstance(url, str) or not re.fullmatch(r"https://[a-z0-9.]+/[A-Za-z0-9_./-]+(?:\?t=\d+)?", url):
                continue
            if safe_url(url, ART_HOSTS) and f"/apps/{app}/" in urlsplit(url).path:
                result[field] = url
        ttl = 21600 if result else 600
    except (ValueError, OSError, TypeError, AttributeError):
        result, ttl = {}, 60
    finally:
        ART_REQUESTS.release()
    with ART_LOCK:
        if len(ART) >= 512:
            ART.pop(next(iter(ART)))
        ART[app] = (time.monotonic() + ttl, result)
    return result


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "static"), **kwargs)

    def json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def stylesheet(self, name, head_only=False):
        bundle = load_bundle() if os.getenv("STEAM_THEME_SYNC", "1") == "1" else None
        if bundle:
            body = bundle["styles"][name].encode("utf-8")
        else:
            body = (ROOT / "static" / name).read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/css; charset=utf-8")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Steam-Theme-Revision", bundle["revision"] if bundle else "builtin")
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def do_HEAD(self):
        name = urlsplit(self.path).path[1:]
        if name in THEME_FILES:
            self.stylesheet(name, head_only=True)
        else:
            super().do_HEAD()

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api/stats":
            with LOCK:
                data = dict(STATE)
            data["history"] = history()
            self.json(data)
        elif url.path == "/api/art":
            app = parse_qs(url.query).get("app", [""])[0]
            if not re.fullmatch(r"[0-9]{1,12}", app):
                self.json({}, 400)
            else:
                self.json(store_art(int(app)))
        elif url.path == "/api/market":
            try:
                self.json(quote_set(int(parse_qs(url.query)["app"][0])))
            except (ValueError, KeyError, OSError):
                self.json({"error": "Steam Market не повернув набір для цієї гри."}, 502)
        elif url.path[1:] in THEME_FILES:
            self.stylesheet(url.path[1:])
        elif url.path in {"/", "/app.js", "/deck.js"}:
            super().do_GET()
        else:
            self.send_error(404)


if __name__ == "__main__":
    initialize()
    for target in (steam_loop, asf_loop):
        threading.Thread(target=target, daemon=True).start()
    ThreadingHTTPServer((os.getenv("HOST", "127.0.0.1"), int(os.getenv("PORT", "3000"))), Handler).serve_forever()
