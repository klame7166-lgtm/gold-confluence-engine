exports.handler = async function (event) {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Content-Type": "application/json"
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  const apiKey = process.env.TWELVEDATA_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Missing TWELVEDATA_API_KEY environment variable" })
    };
  }

  const params = event.queryStringParameters || {};
  const interval = params.interval || "15min";
  const outputsize = params.outputsize || "100";

  try {
    const [priceRes, timeSeriesRes] = await Promise.all([
      fetch(`https://api.twelvedata.com/price?symbol=XAU/USD&apikey=${encodeURIComponent(apiKey)}`),
      fetch(
        `https://api.twelvedata.com/time_series?symbol=XAU/USD&interval=${encodeURIComponent(interval)}&outputsize=${encodeURIComponent(outputsize)}&apikey=${encodeURIComponent(apiKey)}`
      )
    ]);

    const priceData = await priceRes.json();
    const timeSeriesData = await timeSeriesRes.json();

    if (priceData.status === "error" || timeSeriesData.status === "error") {
      return {
        statusCode: 502,
        headers,
        body: JSON.stringify({
          error: "Twelve Data API error",
          priceError: priceData.message || null,
          seriesError: timeSeriesData.message || null
        })
      };
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        symbol: "XAU/USD",
        interval,
        price: priceData.price || null,
        values: timeSeriesData.values || [],
        meta: timeSeriesData.meta || null
      })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Server request failed", details: err.message })
    };
  }
};
