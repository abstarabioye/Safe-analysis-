export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const code = String(req.body?.code || "")
      .replace(/[^a-zA-Z0-9]/g, "");

    if (!code) {
      return res.status(400).json({ error: "Enter a booking code" });
    }

    const response = await fetch(
      `https://www.sportybet.com/api/ng/orders/share/${encodeURIComponent(code)}`,
      {
        headers: {
          "Accept": "application/json",
          "Current-Country": "NG",
          "User-Agent": "Mozilla/5.0"
        }
      }
    );

    if (!response.ok) {
      return res.status(502).json({
        error: `SportyBet returned ${response.status}`
      });
    }

    const result = await response.json();
    const data = result?.data;

    if (!data || String(result.bizCode) !== "10000") {
      return res.status(400).json({
        error: result.message || "Invalid or expired booking code"
      });
    }

    const available = data.outcomes || [];
    const unavailable = data.unavailableOutcomes || [];

    return res.status(200).json({
      total: available.length + unavailable.length,
      available: available.length,
      unavailable: unavailable.length,
      selections: available
    });

  } catch (error) {
    return res.status(500).json({
      error: "Could not connect to SportyBet. Try again."
    });
  }
}
