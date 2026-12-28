export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST required" });
  }

  try {
    const { home, away, sport, competition } = req.body || {};

    if (!home || !away) {
      return res.status(400).json({ error: "Both team names are required" });
    }

    if (!["football", "basketball"].includes(sport)) {
      return res.status(400).json({ error: "Invalid sport" });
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
        new URLSearchParams({ q: name, sport, limit: "30" });

      const data = await getJSON(url);
      const teams = data.teams || [];

      const team = teams.find(t =>
        t.name?.toLowerCase() === name.toLowerCase()
      );

      if (!team || !team.slug) {
        throw new Error("Exact team match not found: " + name);
      }

      return { name: team.name, slug: team.slug };
    }

    const [homeTeam, awayTeam] = await Promise.all([
      findTeam(home),
      findTeam(away)
    ]);

    const [homeResult, awayResult, h2hResult] =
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

    if (homeResult.status !== "fulfilled" ||
        awayResult.status !== "fulfilled" ||
        h2hResult.status !== "fulfilled") {
      return res.status(502).json({
        success: false,
        error: "One or more statistics sources are unavailable."
      });
    }

    const homeData = homeResult.value;
    const awayData = awayResult.value;
    const h2hData = h2hResult.value;

    function finished(matches) {
      return (matches || [])
        .filter(m =>
          m.status === "finished" &&
          m.home_score !== null &&
          m.away_score !== null &&
          Number.isFinite(Number(m.home_score)) &&
          Number.isFinite(Number(m.away_score))
        )
        .sort((a, b) =>
          new Date(b.time) - new Date(a.time)
        );
    }

    const homeMatches = finished(homeData.matches);
    const awayMatches = finished(awayData.matches);
    const h2hMatches = finished(h2hData.matches);

    const competitions = [...new Set([
      ...homeMatches,
      ...awayMatches,
      ...h2hMatches
    ].map(m => m.competition_slug).filter(Boolean))];

    if (!competition) {
      return res.status(200).json({
        success: true,
        sport,
        homeTeam,
        awayTeam,
        competitions,
        availableFinishedMatches: {
          home: homeMatches.length,
          away: awayMatches.length,
          h2h: h2hMatches.length
        },
        message: "Choose the selected competition before calculating probability."
      });
    }

    const sameCompetition = matches =>
      matches.filter(m => m.competition_slug === competition);

    const homeLeague = sameCompetition(homeMatches);
    const awayLeague = sameCompetition(awayMatches);
    const h2hLeague = sameCompetition(h2hMatches);

    const homeForm = homeLeague.slice(0, 10);
    const awayForm = awayLeague.slice(0, 10);

    const homeVenue = homeLeague
      .filter(m => m.home_slug === homeTeam.slug)
      .slice(0, 5);

    const awayVenue = awayLeague
      .filter(m => m.away_slug === awayTeam.slug)
      .slice(0, 5);

    const selectedH2H = h2hLeague.slice(0, 5);

    return res.status(200).json({
      success: true,
      sport,
      homeTeam,
      awayTeam,
      selectedCompetition: competition,

      sampleSizes: {
        homeRecentForm: homeForm.length,
        awayRecentForm: awayForm.length,
        homeLastFiveAtHome: homeVenue.length,
        awayLastFiveAway: awayVenue.length,
        headToHead: selectedH2H.length
      },

      matches: {
        homeRecentForm: homeForm,
        awayRecentForm: awayForm,
        homeLastFiveAtHome: homeVenue,
        awayLastFiveAway: awayVenue,
        headToHead: selectedH2H
      },

      readyForMarketCalculation: false,
      message: "Historical data filtered. Exact market and selection are still required before probability can be calculated."
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics retrieval failed"
    });
  }
}
