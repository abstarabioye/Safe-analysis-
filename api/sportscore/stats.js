
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST required" });
  }

  try {
    const {
      home,
      away,
      sport,
      competition,
      market,
      selection,
      line,
      odds
    } = req.body || {};

    if (!home || !away) {
      return res.status(400).json({
        error: "Both team names are required"
      });
    }

    if (!["football", "basketball"].includes(sport)) {
      return res.status(400).json({
        error: "Invalid sport"
      });
    }

    if (!competition || !market || !selection) {
      return res.status(400).json({
        error: "Competition, market and selection are required"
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
      );

      if (!team || !team.slug) {
        throw new Error("Exact team match not found: " + name);
      }

      return {
        name: team.name,
        slug: team.slug
      };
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

    function sameCompetition(m) {
      const requested = String(competition).toLowerCase();

      return (
        String(m.competition_slug || "").toLowerCase() === requested ||
        String(m.competition || "").toLowerCase() === requested
      );
    }

    function sortRecent(matches) {
      return matches
        .filter(m => isFinished(m) && sameCompetition(m))
        .sort((a, b) =>
          new Date(b.time) - new Date(a.time)
        );
    }

    const homeLeague = sortRecent(homeMatches);
    const awayLeague = sortRecent(awayMatches);
    const h2hLeague = sortRecent(h2hMatches);

    const homeForm = homeLeague.slice(0, 10);
    const awayForm = awayLeague.slice(0, 10);

    const homeVenue = homeLeague
      .filter(m => m.home_slug === homeTeam.slug)
      .slice(0, 5);

    const awayVenue = awayLeague
      .filter(m => m.away_slug === awayTeam.slug)
      .slice(0, 5);

    const selectedH2H = h2hLeague.slice(0, 5);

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

    const samples = {
      homeRecentForm: homeForm.length,
      awayRecentForm: awayForm.length,
      homeLastFiveAtHome: homeVenue.length,
      awayLastFiveAway: awayVenue.length,
      headToHead: selectedH2H.length
    };

    const enoughData =
      samples.homeRecentForm === 10 &&
      samples.awayRecentForm === 10 &&
      samples.homeLastFiveAtHome === 5 &&
      samples.awayLastFiveAway === 5 &&
      samples.headToHead === 5;

    return res.status(200).json({
      success: true,

      match: {
        home: homeTeam,
        away: awayTeam,
        sport
      },

      selectedMarket: {
        competition,
        market,
        selection,
        line: line ?? null,
        odds: odds ?? null
      },

      sampleSizes: samples,

      matches: {
        homeRecentForm: homeForm.map(showMatch),
        awayRecentForm: awayForm.map(showMatch),
        homeLastFiveAtHome: homeVenue.map(showMatch),
        awayLastFiveAway: awayVenue.map(showMatch),
        headToHead: selectedH2H.map(showMatch)
      },

      readyForMarketCalculation: false,

      message: enoughData
        ? "Historical samples retrieved. Market-specific calculations still need to be implemented."
        : "Insufficient historical data. No probability calculated."
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics retrieval failed"
    });
  }
}
