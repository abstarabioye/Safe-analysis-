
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
      odds
    } = req.body || {};

    if (!home || !away || !competition || !market || !selection ||
        !["football", "basketball"].includes(sport)) {
      return res.status(400).json({
        error: "Home, away, sport, competition, market and selection are required"
      });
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
        throw new Error("SportScore HTTP " + response.status);
      }

      return response.json();
    }

    function normalize(value) {
      return String(value || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/&/g, "and")
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .replace(/\s+/g, " ");
    }

    function competitionMatches(actual) {
      const wanted = normalize(competition);
      const found = normalize(
        typeof actual === "string"
          ? actual
          : actual?.name || actual?.slug || ""
      );

      if (!wanted || !found) return false;
      if (wanted === found) return true;

      const a = wanted.split(" ");
      const b = found.split(" ");

      const overlap = a.filter(word =>
        word.length > 2 && b.includes(word)
      ).length;

      return (
        wanted.includes(found) ||
        found.includes(wanted) ||
        overlap >= Math.min(2, a.length)
      );
    }

    function getMatches(data) {
      if (Array.isArray(data)) return data;
      if (Array.isArray(data?.matches)) return data.matches;
      if (Array.isArray(data?.events)) return data.events;
      if (Array.isArray(data?.data?.matches)) return data.data.matches;
      if (Array.isArray(data?.data)) return data.data;
      return [];
    }

    function isFinished(match) {
      const status = normalize(
        match.status?.name ||
        match.status ||
        match.state ||
        ""
      );

      return [
        "finished",
        "ended",
        "ft",
        "full time",
        "fulltime",
        "completed",
        "after extra time",
        "aet",
        "penalties",
        "after penalties"
      ].includes(status);
    }

    function getScore(match, side) {
      const value = side === "home"
        ? match.home_score ?? match.homeScore ?? match.home?.score
        : match.away_score ?? match.awayScore ?? match.away?.score;

      if (value === null || value === undefined || value === "") {
        return null;
      }

      const score = Number(value);
      return Number.isFinite(score) ? score : null;
    }

    function getCompetition(match) {
      return (
        match.competition_slug ||
        match.competition?.slug ||
        match.competition?.name ||
        match.competition ||
        match.tournament?.name ||
        match.league?.name ||
        ""
      );
    }

    function getTeamSlug(match, side) {
      return side === "home"
        ? match.home_slug || match.home?.slug
        : match.away_slug || match.away?.slug;
    }

    function getTeamName(match, side) {
      const value = side === "home" ? match.home : match.away;
      return typeof value === "string"
        ? value
        : value?.name || "";
    }

    function getTime(match) {
      const value = match.time || match.timestamp ||
        match.start_time || match.date || 0;

      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed < 1000000000000 ? parsed * 1000 : parsed;
      }

      const date = Date.parse(value);
      return Number.isFinite(date) ? date : 0;
    }

    function sortNewest(matches) {
      return [...matches].sort(
        (a, b) => getTime(b) - getTime(a)
      );
    }

    function findLine() {
      const text = String(selection);
      const matchResult = text.match(/(\d+(?:\.\d+)?)/);
      if (!matchResult) return null;

      const line = Number(matchResult[1]);
      return Number.isFinite(line) ? line : null;
    }

    const line = findLine();
    const selectionText = normalize(selection);
    const marketText = normalize(market);

    let marketType = "total";

    if (
      sport === "football" &&
      (marketText.includes("both teams") ||
       marketText.includes("btts") ||
       selectionText.includes("both teams"))
    ) {
      marketType = "btts";
    }

    if (marketType === "total" && line === null) {
      return res.status(400).json({
        error: "Could not identify the Over/Under line from the selection"
      });
    }

    let direction = "";

    if (selectionText.startsWith("over")) direction = "over";
    if (selectionText.startsWith("under")) direction = "under";

    if (marketType === "btts") {
      if (selectionText.includes("yes")) direction = "yes";
      if (selectionText.includes("no")) direction = "no";
    }

    if (!direction) {
      return res.status(400).json({
        error: "Unsupported selection. Use Over, Under or BTTS Yes/No."
      });
    }

    async function findTeam(name) {
      const url = BASE + "/api/v1/search/?" +
        new URLSearchParams({
          q: name,
          sport,
          limit: "20"
        });

      const result = await getJSON(url);
      const teams = (result.teams || []).filter(team => team.slug);

      const wanted = normalize(name);

      const exact = teams.filter(team =>
        normalize(team.name) === wanted
      );

      if (exact.length === 1) return exact[0];

      if (exact.length > 1) {
        throw new Error("Multiple exact team matches for " + name);
      }

      const partial = teams.filter(team => {
        const candidate = normalize(team.name);
        return candidate.includes(wanted) || wanted.includes(candidate);
      });

      if (partial.length === 1) return partial[0];

      throw new Error(
        "Could not confidently identify " + name +
        ". Search candidates: " +
        teams.slice(0, 5).map(t => t.name).join(", ")
      );
    }

    async function getHistory(team) {
      const url = BASE + "/api/widget/team/?" +
        new URLSearchParams({
          sport,
          slug: team.slug,
          limit: "50"
        });

      return getMatches(await getJSON(url));
    }

    const [homeTeam, awayTeam] = await Promise.all([
      findTeam(home),
      findTeam(away)
    ]);

    const [homeHistory, awayHistory, h2hData] = await Promise.all([
      getHistory(homeTeam),
      getHistory(awayTeam),
      getJSON(
        BASE + "/api/v1/h2h/?" +
        new URLSearchParams({
          sport,
          team1: homeTeam.slug,
          team2: awayTeam.slug,
          limit: "30"
        })
      )
    ]);

    const h2hHistory = getMatches(h2hData);

    function validMatch(match) {
      return isFinished(match) &&
        getScore(match, "home") !== null &&
        getScore(match, "away") !== null &&
        competitionMatches(getCompetition(match));
    }

    function outcome(match) {
      const homeScore = getScore(match, "home");
      const awayScore = getScore(match, "away");

      if (homeScore === null || awayScore === null) return null;

      if (marketType === "btts") {
        const bothScored = homeScore > 0 && awayScore > 0;
        return direction === "yes" ? bothScored : !bothScored;
      }

      const total = homeScore + awayScore;

      if (total === line) return null;

      return direction === "over"
        ? total > line
        : total < line;
    }

    function teamSide(match, team) {
      const slug = normalize(team.slug);
      const homeSlug = normalize(getTeamSlug(match, "home"));
      const awaySlug = normalize(getTeamSlug(match, "away"));

      if (homeSlug && homeSlug === slug) return "home";
      if (awaySlug && awaySlug === slug) return "away";

      const name = normalize(team.name);

      if (normalize(getTeamName(match, "home")) === name) return "home";
      if (normalize(getTeamName(match, "away")) === name) return "away";

      return null;
    }

    function sample(matches, count) {
      const selected = sortNewest(matches).slice(0, count);
      const results = selected.map(outcome).filter(v => v !== null);

      return {
        matches: selected.length,
        evaluated: results.length,
        successes: results.filter(Boolean).length,
        rate: results.length
          ? results.filter(Boolean).length / results.length * 100
          : null
      };
    }

    const homeCompetition = homeHistory.filter(validMatch);
    const awayCompetition = awayHistory.filter(validMatch);
    const h2hCompetition = h2hHistory.filter(validMatch);

    const homeRecent = sample(
      homeCompetition.filter(m => teamSide(m, homeTeam) !== null),
      10
    );

    const awayRecent = sample(
      awayCompetition.filter(m => teamSide(m, awayTeam) !== null),
      10
    );

    const homeAtHome = sample(
      homeCompetition.filter(m => teamSide(m, homeTeam) === "home"),
      5
    );

    const awayAway = sample(
      awayCompetition.filter(m => teamSide(m, awayTeam) === "away"),
      5
    );

    const h2h = sample(
      h2hCompetition.filter(m => {
        const sides = [
          normalize(getTeamName(m, "home")),
          normalize(getTeamName(m, "away")),
          normalize(getTeamSlug(m, "home")),
          normalize(getTeamSlug(m, "away"))
        ];

        const homeFound = sides.some(v =>
          v === normalize(homeTeam.name) ||
          v === normalize(homeTeam.slug)
        );

        const awayFound = sides.some(v =>
          v === normalize(awayTeam.name) ||
          v === normalize(awayTeam.slug)
        );

        return homeFound && awayFound;
      }),
      5
    );

    const samples = {
      homeRecentForm: homeRecent,
      awayRecentForm: awayRecent,
      homeLastFiveAtHome: homeAtHome,
      awayLastFiveAway: awayAway,
      headToHead: h2h
    };

    const enoughData =
      homeRecent.matches >= 10 &&
      awayRecent.matches >= 10 &&
      homeAtHome.matches >= 5 &&
      awayAway.matches >= 5 &&
      h2h.matches >= 5 &&
      homeRecent.rate !== null &&
      awayRecent.rate !== null &&
      homeAtHome.rate !== null &&
      awayAway.rate !== null &&
      h2h.rate !== null;

    if (!enoughData) {
      return res.status(200).json({
        success: true,
        calculation: null,
        probability: null,
        edge: null,
        classification: "Insufficient data",
        message: "Not enough finished matches in the selected competition.",
        selectedCompetition: competition,
        teams: {
          home: homeTeam.name,
          away: awayTeam.name
        },
        sampleSizes: {
          homeRecentForm: homeRecent.matches,
          awayRecentForm: awayRecent.matches,
          homeLastFiveAtHome: homeAtHome.matches,
          awayLastFiveAway: awayAway.matches,
          headToHead: h2h.matches
        },
        samples,
        diagnostics: {
          homeCompetitionMatches: homeCompetition.length,
          awayCompetitionMatches: awayCompetition.length,
          h2hCompetitionMatches: h2hCompetition.length
        }
      });
    }

    const recentFormAverage =
      (homeRecent.rate + awayRecent.rate) / 2;

    const venueSplitAverage =
      (homeAtHome.rate + awayAway.rate) / 2;

    const probability =
      (h2h.rate + recentFormAverage + venueSplitAverage) / 3;

    let classification = "Low";

    if (probability >= 90) classification = "Very high";
    else if (probability >= 85) classification = "Good";
    else if (probability >= 80) classification = "Moderate";

    const decimalOdds = Number(odds);
    const impliedProbability =
      Number.isFinite(decimalOdds) && decimalOdds > 1
        ? 100 / decimalOdds
        : null;

    const edge = impliedProbability === null
      ? null
      : probability - impliedProbability;

    const calculation = {
      probability: Number(probability.toFixed(1)),
      classification,
      edge: edge === null ? null : Number(edge.toFixed(1)),
      impliedProbability: impliedProbability === null
        ? null
        : Number(impliedProbability.toFixed(1)),
      breakdown: {
        headToHead: Number(h2h.rate.toFixed(1)),
        recentForm: Number(recentFormAverage.toFixed(1)),
        venueSplit: Number(venueSplitAverage.toFixed(1))
      },
      samples,
      formula:
        "(H2H + average recent form + average venue split) / 3",
      note:
        "H2H is also part of the teams' historical context, so this formula may double-count related results. Historical estimates are not guarantees."
    };

    return res.status(200).json({
      success: true,
      calculation,
      probability: calculation.probability,
      edge: calculation.edge,
      impliedProbability: calculation.impliedProbability,
      classification,
      selectedCompetition: competition,
      sport,
      market,
      selection,
      teams: {
        home: homeTeam.name,
        away: awayTeam.name
      },
      sampleSizes: {
        homeRecentForm: homeRecent.matches,
        awayRecentForm: awayRecent.matches,
        homeLastFiveAtHome: homeAtHome.matches,
        awayLastFiveAway: awayAway.matches,
        headToHead: h2h.matches
      },
      samples
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message || "Statistics request failed"
    });
  }
}
