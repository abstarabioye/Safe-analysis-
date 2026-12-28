
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "POST required" });
  }

  try {
    const {
      home, away, sport, competition, market,
      selection, line, odds
    } = req.body || {};

    if (!home || !away || !competition || !market || !selection) {
      return res.status(400).json({
        error: "Home, away, competition, market and selection are required"
      });
    }

    if (!["football", "basketball"].includes(sport)) {
      return res.status(400).json({ error: "Invalid sport" });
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
        throw new Error("SportScore returned " + response.status);
      }

      return response.json();
    }

    function list(data) {
      return Array.isArray(data?.matches) ? data.matches : [];
    }

    async function findTeam(name) {
      const url = base + "/api/v1/search/?" +
        new URLSearchParams({ q: name, sport, limit: "10" });

      const data = await getJSON(url);
      const teams = data.teams || [];

      const team = teams.find(t =>
        String(t.name || "").trim().toLowerCase() ===
        name.trim().toLowerCase()
      );

      if (!team?.slug) {
        throw new Error("Exact team match not found: " + name);
      }

      return { name: team.name, slug: team.slug };
    }

    const [homeTeam, awayTeam] = await Promise.all([
      findTeam(home),
      findTeam(away)
    ]);

    const results = await Promise.allSettled([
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

    const failed = results
      .map((r, i) => r.status === "rejected" ? i : -1)
      .filter(i => i !== -1);

    if (failed.length) {
      return res.status(502).json({
        success: false,
        error: "SportScore history request failed.",
        failedSources: failed.map(i =>
          ["home team history", "away team history", "head-to-head"][i]
        ),
        details: results
          .filter(r => r.status === "rejected")
          .map(r => r.reason?.message || "Unknown error")
      });
    }

    const homeMatches = list(results[0].value);
    const awayMatches = list(results[1].value);
    const h2hMatches = list(results[2].value);

    function normalize(value) {
      return String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    }

    function competitionKey(value) {
      let key = normalize(value);

      const aliases = {
        "eflchampionship": "championship",
        "englishchampionship": "championship",
        "primeiraliga": "ligaportugal",
        "portugueseleague": "ligaportugal",
        "englishpremierleague": "premierleague"
      };

      return aliases[key] || key.replace(/^english/, "");
    }

    function competitionValues(match) {
      const c = match.competition;

      return [
        typeof c === "string" ? c : c?.name,
        match.competition_slug,
        match.tournament,
        match.tournament_name
      ].filter(Boolean);
    }

    const requestedCompetition = competitionKey(competition);

    function sameCompetition(match) {
      return competitionValues(match).some(value =>
        competitionKey(value) === requestedCompetition
      );
    }

    function isFinished(match) {
      const status = normalize(match.status);

      const finishedStatuses = [
        "finished",
        "ended",
        "ft",
        "fulltime",
        "completed"
      ];

      return finishedStatuses.includes(status) &&
        match.home_score !== null &&
        match.home_score !== undefined &&
        match.away_score !== null &&
        match.away_score !== undefined &&
        match.home_score !== "" &&
        match.away_score !== "" &&
        Number.isFinite(Number(match.home_score)) &&
        Number.isFinite(Number(match.away_score));
    }

    function sortRecent(matches) {
      return matches
        .filter(m => isFinished(m) && sameCompetition(m))
        .sort((a, b) =>
          new Date(b.time).getTime() - new Date(a.time).getTime()
        );
    }

    const homeLeague = sortRecent(homeMatches);
    const awayLeague = sortRecent(awayMatches);
    const h2hLeague = sortRecent(h2hMatches);

    const homeForm = homeLeague.slice(0, 10);
    const awayForm = awayLeague.slice(0, 10);

    const homeVenue = homeLeague
      .filter(m => normalize(m.home_slug) === normalize(homeTeam.slug))
      .slice(0, 5);

    const awayVenue = awayLeague
      .filter(m => normalize(m.away_slug) === normalize(awayTeam.slug))
      .slice(0, 5);

    const selectedH2H = h2hLeague.slice(0, 5);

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

    function detectMarket() {
      const m = String(market).toLowerCase();
      const s = String(selection).toLowerCase();

      if (sport === "football" &&
          (m.includes("both teams to score") || m.includes("btts"))) {
        if (/\byes\b/.test(s)) return { type: "btts", choice: "yes" };
        if (/\bno\b/.test(s)) return { type: "btts", choice: "no" };
      }

      if (
        m.includes("over/under") ||
        m.includes("over under") ||
        m.includes("total")
      ) {
        const choice = /\bover\b/i.test(s)
          ? "over"
          : /\bunder\b/i.test(s) ? "under" : null;

        if (!choice) return null;

        let parsedLine = null;

        if (line !== null && line !== undefined &&
            String(line).trim() !== "") {
          const n = Number(line);
          if (Number.isFinite(n) && n > 0) parsedLine = n;
        }

        if (parsedLine === null) {
          const match = s.match(/\b(?:over|under)\s*(\d+(?:\.\d+)?)/i);
          if (match) parsedLine = Number(match[1]);
        }

        if (parsedLine === null) {
          const match = m.match(/(\d+(?:\.\d+)?)/);
          if (match) parsedLine = Number(match[1]);
        }

        if (parsedLine === null || !Number.isFinite(parsedLine)) {
          return null;
        }

        return { type: "total", choice, line: parsedLine };
      }

      return null;
    }

    const marketRule = detectMarket();

    function evaluate(match) {
      if (!marketRule) return null;

      const h = Number(match.home_score);
      const a = Number(match.away_score);

      if (!Number.isFinite(h) || !Number.isFinite(a)) {
        return null;
      }

      if (marketRule.type === "total") {
        const total = h + a;

        if (total === marketRule.line) return null;

        return marketRule.choice === "over"
          ? total > marketRule.line
          : total < marketRule.line;
      }

      if (marketRule.type === "btts") {
        const bothScored = h > 0 && a > 0;

        return marketRule.choice === "yes"
          ? bothScored
          : !bothScored;
      }

      return null;
    }

    function calculateRate(matches) {
      let successes = 0;
      let evaluated = 0;

      for (const match of matches) {
        const result = evaluate(match);
        if (result === null) continue;

        evaluated++;
        if (result) successes++;
      }

      if (evaluated === 0) return null;

      return {
        successes,
        evaluated,
        percentage: successes / evaluated * 100
      };
    }

    let calculation = null;

    if (marketRule && enoughData) {
      const h2hRate = calculateRate(selectedH2H);
      const homeRate = calculateRate(homeForm);
      const awayRate = calculateRate(awayForm);
      const homeVenueRate = calculateRate(homeVenue);
      const awayVenueRate = calculateRate(awayVenue);

      const rates = [
        h2hRate, homeRate, awayRate,
        homeVenueRate, awayVenueRate
      ];

      if (rates.every(Boolean)) {
        const recentForm =
          (homeRate.percentage + awayRate.percentage) / 2;

        const venueSplit =
          (homeVenueRate.percentage +
           awayVenueRate.percentage +
           h2hRate.percentage) / 3;

        const probability =
          (h2hRate.percentage + recentForm + venueSplit) / 3;

        const decimalOdds = Number(odds);

        const impliedProbability =
          Number.isFinite(decimalOdds) && decimalOdds > 0
            ? 100 / decimalOdds
            : null;

        const edge = impliedProbability === null
          ? null
          : probability - impliedProbability;

        const classification =
          probability >= 90 ? "Very high" :
          probability >= 85 ? "Good" :
          probability >= 80 ? "Moderate" : "Low";

        calculation = {
          h2h: h2hRate,
          homeRecentForm: homeRate,
          awayRecentForm: awayRate,
          recentForm,
          homeVenue: homeVenueRate,
          awayVenue: awayVenueRate,
          venueSplit,
          finalProbability: probability,
          impliedProbability,
          edge,
          classification
        };
      }
    }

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

    const ready = enoughData && !!marketRule && !!calculation;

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
        line: marketRule?.line ?? null,
        odds: odds ?? null,
        calculationType: marketRule?.type || "unsupported"
      },
      sampleSizes: samples,
      diagnostics: {
        rawHomeMatches: homeMatches.length,
        rawAwayMatches: awayMatches.length,
        rawH2HMatches: h2hMatches.length,
        homeMatchesInCompetition: homeLeague.length,
        awayMatchesInCompetition: awayLeague.length,
        h2hMatchesInCompetition: h2hLeague.length,
        requestedCompetitionKey: requestedCompetition,
        sampleCompetitionNames: [
          ...new Set([
            ...homeMatches,
            ...awayMatches,
            ...h2hMatches
          ].flatMap(competitionValues))
        ].slice(0, 15)
      },
      matches: {
        homeRecentForm: homeForm.map(showMatch),
        awayRecentForm: awayForm.map(showMatch),
        homeLastFiveAtHome: homeVenue.map(showMatch),
        awayLastFiveAway: awayVenue.map(showMatch),
        headToHead: selectedH2H.map(showMatch)
      },
      readyForMarketCalculation: ready,
      calculation,
      message: ready
        ? "Calculation completed using the selected competition only."
        : !marketRule
          ? "Unsupported market or missing valid betting line."
          : !enoughData
            ? "Insufficient historical samples. No probability calculated."
            : "Insufficient valid market results. No probability calculated."
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics retrieval failed"
    });
  }
}
