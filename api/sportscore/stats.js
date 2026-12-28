
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST required" });
  }

  try {
    const { home, away, sport } = req.body || {};

    if (!home || !away || !["football", "basketball"].includes(sport)) {
      return res.status(400).json({
        error: "Home, away and valid sport are required"
      });
    }

    const base = "https://sportscore.com";

    async function getJSON(url) {
      const response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "SafeAnalysis/1.0"
        }
      });

      if (!response.ok) {
        throw new Error("SportScore HTTP " + response.status);
      }

      return response.json();
    }

    async function inspectTeam(name) {
      const searchUrl = base + "/api/v1/search/?" +
        new URLSearchParams({
          q: name,
          sport,
          limit: "20"
        });

      const search = await getJSON(searchUrl);
      const teams = (search.teams || []).filter(t => t.slug);

      const candidates = await Promise.all(
        teams.slice(0, 8).map(async team => {
          try {
            const history = await getJSON(
              base + "/api/widget/team/?" +
              new URLSearchParams({
                sport,
                slug: team.slug,
                limit: "30"
              })
            );

            const matches = Array.isArray(history.matches)
              ? history.matches
              : [];

            const competitions = [
              ...new Set(matches.map(m => {
                const c = m.competition;
                return typeof c === "string" ? c : c?.name;
              }).filter(Boolean))
            ];

            return {
              name: team.name,
              slug: team.slug,
              historyCount: matches.length,
              competitions
            };
          } catch (error) {
            return {
              name: team.name,
              slug: team.slug,
              error: error.message
            };
          }
        })
      );

      return {
        requestedName: name,
        candidates
      };
    }

    const [homeResults, awayResults] = await Promise.all([
      inspectTeam(home),
      inspectTeam(away)
    ]);

    return res.status(200).json({
      success: true,
      diagnosticOnly: true,
      sport,
      home: homeResults,
      away: awayResults
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
