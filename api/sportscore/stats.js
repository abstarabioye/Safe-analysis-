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
        new URLSearchParams({ q: name, sport, limit: "5" });

      const data = await getJSON(url);
      const team = (data.teams || []).find(t =>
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
            limit: "30"
          }))
      ]);

    if (
      homeResult.status !== "fulfilled" ||
      awayResult.status !== "fulfilled" ||
      h2hResult.status !== "fulfilled"
    ) {
      return res.status(502).json({
        success: false,
        error: "One or more statistics sources are unavailable."
      });
    }

    const homeMatches = homeResult.value.matches || [];
    const awayMatches = awayResult.value.matches || [];
    const h2hMatches = h2hResult.value.matches || [];

    function isFinished(m) {
      return m.status === "finished" &&
        m.home_score !== null &&
        m.away_score !== null &&
        Number.isFinite(Number(m.home_score)) &&
        Number.isFinite(Number(m.away_score));
    }

    const teamHistoryH2H = [
      ...homeMatches,
      ...awayMatches
    ].filter(m =>
      isFinished(m) &&
      (
        (m.home_slug === homeTeam.slug &&
         m.away_slug === awayTeam.slug) ||
        (m.home_slug === awayTeam.slug &&
         m.away_slug === homeTeam.slug)
      )
    );

    const uniqueHistoryH2H = [
      ...new Map(
        teamHistoryH2H.map(m => [
          [
            m.time,
            m.home_slug,
            m.away_slug,
            m.competition_slug
          ].join("|"),
          m
        ])
      ).values()
    ];

    function showMatch(m) {
      return {
        date: m.time,
        competition: m.competition,
        competition_slug: m.competition_slug,
        home: m.home,
        away: m.away,
        home_score: m.home_score,
        away_score: m.away_score
      };
    }

    const allCompetitions = [...new Set([
      ...homeMatches,
      ...awayMatches,
      ...h2hMatches,
      ...uniqueHistoryH2H
    ].map(m => m.competition_slug).filter(Boolean))];

    if (!competition) {
      return res.status(200).json({
        success: true,
        homeTeam,
        awayTeam,
        h2hEndpoint: {
          requestedLimit: 30,
          returnedCount: h2hMatches.length,
          records: h2hMatches.map(showMatch)
        },
        teamHistoryH2H: {
          returnedCount: uniqueHistoryH2H.length,
          records: uniqueHistoryH2H.map(showMatch)
        },
        competitions: allCompetitions,
        message: "H2H audit completed."
      });
    }

    const sameCompetition = matches =>
      matches.filter(m =>
        isFinished(m) &&
        m.competition_slug === competition
      ).sort((a, b) =>
        new Date(b.time) - new Date(a.time)
      );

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
      message: "Historical data filtered. Exact market and selection are still required."
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics retrieval failed"
    });
  }
}
