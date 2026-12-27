
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST required" });
  }

  try {
    const { home, away, sport } = req.body || {};

    if (!home || !away) {
      return res.status(400).json({
        error: "Both team names are required"
      });
    }

    if (!["football", "basketball"].includes(sport)) {
      return res.status(400).json({
        error: "Sport must be football or basketball"
      });
    }

    const base = "https://sportscore.com";

    async function getJSON(url) {
      const response = await fetch(url, {
        headers: {
          "Accept": "application/json",
          "User-Agent": "SafeAnalysis/1.0"
        }
      });

      if (!response.ok) {
        throw new Error("SportScore returned " + response.status);
      }

      return response.json();
    }

    async function findTeam(name) {
      const url = base + "/api/v1/search/?" +
        new URLSearchParams({
          q: name,
          sport,
          limit: "5"
        });

      const data = await getJSON(url);
      const team = (data.teams || []).find(t =>
        t.name?.toLowerCase() === name.toLowerCase()
      ) || (data.teams || [])[0];

      if (!team) {
        throw new Error("Team not found: " + name);
      }

      let slug = team.slug;

      if (!slug && team.url) {
        const parts = team.url.split("/").filter(Boolean);
        slug = parts[parts.indexOf("team") + 1];
      }

      if (!slug) {
        throw new Error("Could not identify team: " + name);
      }

      return {
        name: team.name,
        slug
      };
    }

    const [homeTeam, awayTeam] = await Promise.all([
      findTeam(home),
      findTeam(away)
    ]);

    const [homeHistory, awayHistory, h2h] =
      await Promise.allSettled([
        getJSON(base + "/api/widget/team/?" +
          new URLSearchParams({
            sport,
            slug: homeTeam.slug,
            limit: "30"
          })),

        getJSON(base + "/api/widget/team/?" +
          new URLSearchParams({
            sport,
            slug: awayTeam.slug,
            limit: "30"
          })),

        getJSON(base + "/api/v1/h2h/?" +
          new URLSearchParams({
            sport,
            team1: homeTeam.slug,
            team2: awayTeam.slug,
            limit: "5"
          }))
      ]);

    return res.status(200).json({
      success: true,
      sport,
      homeTeam,
      awayTeam,
      homeHistory: homeHistory.status === "fulfilled"
        ? homeHistory.value : null,
      awayHistory: awayHistory.status === "fulfilled"
        ? awayHistory.value : null,
      headToHead: h2h.status === "fulfilled"
        ? h2h.value : null,
      warnings: [
        homeHistory.status === "rejected" ? "Home history unavailable" : null,
        awayHistory.status === "rejected" ? "Away history unavailable" : null,
        h2h.status === "rejected" ? "Head-to-head unavailable" : null
      ].filter(Boolean)
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics retrieval failed"
    });
  }
}
