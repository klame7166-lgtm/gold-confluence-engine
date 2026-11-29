exports.handler = async function (event) {
  const headers = {
    "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: "Missing TWELVEDATA_API_KEY" }) };
  }

  const q = event.queryStringParameters || {};
  const interval = ["1min", "5min", "15min", "30min", "1h", "4h", "1day"].includes(q.interval)
    ? q.interval
    : "15min";
  const outputsize = Math.min(Math.max(parseInt(q.outputsize || "50", 10) || 50, 10), 200);

  try {
    const sym = encodeURIComponent("XAU/USD");
    const [pRes, sRes] = await Promise.allSettled([
      fetch(`https://api.twelvedata.com/price?symbol=${sym}&apikey=${apiKey}`).then((r) => r.json()),
      fetch(
        `https://api.twelvedata.com/time_series?symbol=${sym}&interval=${interval}&outputsize=${outputsize}&apikey=${apiKey}`
      ).then((r) => r.json()),
    ]);

    const p = pRes.status === "fulfilled" ? pRes.value : null;
    const s = sRes.status === "fulfilled" ? sRes.value : null;
    const values = s && s.status !== "error" && Array.isArray(s.values) ? s.values : [];

    let price = p && p.status !== "error" ? parseFloat(p.price) : NaN;
    if (!Number.isFinite(price) && values[0]) price = parseFloat(values[0].close);

    if (!Number.isFinite(price)) {
      return {
        statusCode: 503,
        headers,
        body: JSON.stringify({ error: (p && p.message) || (s && s.message) || "Price unavailable" }),
      };
    }

    let telegram = "skipped";
    if (q.notify === "1" || q.test === "1") {
      const secret = process.env.NOTIFY_SECRET;
      if (secret && q.key !== secret) {
        telegram = "unauthorized";
      } else {
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const chatId = process.env.TELEGRAM_CHAT_ID;
        if (!token || !chatId) {
          telegram = "not_configured";
        } else {
          const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: chatId,
              text: `⚡ *XAU/USD Live Update* (${interval})\n💰 Price: *${price.toFixed(2)}*`,
              parse_mode: "Markdown",
            }),
          }).then((r) => r.json());
          telegram = tgRes && tgRes.ok ? "sent" : "failed";
        }
      }
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        symbol: "XAU/USD",
        interval,
        price,
        values,
        updatedAt: new Date().toISOString(),
        telegram,
      }),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message || "Internal error" }),
    };
  }
};
