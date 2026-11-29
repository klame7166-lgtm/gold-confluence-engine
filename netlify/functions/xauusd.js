// netlify/functions/xauusd.js
//
// Environment variables:
//   TWELVEDATA_API_KEY   required
//   TELEGRAM_BOT_TOKEN   optional
//   TELEGRAM_CHAT_ID     optional
//   NOTIFY_SECRET        optional (if set, requires ?key=NOTIFY_SECRET to send Telegram alerts)
//   ALLOWED_ORIGIN       optional

const SYMBOL = "XAU/USD";
const ALLOWED_INTERVALS = ["1min", "5min", "15min", "30min", "1h", "4h", "1day"];
const FETCH_TIMEOUT_MS = 7000;
const OPEN_TTL_MS = 15 * 1000;
const CLOSED_TTL_MS = 5 * 60 * 1000;
const NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;

const cache = new Map();
let lastNotifyAt = 0;

// Approximate gold spot hours (UTC): closed from Fri 22:00 until Sun 23:00.
function isMarketClosed(now = new Date()) {
  const day = now.getUTCDay();
  const hour = now.getUTCHours();
  return day === 6 || (day === 5 && hour >= 22) || (day === 0 && hour < 23);
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return "not_configured";
  try {
    const result = await fetchJson(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "Markdown" }),
    });
    return result && result.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

exports.handler = async function (event) {
  const headers = {
    "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
  const respond = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) return respond(500, { error: "Missing TWELVEDATA_API_KEY" });

  const params = event.queryStringParameters || {};
  const interval = ALLOWED_INTERVALS.includes(params.interval) ? params.interval : "15min";
  const outputsize = Math.min(Math.max(parseInt(params.outputsize || "50", 10) || 50, 10), 200);

  const marketClosed = isMarketClosed();
  const key = `${interval}:${outputsize}`;
  const cached = cache.get(key);
  const ttl = marketClosed ? CLOSED_TTL_MS : OPEN_TTL_MS;

  if (cached && Date.now() - cached.savedAt < ttl) {
    return respond(200, { ...cached.data, cached: true, telegram: "skipped" });
  }

  const symbol = encodeURIComponent(SYMBOL);
  const [priceResult, seriesResult] = await Promise.allSettled([
    fetchJson(`https://api.twelvedata.com/price?symbol=${symbol}&apikey=${apiKey}`),
    fetchJson(
      `https://api.twelvedata.com/time_series?symbol=${symbol}&interval=${interval}&outputsize=${outputsize}&apikey=${apiKey}`
    ),
  ]);

  const priceData = priceResult.status === "fulfilled" ? priceResult.value : null;
  const seriesData = seriesResult.status === "fulfilled" ? seriesResult.value : null;

  const candles =
    seriesData && seriesData.status !== "error" && Array.isArray(seriesData.values)
      ? seriesData.values
      : [];

  let price = priceData && priceData.status !== "error" ? parseFloat(priceData.price) : NaN;
  if (!Number.isFinite(price) && candles[0]) price = parseFloat(candles[0].close);

  if (!Number.isFinite(price)) {
    if (cached) {
      return respond(200, { ...cached.data, stale: true, telegram: "skipped" });
    }
    const reason =
      (priceData && priceData.message) || (seriesData && seriesData.message) || "Price source unavailable";
    return respond(503, { error: reason });
  }

  const data = {
    symbol: SYMBOL,
    interval,
    price,
    values: candles.length ? candles : cached ? cached.data.values : [],
    marketClosed,
    updatedAt: new Date().toISOString(),
  };
  cache.set(key, { data, savedAt: Date.now() });

  let telegram = "skipped";
  const wantsNotify = params.notify === "1" || params.test === "1";
  if (wantsNotify) {
    const secret = process.env.NOTIFY_SECRET;
    if (secret && params.key !== secret) {
      telegram = "unauthorized";
    } else if (params.test !== "1" && Date.now() - lastNotifyAt < NOTIFY_COOLDOWN_MS) {
      telegram = "cooldown";
    } else {
      const latest = candles[0] ? `\n🕒 Candle: ${candles[0].datetime}` : "";
      const closedNote = marketClosed ? "\n⚠️ Market is closed (last known price)" : "";
      telegram = await sendTelegram(
        `⚡ *XAU/USD Live Update* (${interval})\n💰 Price: *${price.toFixed(2)}*${latest}${closedNote}`
      );
      if (telegram === "sent") lastNotifyAt = Date.now();
    }
  }

  return respond(200, { ...data, telegram });
};
