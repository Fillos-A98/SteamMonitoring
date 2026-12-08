"use strict";

const get = id => document.getElementById(id);
const number = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 2 });
const localDate = new Intl.DateTimeFormat("uk-UA", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Kaliningrad" });
const hours = minutes => minutes == null ? "—" : number.format(minutes / 60) + " год";
const stamp = time => time ? localDate.format(time * 1000) : "—";
const money = (amount, currency) => new Intl.NumberFormat("uk-UA", {
  style: "currency", currency, maximumFractionDigits: 2,
}).format(amount);
const currentYear = new Intl.DateTimeFormat("en", {
  year: "numeric", timeZone: "Europe/Kaliningrad",
}).format(new Date());
const labels = {
  online: "Бот підключений до Steam", disconnected: "Бот втратив з’єднання зі Steam",
  stopped: "Бот зупинений", unconfigured: "ASF ще не підключено",
  mismatch: "SteamID бота відрізняється від SteamID профілю",
  ipc: "ASF IPC недоступний", reboot: "Розрив моніторингу після перезапуску хоста",
  monitor: "Розрив у моніторингу",
};
let steam;
let years = [];
let games = [];
const compact = matchMedia("(max-width: 480px)");
const pageSize = () => compact.matches ? 5 : 10;
let visible = pageSize();
let market;
const quotedSets = new Map();
let marketRequest = 0;
let marketPending = false;
let selectedGames = "";
let podiumSignature = "";
let rowsSignature = "";
const artworkCache = new Map();
const leaderCache = new Map();
const storeArtCache = new Map();

function el(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function table(columns, rows) {
  const wrap = el("div", undefined, "table");
  const grid = el("table");
  const heading = grid.createTHead().insertRow();
  for (const column of columns) {
    const cell = el("th", column);
    cell.scope = "col";
    heading.append(cell);
  }
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    }
  }
  wrap.append(grid);
  return wrap;
}

function show(id, content) {
  get(id).replaceChildren(content);
}

function text(id, value) {
  get(id).textContent = value;
}

function fillGames() {
  const signature = games.map(game => game.id + "/" + game.name).join("|");
  if (selectedGames === signature && get("hourGame").options.length) return;
  selectedGames = signature;
  const sorted = [...games].sort((a, b) => a.name.localeCompare(b.name, "uk"));
  for (const id of ["hourGame", "cardGame"]) {
    const select = get(id);
    const previous = select.value;
    select.replaceChildren(...sorted.map(game => new Option(game.name, game.id)));
    if (!sorted.length) select.add(new Option("Бібліотека недоступна", ""));
    if (sorted.some(game => String(game.id) === previous)) select.value = previous;
    select.disabled = !sorted.length;
  }
  if (market && String(market.app) !== get("cardGame").value) {
    market = null;
    marketRequest++;
    marketPending = false;
  }
  get("market").disabled = !sorted.length || marketPending;
}

function overview(error) {
  const profile = steam?.profile;
  if (profile) {
    if (profile.name === "El Fill") get("profileName").replaceChildren("El ", el("span", "Fill"));
    else text("profileName", profile.name);
    get("profileLink").href = profile.url;
    if (profile.avatar) get("avatar").src = profile.avatar;
    get("avatar").hidden = !profile.avatar;
    const presence = ["Не в мережі", "У мережі", "Зайнятий", "Відійшов", "Неактивний", "Шукає обмін", "Шукає гру"];
    text("profileInfo", [
      profile.playing ? "Грає в " + profile.playing : presence[profile.presence],
      profile.created ? "У Steam з " + new Date(profile.created * 1000).getFullYear() : null,
      profile.realname, profile.country,
    ].filter(Boolean).join(" · ") || "Профіль Steam");
  }
  const recent = games.length && games.every(game => game.recent != null)
    ? games.reduce((sum, game) => sum + game.recent, 0) : steam?.games?.length === 0 ? 0 : null;
  const total = steam?.games ? games.reduce((sum, game) => sum + game.total, 0) : null;
  text("posterHours", total == null ? "—" : number.format(total / 60));
  show("stats", (() => {
    const fragment = document.createDocumentFragment();
    for (const [label, value] of [
      ["Рівень Steam", steam?.level], ["XP профілю", steam?.xp == null ? null : number.format(steam.xp)],
      ["Значки", steam?.badges], ["Ігри", steam?.games?.length],
      ["За 14 днів", hours(recent)], ["Цей рік", hours(yearTotal(years.find(row => row.year === currentYear)))],
    ]) {
      const card = el("div", undefined, "stat");
      card.append(el("strong", value ?? "—"), el("span", label));
      fragment.append(card);
    }
    return fragment;
  })());
  text("steamStatus", [steam?.scope, steam?.at && "Оновлено " + stamp(steam.at), error].filter(Boolean).join(" · "));
}

function yearTotal(row) {
  return row?.games ? Object.values(row.games).reduce((sum, value) => sum + value, 0) : null;
}

function gameCover(id) {
  return /^\d{1,12}$/.test(String(id))
    ? "https://cdn.cloudflare.steamstatic.com/steam/apps/" + id + "/header.jpg"
    : null;
}

function paintPoster(section, id) {
  const url = gameCover(id);
  const value = url ? 'url("' + url + '")' : "none";
  if (section.style.getPropertyValue("--poster-art") !== value) section.style.setProperty("--poster-art", value);
}

function artBase(id) {
  return "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/" + id + "/";
}

function steamIcons(id, hash) {
  if (!/^[0-9a-f]{40}$/i.test(hash || "")) return [];
  const path = "/steamcommunity/public/images/apps/" + id + "/" + hash + ".jpg";
  return [
    ["https://media.steampowered.com" + path, "icon"],
    ["https://cdn.cloudflare.steamstatic.com" + path, "icon"],
  ];
}

function storeArt(id) {
  if (!storeArtCache.has(id)) {
    const request = fetch("/api/art?app=" + encodeURIComponent(id), { signal: AbortSignal.timeout(9000) })
      .then(response => response.ok ? response.json() : {})
      .then(art => {
        if (!Object.keys(art).length) storeArtCache.delete(id);
        return art;
      }, () => {
        storeArtCache.delete(id);
        return {};
      });
    storeArtCache.set(id, request);
  }
  return storeArtCache.get(id);
}

function firstImage(sources) {
  return new Promise(resolve => {
    if (!sources.length) return resolve(null);
    const image = new Image();
    let index = 0;
    image.onload = () => resolve(sources[index]);
    image.onerror = () => {
      if (++index < sources.length) image.src = sources[index][0];
      else resolve(null);
    };
    image.src = sources[0][0];
  });
}

function loadLeaderImage(id) {
  if (leaderCache.has(id)) return leaderCache.get(id);
  const base = artBase(id);
  const legacy = "https://cdn.cloudflare.steamstatic.com/steam/apps/" + id + "/";
  const landscape = urls => [...new Set(urls.filter(Boolean))].map(url => [url, "steam"]);
  const result = (async () => {
    const hero = await firstImage(landscape([base + "library_hero.jpg", legacy + "library_hero.jpg"]));
    if (hero) return hero;
    const art = await storeArt(id);
    return firstImage([
      ...landscape([art.background, art.screenshot, base + "capsule_616x353.jpg", art.header, base + "header.jpg", gameCover(id)]),
      [base + "library_600x900.jpg", "portrait"], [legacy + "library_600x900.jpg", "portrait"],
    ]);
  })();
  leaderCache.set(id, result);
  return result;
}

function paintLeader(section, game) {
  const id = game && gameCover(game.id) ? String(game.id) : "";
  const icon = game?.icon || "";
  const key = id + "/" + icon;
  const display = get("leaderScene");
  display.hidden = !id;
  display.textContent = id ? "Лідер періоду · " + game.name : "";
  if (section.dataset.sceneKey === key) return;
  section.dataset.sceneKey = key;
  section.dataset.sceneGame = id;
  section.dataset.scene = "neutral";
  section.style.setProperty("--poster-art", "none");
  if (!id) return;
  void loadLeaderImage(id).then(asset => {
    if (section.dataset.sceneKey !== key || !asset) return;
    const [url, source] = asset;
    section.style.setProperty("--poster-art", "url(" + JSON.stringify(url) + ")");
    section.dataset.scene = source;
  });
}

function gameArtwork(game, mode) {
  const isPodium = mode === "podium";
  const frame = el(isPodium ? "div" : "span", undefined, isPodium ? "podium-cover" : "game-avatar");
  const label = el("span", isPodium ? "Немає зображення" : "", "steam-art-label");
  frame.append(label);
  const header = gameCover(game.id);
  frame.dataset.art = "fallback";
  if (!header) return frame;
  const id = String(game.id);
  const cdn = artBase(id);
  const icons = steamIcons(id, game.icon);
  const portrait = [
    [cdn + "library_600x900.jpg", "portrait"],
    ["https://cdn.cloudflare.steamstatic.com/steam/apps/" + id + "/library_600x900.jpg", "portrait"],
  ];
  const wide = [
    [cdn + "capsule_616x353.jpg", "header"], [header, "header"], [cdn + "header.jpg", "header"],
  ];
  const banner = [cdn + "library_hero.jpg", "https://cdn.cloudflare.steamstatic.com/steam/apps/" + id + "/library_hero.jpg"]
    .map(url => [url, "header"]);
  const variants = isPodium ? [...portrait, ...wide, ...banner] : [...icons, ...wide, ...banner];
  const key = mode + "/" + id + "/" + (game.icon || "");
  const cached = artworkCache.get(key);
  const stored = variants.findIndex(([url]) => url === cached);
  if (stored > 0) variants.unshift(...variants.splice(stored, 1));
  const cover = el("img");
  let attempt = 0;
  cover.alt = "";
  cover.className = "steam-art-cover";
  cover.loading = isPodium ? "eager" : "lazy";
  cover.decoding = "async";
  cover.addEventListener("load", () => {
    frame.dataset.art = variants[attempt][1];
    artworkCache.set(key, variants[attempt][0]);
  });
  cover.addEventListener("error", async () => {
    if (++attempt < variants.length) {
      cover.src = variants[attempt][0];
    } else if (isPodium && attempt === variants.length) {
      const { header: storeHeader } = await storeArt(id);
      if (storeHeader && !variants.some(([url]) => url === storeHeader)) {
        variants.push([storeHeader, "header"]);
        cover.src = storeHeader;
      } else cover.remove();
    } else cover.remove();
  });
  cover.src = variants[0][0];
  frame.append(cover);
  if (isPodium && icons.length) {
    const badge = el("span", undefined, "podium-icon");
    const icon = el("img");
    let attempt = 0;
    icon.alt = "";
    icon.decoding = "async";
    badge.hidden = true;
    icon.addEventListener("load", () => { badge.hidden = false; frame.dataset.hasIcon = "true"; });
    icon.addEventListener("error", () => {
      if (++attempt < icons.length) icon.src = icons[attempt][0];
      else badge.remove();
    });
    icon.src = icons[0][0];
    badge.append(icon);
    frame.append(badge);
  }
  return frame;
}

function gamePodium(leaders) {
  const podium = get("gamePodium");
  const signature = JSON.stringify(leaders.map(({id, name, icon, minutes}) => [id, name, icon, minutes]));
  if (signature === podiumSignature) return;
  podiumSignature = signature;
  podium.hidden = !leaders.length;
  paintLeader(podium.closest("section"), leaders[0]);
  podium.replaceChildren(...leaders.map((game, index) => {
    const entry = el("li");
    const frame = gameArtwork(game, "podium");
    frame.append(el("span", "#" + (index + 1), "podium-rank"));
    const name = el("strong", game.name);
    name.title = game.name;
    entry.append(frame, name, el("span", hours(game.minutes), "podium-hours"));
    return entry;
  }));
}

function board() {
  const period = get("period").value;
  const year = years.find(row => row.year === currentYear);
  const values = games.map(game => ({
    ...game, minutes: period === "year" ? year?.games?.[game.id] : game[period],
  })).filter(game => game.minutes > 0).sort((a, b) => b.minutes - a.minutes);
  gamePodium(values.slice(0, 3));
  get("more").hidden = values.length <= visible;
  if (!values.length) {
    rowsSignature = "";
    show("games", el("p", !steam?.games ? "Бібліотека Steam поки недоступна."
      : period === "year" && !year?.games ? "Ще збираються знімки за цей рік."
      : period === "recent" && games.some(game => game.recent == null) ? "Steam не надав годин за цей період."
      : "За цей період немає ігрового часу.", "muted"));
    return;
  }
  const displayed = values.slice(3, visible);
  const signature = JSON.stringify(displayed.map(({ id, name, icon, minutes }) => [id, name, icon, minutes]));
  if (signature === rowsSignature) return;
  rowsSignature = signature;
  const rows = displayed.map((game, index) => {
    const item = el("div", undefined, "game");
    item.append(gameArtwork(game, "row"), el("span", game.name));
    return [index + 4, item, hours(game.minutes)];
  });
  if (rows.length) show("games", table(["№", "Гра", "Час"], rows));
  else get("games").replaceChildren();
}

function annual() {
  const recorded = years.slice(0, 4).reverse().map(row => [row.year, yearTotal(row)]);
  const max = Math.max(1, ...recorded.map(([, minutes]) => minutes ?? 0));
  get("yearTrack").replaceChildren(...recorded.map(([year, minutes]) => {
    const row = el("div", undefined, "year-mark");
    const bar = el("span");
    bar.style.setProperty("--share", minutes == null ? "0%" : (100 * minutes / max) + "%");
    if (minutes == null) row.dataset.pending = "true";
    row.append(el("strong", year), bar, el("span", minutes == null ? "Збір даних" : hours(minutes)));
    return row;
  }));
  if (!years.length) {
    show("years", el("p", "Історія з’явиться після збереження знімків бібліотеки або імпорту архіву.", "muted"));
    return;
  }
  show("years", table(["Рік", "Покриття", "Ігровий час"], years.map(row => [
    row.year, row.from === row.to ? row.to : row.from + " → " + row.to, hours(yearTotal(row)),
  ])));
}

function hourCalc() {
  const game = games.find(game => String(game.id) === get("hourGame").value);
  const target = get("hourTarget");
  const drawDial = percent => {
    get("hourDial").style.setProperty("--dial", (percent ?? 0) + "%");
    text("hourPercent", percent == null ? "—" : number.format(percent) + "%");
  };
  if (!game || !target.value || !target.validity.valid) {
    drawDial(null);
    text("hourResult", game ? "Вкажи ціль у годинах." : "Обери гру після завантаження бібліотеки.");
    return;
  }
  const remaining = Math.max(0, Math.ceil(target.valueAsNumber * 60 - game.total));
  if (!Number.isFinite(remaining) || Date.now() + remaining * 60000 > 8.64e15) {
    drawDial(null);
    text("hourResult", "Вкажи меншу ціль у годинах.");
    return;
  }
  const goal = target.valueAsNumber * 60;
  drawDial(goal > 0 ? Math.max(0, Math.min(100, (game.total / goal) * 100)) : 100);
  const days = Math.floor(remaining / 1440);
  const rest = remaining % 1440;
  const duration = days + " дн " + Math.floor(rest / 60) + " год " + rest % 60 + " хв";
  text("hourResult", "Зараз " + hours(game.total) + " · " +
    (remaining ? "До цілі при 24/7 " + duration + " (" + stamp(Date.now() / 1000 + remaining * 60) + ")" : "Ціль досягнуто"));
}

function xpAt(level) {
  const tens = Math.floor(level / 10);
  return 500 * tens * (tens + 1) + 100 * (tens + 1) * (level % 10);
}

function levelCalc() {
  const meter = get("xpMeter");
  if (steam?.xp == null || steam?.level == null) {
    meter.hidden = true;
    text("xpNext", "—");
    text("xpStatus", "Очікую XP профілю Steam.");
    get("levelResults").replaceChildren();
    return;
  }
  text("xpStatus", "Рівень " + steam.level + " · " + number.format(steam.xp) + " XP · 100 XP за звичайний значок");
  const floor = xpAt(steam.level);
  const ceiling = xpAt(steam.level + 1);
  const short = Math.max(0, ceiling - steam.xp);
  text("xpNext", number.format(short) + " XP");
  meter.value = Math.max(0, Math.min(100, ((steam.xp - floor) / (ceiling - floor)) * 100));
  meter.hidden = false;
  const input = get("levelDelta");
  const targets = [1, 5, 10];
  if (input.value && input.validity.valid) targets.push(input.valueAsNumber);
  const offers = [...quotedSets.values()].filter(quote =>
    quote.remaining > 0 && quote.cards.every(card => card.cents != null)
  ).map(quote => ({
    ...quote, price: quote.cards.reduce((sum, card) => sum + card.cents, 0),
  })).sort((a, b) => a.price - b.price);
  const rows = [...new Set(targets)].sort((a, b) => a - b).map(delta => {
    const target = steam.level + delta;
    const xp = Math.max(0, xpAt(target) - steam.xp);
    const sets = Math.ceil(xp / 100);
    let usd = "—";
    let uah = "—";
    let need = sets;
    let cents = 0;
    const plan = [];
    for (const offer of offers) {
      const count = Math.min(need, offer.remaining);
      if (!count) break;
      plan.push(offer.name + " × " + count);
      cents += count * offer.price;
      need -= count;
    }
    if (!need) {
      usd = el("span", money(cents / 100, "USD"));
      usd.title = plan.join(" · ");
      const rate = offers.find(offer => offer.rate)?.rate;
      if (rate) uah = money(cents / 100 * rate, "UAH");
    } else if (quotedSets.size) {
      usd = "Бракує " + need + " наб.";
    }
    return ["+" + delta + " → " + target, number.format(xp), sets, usd, uah];
  });
  show("levelResults", table(["Рівень", "XP", "Набори", "USD", "UAH"], rows));
}

function drawMarket() {
  get("prices").hidden = !market;
  if (market) {
    const cards = market.cards.map(card => {
      const link = el("a", card.name);
      link.href = card.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const line = el("li");
      line.append(link, " · " + (card.cents == null ? "ціна недоступна" : money(card.cents / 100, "USD")));
      return line;
    });
    get("cards").replaceChildren(...cards);
    text("marketStatus", [
      "Ціни з " + stamp(market.at), "доступно крафтів " + market.remaining,
      market.cards.some(card => card.cents == null) ? "бракує цін для повного набору" : "оцінка за повний набір",
      market.rate ? "курс 1 USD ≈ " + money(market.rate, "UAH") + " від " + stamp(market.rateAt) : "курс UAH недоступний",
    ].join(" · "));
  }
  levelCalc();
}

async function marketQuote() {
  const app = get("cardGame").value;
  if (!app) return;
  const request = ++marketRequest;
  marketPending = true;
  get("market").disabled = true;
  text("marketStatus", "Завантажую ціни Steam Market…");
  try {
    const response = await fetch("/api/market?app=" + encodeURIComponent(app));
    const quote = await response.json();
    if (!response.ok) throw new Error(quote.error);
    if (request !== marketRequest) return;
    market = { ...quote, app, name: games.find(game => String(game.id) === app)?.name || app };
    quotedSets.set(app, market);
    drawMarket();
  } catch (error) {
    if (request !== marketRequest) return;
    market = null;
    drawMarket();
    text("marketStatus", error.message);
  } finally {
    if (request === marketRequest) {
      marketPending = false;
      get("market").disabled = false;
    }
  }
}

function asfMetric(label, value) {
  const tile = el("div", undefined, "asf-tile");
  tile.append(el("dt", label), el("dd", value));
  return tile;
}

function asfGameList(title, entries, empty) {
  const section = el("section", undefined, "asf-list");
  section.append(el("h4", title));
  if (!entries?.length) {
    section.append(el("p", entries ? empty : "Немає даних.", "asf-caption"));
    return section;
  }
  const list = el("ul");
  for (const game of entries) {
    const item = el("li");
    const label = game.GameName || (game.AppID ? "App " + game.AppID : "Назва недоступна");
    const title = el("span", label);
    const specifics = [
      Number.isFinite(game.HoursPlayed) ? number.format(game.HoursPlayed) + " год" : null,
      Number.isFinite(game.BadgeLevel) ? "значок " + game.BadgeLevel : null,
    ].filter(Boolean).join(" · ");
    const gameInfo = el("div");
    gameInfo.append(title);
    if (specifics) gameInfo.append(el("p", specifics, "asf-caption"));
    item.append(gameInfo, el("span", Number.isFinite(game.CardsRemaining) ? game.CardsRemaining + " карт." : "—", "asf-count"));
    list.append(item);
  }
  section.append(list);
  return section;
}

function asf(info) {
  const d = info?.details;
  const status = info?.status || "loading";
  const statusLabel = labels[status] || "Очікую стан ASF";
  get("asfSignal").dataset.state = status;
  paintPoster(get("asf").closest("section"), status === "online" ? d?.CardsFarmer?.CurrentGamesFarming?.[0]?.AppID : null);
  const badge = get("asfStatus");
  badge.dataset.state = status;
  if (badge.textContent !== statusLabel) badge.textContent = statusLabel;
  const identity = [...new Set([d?.BotName || info?.name, d?.Nickname].filter(Boolean))];
  text("asfBot", identity.join(" · "));
  text("asfChecked", info?.at ? "Перевірено: " + stamp(info.at) : "");
  const details = get("asfDetails");
  const wasOpen = details.querySelector("details")?.open;
  details.replaceChildren();
  if (d) {
    const available = status === "online";
    const farm = d.CardsFarmer;
    const active = available && Array.isArray(farm?.CurrentGamesFarming) ? farm.CurrentGamesFarming : null;
    const queue = available && Array.isArray(farm?.GamesToFarm) ? farm.GamesToFarm : null;
    const farmStatus = !available ? "Недоступно" : farm?.Paused === true ? "На паузі"
      : farm?.NowFarming === true ? "Фармить картки" : farm?.NowFarming === false ? "Не фармить" : "Немає даних";
    const duration = available && farm?.NowFarming && typeof farm.TimeRemaining === "string"
      ? farm.TimeRemaining : "—";
    const metrics = el("dl", undefined, "asf-metrics");
    metrics.append(asfMetric("Фарм карток", farmStatus),
      asfMetric("Ігор у черзі", queue ? number.format(queue.length) : "—"),
      asfMetric("Час до завершення", duration));
    const lists = el("div", undefined, "asf-lists");
    lists.append(asfGameList("Зараз у фармі", active, "Зараз нічого не фармиться."),
      asfGameList("Черга фарму", queue, "Черга порожня."));
    details.append(metrics, lists);

    const displayBool = value => value === true ? "Так" : value === false ? "Ні" : null;
    const walletCode = { 1: "USD", 2: "GBP", 3: "EUR", 18: "UAH" }[d.WalletCurrency];
    const extra = [
      ["Автопідключення", displayBool(d.KeepRunning)],
      ["Steam Guard у боті", displayBool(d.HasMobileAuthenticator)],
      ["Гра доступна", displayBool(d.PlayingPossible)],
      ["Бібліотека заблокована", displayBool(d.IsLibraryLocked)],
      ["Обліковий запис обмежений", displayBool(d.IsAccountLimited ?? d.IsLimitedUser)],
      ["Обліковий запис заблокований", displayBool(d.IsLockedUser)],
      ["Гаманець Steam", available && walletCode && Number.isFinite(d.WalletBalance)
        ? money(d.WalletBalance / 100, walletCode) : null],
    ].filter(([, value]) => value != null);
    if (extra.length) {
      const more = el("details", undefined, "asf-extra");
      more.open = Boolean(wasOpen);
      const grid = el("dl", undefined, "asf-metrics");
      grid.append(...extra.map(([label, value]) => asfMetric(label, value)));
      more.append(el("summary", "Деталі бота"), grid);
      details.append(more);
    }
  }

  const incidents = info?.incidents || [];
  if (!incidents.length) {
    show("incidents", el("p", !info ? "Очікую журнал ASF."
      : status === "unconfigured" ? "Журнал доступний після підключення ASF."
      : "Збоїв не записано.", "asf-empty"));
    return;
  }
  const list = el("ul", undefined, "asf-incidents");
  for (const [start, end, kind] of incidents) {
    const row = el("li");
    const headline = el("div", undefined, "asf-event-title");
    const minutes = Math.max(0, Math.round(((end ?? Date.now() / 1000) - start) / 60));
    headline.append(el("strong", labels[kind] || kind), el("span", end != null ? minutes + " хв" : "Триває · " + minutes + " хв", "asf-count"));
    const time = el("p", "Початок: " + stamp(start) + (end != null ? " · Кінець: " + stamp(end) : ""), "asf-caption");
    row.append(headline, time);
    list.append(row);
  }
  show("incidents", list);
}

async function refresh() {
  try {
    const response = await fetch("/api/stats", { cache: "no-store" });
    if (!response.ok) throw new Error("API недоступне");
    const data = await response.json();
    steam = data.steam;
    games = steam?.games || [];
    years = data.history || [];
    fillGames();
    overview(data.steamError);
    board();
    annual();
    hourCalc();
    levelCalc();
    asf(data.asf);
  } catch {
    text("steamStatus", "Мікросайт тимчасово втратив з’єднання з API.");
  } finally {
    setTimeout(refresh, 5000);
  }
}

function resetBoard() {
  visible = pageSize();
  board();
}

compact.addEventListener("change", resetBoard);
get("period").addEventListener("change", resetBoard);
get("more").addEventListener("click", () => { visible += pageSize(); board(); });
get("hourGame").addEventListener("change", hourCalc);
get("hourTarget").addEventListener("input", hourCalc);
get("levelDelta").addEventListener("input", levelCalc);
get("market").addEventListener("click", marketQuote);
get("cardGame").addEventListener("change", () => {
  marketRequest++;
  marketPending = false;
  market = null;
  get("market").disabled = !get("cardGame").value;
  text("marketStatus", quotedSets.size ? "Ціни збережено для " + quotedSets.size + " ігор. Додай ціни інших ігор, якщо бракує наборів." : "");
  drawMarket();
});
refresh();
