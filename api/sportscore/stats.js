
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

    const BASE = "https://sportscore.com";

    async function getJSON(url) {
      const response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "SafeAnalysis/1.0"
        }
      });

      if (!response.ok) {
        throw new Error("SportScore returned HTTP " + response.status);
      }

      return response.json();
    }

    function normalize(value) {
      return String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]/g, "");
    }

    function words(value) {
      return String(value || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    }

    // Common short names and alternate names.
    // These are only search alternatives, never automatic proof of identity.
    const TEAM_ALIASES = {
      "man city": ["Manchester City"],
      "mancity": ["Manchester City"],
      "man utd": ["Manchester United"],
      "manutd": ["Manchester United"],
      "utd": ["Manchester United"],
      "spurs": ["Tottenham Hotspur"],
      "psg": ["Paris Saint-Germain"],
      "paris sg": ["Paris Saint-Germain"],
      "porto": ["FC Porto"],
      "benfica": ["SL Benfica"],
      "sporting": ["Sporting CP"],
      "bayern": ["Bayern Munich"],
      "inter": ["Inter Milan"],
      "ac milan": ["Milan"],
      "atletico": ["Atletico Madrid"],
      "athletic bilbao": ["Athletic Club"],
      "real sociedad": ["Real Sociedad"],
      "betis": ["Real Betis"],
      "parma calcio": ["Parma"],
      "como 1907": ["Como"],
      "sunderland afc": ["Sunderland"],
      "espanyol": ["RCD Espanyol"],
      "psv": ["PSV Eindhoven"],
      "ajax": ["Ajax Amsterdam"]
    };

    function teamScore(requested, candidate) {
      const a = normalize(requested);
      const b = normalize(candidate);

      if (!a || !b) return 0;
      if (a === b) return 100;

      const aw = words(requested);
      const bw = words(candidate);

      const aSet = new Set(aw);
      const bSet = new Set(bw);

      const common = [...aSet].filter(word => bSet.has(word)).length;
      const overlap = common / Math.max(aSet.size, bSet.size);

      if (overlap >= 0.8 && common >= 1) return 85;
      if (overlap >= 0.6 && common >= 2) return 75;

      return 0;
    }

    async function findTeam(name) {
      const alternatives = [
        name,
        ...(TEAM_ALIASES[String(name).toLowerCase()] || [])
      ];

      const found = new Map();

      for (const query of [...new Set(alternatives)]) {
        const url = BASE + "/api/v1/search/?" +
          new URLSearchParams({
            q: query,
            sport,
            limit: "20"
          });

        const data = await getJSON(url);

        for (const team of data.teams || []) {
          if (team.slug && team.name) {
            found.set(team.slug, team);
          }
        }
      }

      const candidates = [...found.values()]
        .map(team => ({
          team,
          score: Math.max(
            ...alternatives.map(query =>
              teamScore(query, team.name)
            )
          )
        }))
        .filter(item => item.score >= 75)
        .sort((a, b) => b.score - a.score);

      if (!candidates.length) {
        throw new Error("Team not confidently matched: " + name);
      }

      const best = candidates[0];
      const second = candidates[1];

      if (second && second.score === best.score &&
          second.team.slug !== best.team.slug) {
        throw new Error("Ambiguous team match: " + name);
      }

      return {
        name: best.team.name,
        slug: best.team.slug
      };
    }

    const [homeTeam, awayTeam] = await Promise.all([
      findTeam(home),
      findTeam(away)
    ]);

    const historyRequests = await Promise.allSettled([
      getJSON(BASE + "/api/widget/team/?" +
        new URLSearchParams({
          sport,
          slug: homeTeam.slug,
          limit: "50"
        })),

      getJSON(BASE + "/api/widget/team/?" +
        new URLSearchParams({
          sport,
          slug: awayTeam.slug,
          limit: "50"
        })),

      getJSON(BASE + "/api/v1/h2h/?" +
        new URLSearchParams({
          sport,
          team1: homeTeam.slug,
          team2: awayTeam.slug,
          limit: "50"
        }))
    ]);

    const failed = historyRequests
      .map((result, index) =>
        result.status === "rejected" ? index : -1
      )
      .filter(index => index !== -1);

    if (failed.length) {
      return res.status(502).json({
        success: false,
        error: "One or more SportScore history requests failed.",
        failedSources: failed.map(index =>
          ["home history", "away history", "head-to-head"][index]
        ),
        details: historyRequests
          .filter(result => result.status === "rejected")
          .map(result => result.reason?.message || "Unknown error")
      });
    }

    function extractMatches(data) {
      if (Array.isArray(data?.matches)) return data.matches;
      if (Array.isArray(data?.events)) return data.events;
      if (Array.isArray(data?.data)) return data.data;
      return [];
    }

    const homeMatches = extractMatches(historyRequests[0].value);
    const awayMatches = extractMatches(historyRequests[1].value);
    const h2hMatches = extractMatches(historyRequests[2].value);

    // Competition matching is dynamic. Country prefixes are removed,
    // but cup/league distinctions are preserved.
    const COUNTRY_WORDS = new Set([
      "english", "england",
      "spanish", "spain",
      "italian", "italy",
      "german", "germany",
      "french", "france",
      "portuguese", "portugal",
      "dutch", "netherlands",
      "belgian", "belgium",
      "scottish", "scotland",
      "turkish", "turkey",
      "saudi", "brazilian", "brazil",
      "argentinian", "argentina"
    ]);

    function competitionKey(value) {
      const tokens = words(value)
        .filter(token => !COUNTRY_WORDS.has(token));

      return tokens.join("");
    }

    function competitionValues(match) {
      const competitionValue = match.competition;

      return [
        typeof competitionValue === "string"
          ? competitionValue
          : competitionValue?.name,
        match.competition_name,
        match.competition_slug,
        match.tournament_name,
        match.tournament
      ].filter(Boolean);
    }

    const requestedCompetitionKey = competitionKey(competition);

    function sameCompetition(match) {
      const values = competitionValues(match);

      return values.some(value =>
        competitionKey(value) === requestedCompetitionKey
      );
    }

    function isFinished(match) {
      const statusValue = match.status;
      const status = normalize(
        typeof statusValue === "object"
          ? statusValue?.name || statusValue?.type
          : statusValue
      );

      const finishedStatuses = new Set([
        "finished",
        "ended",
        "ft",
        "fulltime",
        "fulltime90",
        "completed",
        "aet",
        "afterextratime",
        "penalties",
        "finishedafterpenalties"
      ]);

      const hasScores =
        match.home_score !== null &&
        match.home_score !== undefined &&
        match.away_score !== null &&
        match.away_score !== undefined &&
        match.home_score !== "" &&
        match.away_score !== "" &&
        Number.isFinite(Number(match.home_score)) &&
        Number.isFinite(Number(match.away_score));

      return finishedStatuses.has(status) && hasScores;
    }

    function sortRecent(matches) {
      return matches
        .filter(match =>
          isFinished(match) && sameCompetition(match)
        )
        .sort((a, b) => {
          const dateA = new Date(a.time || a.date || 0).getTime();
          const dateB = new Date(b.time || b.date || 0).getTime();

          return dateB - dateA;
        });
    }

    const homeLeague = sortRecent(homeMatches);
    const awayLeague = sortRecent(awayMatches);
    const h2hLeague = sortRecent(h2hMatches);

    const homeForm = homeLeague.slice(0, 10);
    const awayForm = awayLeague.slice(0, 10);

    const homeVenue = homeLeague
      .filter(match =>
        normalize(match.home_slug) === normalize(homeTeam.slug)
      )
      .slice(0, 5);

    const awayVenue = awayLeague
      .filter(match =>
        normalize(match.away_slug) === normalize(awayTeam.slug)
      )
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
      const marketText = String(market).toLowerCase();
      const selectionText = String(selection).toLowerCase();

      if (
        sport === "football" &&
        (marketText.includes("both teams to score") ||
         marketText.includes("btts"))
      ) {
        if (/\byes\b/.test(selectionText)) {
          return { type: "btts", choice: "yes" };
        }

        if (/\bno\b/.test(selectionText)) {
          return { type: "btts", choice: "no" };
        }
      }

      const isTotalMarket =
        marketText.includes("over/under") ||
        marketText.includes("over under") ||
        marketText.includes("total");

      if (!isTotalMarket) return null;

      const choice = /\bover\b/i.test(selectionText)
        ? "over"
        : /\bunder\b/i.test(selectionText)
          ? "under"
          : null;

      if (!choice) return null;

      let parsedLine = null;

      // Prefer the explicit line supplied by the frontend.
      if (line !== null && line !== undefined &&
          String(line).trim() !== "") {
        const number = Number(line);

        if (Number.isFinite(number) && number > 0) {
          parsedLine = number;
        }
      }

      // Otherwise extract the number immediately after Over/Under.
      if (parsedLine === null) {
        const match = selectionText.match(
          /\b(?:over|under)\s*(\d+(?:\.\d+)?)/i
        );

        if (match) parsedLine = Number(match[1]);
      }

      if (parsedLine === null) return null;

      return {
        type: "total",
        choice,
        line: parsedLine
      };
    }

    const marketRule = detectMarket();

    function evaluate(match) {
      if (!marketRule) return null;

      const homeScore = Number(match.home_score);
      const awayScore = Number(match.away_score);

      if (
        !Number.isFinite(homeScore) ||
        !Number.isFinite(awayScore)
      ) {
        return null;
      }

      if (marketRule.type === "total") {
        const total = homeScore + awayScore;

        // A push is excluded from the success-rate denominator.
        if (total === marketRule.line) return null;

        return marketRule.choice === "over"
          ? total > marketRule.line
          : total < marketRule.line;
      }

      if (marketRule.type === "btts") {
        const bothScored = homeScore > 0 && awayScore > 0;

        return marketRule.choice === "yes"
          ? bothScored
          : !bothScored;
      }

      return null;
    }

    function calculateRate(matches) {
      let successes = 0;
      let evaluated = 0;
      let pushes = 0;

      for (const match of matches) {
        const result = evaluate(match);

        if (result === null) {
          if (marketRule?.type === "total") pushes++;
          continue;
        }

        evaluated++;

        if (result) successes++;
      }

      if (evaluated === 0) return null;

      return {
        successes,
        evaluated,
        pushes,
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
        h2hRate,
        homeRate,
        awayRate,
        homeVenueRate,
        awayVenueRate
      ];

      if (rates.every(Boolean)) {
        const recentForm =
          (homeRate.percentage + awayRate.percentage) / 2;

        const venueSplit =
          (homeVenueRate.percentage +
           awayVenueRate.percentage +
           h2hRate.percentage) / 3;

        // User's requested formula.
        // H2H is included twice in this formula.
        const probability =
          (h2hRate.percentage +
           recentForm +
           venueSplit) / 3;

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
          probability >= 80 ? "Moderate" :
          "Low";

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
          classification,
          formula:
            "(H2H + average recent form + venue split) / 3",
          note:
            "H2H is included in both the first and third formula components."
        };
      }
    }

    function showMatch(match) {
      return {
        date: match.time || match.date || null,
        competition:
          typeof match.competition === "string"
            ? match.competition
            : match.competition?.name || null,
        competition_slug: match.competition_slug || null,
        home: match.home || null,
        away: match.away || null,
        home_score: match.home_score,
        away_score: match.away_score,
        status: match.status || null
      };
    }

    const ready =
      enoughData &&
      Boolean(marketRule) &&
      Boolean(calculation);

    return res.status(200).json({
      success: true,

      match: {
        requestedHome: home,
        requestedAway: away,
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
        requestedCompetitionKey,
        sampleCompetitionNames: [
          ...new Set([
            ...homeMatches,
            ...awayMatches,
            ...h2hMatches
          ].flatMap(competitionValues))
        ].slice(0, 30)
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
