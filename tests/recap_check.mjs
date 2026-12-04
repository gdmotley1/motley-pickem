/**
 * Offline checks for src/lib/weekRecap.js, driven by tests/test_recap.py.
 *
 * Node rather than pytest because the module under test is JavaScript, and against
 * tests/fixtures/week1_board.json, which is the real 2026 Week 1 slate, board and roster
 * shaped exactly as get_slate, get_board and list_seats return them.
 *
 * A real week is the right fixture here rather than a made-up one. The recap's whole
 * claim is that it describes what happened, so the assertions below are the numbers the
 * family actually saw: Grant 186, James 179, and the three upsets that landed. If a
 * detector drifts, it drifts away from a week somebody remembers.
 *
 * Prints one line per check and exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const { ceiling, weekRecap, decisiveGames, upsets, playerBreakdown, calledLine } = await import(
  pathToFileURL(join(root, 'src', 'lib', 'weekRecap.js')).href
)

const fx = JSON.parse(
  readFileSync(join(root, 'tests', 'fixtures', 'week1_board.json'), 'utf-8'),
)

let failed = 0
const check = (name, cond, detail = '') => {
  if (!cond) failed++
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}

/* ---------------------------------------------------------------- the ceiling */

check('a perfect week captures the whole pot', ceiling(20, 20) === 210)
check('16 of 20 could have been worth 200', ceiling(16, 20) === 200)
check('10 of 20 could have been worth 155', ceiling(10, 20) === 155)
check('nothing right is worth nothing', ceiling(0, 20) === 0)
check('more correct than played is clamped', ceiling(25, 20) === 210)
check('an empty week has no ceiling', ceiling(3, 0) === 0)

/* ------------------------------------------------------------------ the totals */

const r = weekRecap(fx.slate, fx.board, fx.seats)
const by = Object.fromEntries(r.players.map((p) => [p.name, p]))

check('the week is complete', r.complete === true)
check('all four are ranked', r.players.length === 4)
check('Grant finished on 186', by.Grant.points === 186, String(by.Grant.points))
check('James finished on 179', by.James.points === 179, String(by.James.points))
check('Parker finished on 164', by.Parker.points === 164, String(by.Parker.points))
check('Nicole finished on 147', by.Nicole.points === 147, String(by.Nicole.points))
check('Grant and James both went 16-4', by.Grant.correct === 16 && by.James.correct === 16)
check('Grant won it alone', r.leaders.length === 1 && r.leaders[0].name === 'Grant')
check('the margin was 7', r.margin === 7, String(r.margin))
check('the week was not shared', r.shared === false)
check('nobody was auto-picked', r.players.every((p) => p.autos === 0))

/* ------------------------------------------------------- ranking, not picking

   The point of this stat: Nicole finished last on points and still ranked her week
   better than anyone. If that inverts, the metric has broken. */

check('Grant captured 93% of his ceiling', by.Grant.captured === 93, String(by.Grant.captured))
check('Nicole captured 95% of hers', by.Nicole.captured === 95, String(by.Nicole.captured))
check(
  'the best ranker is not the week winner',
  by.Nicole.captured > by.Grant.captured,
  `Nicole ${by.Nicole.captured} vs Grant ${by.Grant.captured}`,
)
check(
  'captured never exceeds 100',
  r.players.every((p) => p.captured <= 100),
  JSON.stringify(r.players.map((p) => p.captured)),
)
check(
  'the ceiling matches the ceiling function',
  r.players.every((p) => p.ceiling === ceiling(p.correct, p.games)),
)

/* --------------------------------------------------------- the counterfactuals */

const d = decisiveGames(fx.slate, fx.board, new Map(fx.seats.map((s) => [s.id, s.name])))
const labels = d.map((x) => x.label)

check('two results would have changed the week', d.length === 2, labels.join(' | '))
check('Colorado at Georgia Tech is one of them', labels.includes('COLO at GT'), labels.join(' | '))
check('UNLV at Hawaii is the other', labels.includes('UNLV at HAW'), labels.join(' | '))

const colo = d.find((x) => x.label === 'COLO at GT')
const unlv = d.find((x) => x.label === 'UNLV at HAW')
check('flipping Colorado hands it to James alone',
  colo.leaders.length === 1 && colo.leaders[0] === 'James', JSON.stringify(colo.leaders))
check('flipping UNLV makes it a tie', unlv.shared === true && unlv.leaders.length === 2,
  JSON.stringify(unlv.leaders))
check('the tie is Grant and James', unlv.leaders.includes('Grant') && unlv.leaders.includes('James'))
check('every decisive game names what would have happened instead',
  d.every((x) => x.instead && x.actual && x.instead !== x.actual))

/* The Week tab tells a reversal as a score, so the runner-up in the flipped week has to
   be right: GT holding on is James 196, Grant 194. A reversal reads before a tie. */
check('the outright reversal is listed first', d[0].label === 'COLO at GT' && d[0].reversal === true)
check('flipping Colorado leaves Grant second on 194',
  colo.points === 196 && colo.next && colo.next.points === 194 && colo.next.names.join() === 'Grant',
  JSON.stringify(colo.next))
check('the UNLV flip is a tie, not a reversal', unlv.reversal === false && unlv.points === 176)

const { stakes, race, unanimous, alone, headToHead } = await import(
  pathToFileURL(join(root, 'src', 'lib', 'weekRecap.js')).href
)
const gtGame = fx.slate.find((g) => g.home_abbr === 'GT')
const gtStakes = stakes(gtGame, fx.board)
check('all four had Georgia Tech, and all four lost it',
  gtStakes.length === 4 && gtStakes.every((s) => s.pick === 'GT' && !s.won), JSON.stringify(gtStakes))
check('the biggest wager on it was James at 17', gtStakes[0].name === 'James' && gtStakes[0].confidence === 17)

const rc = race(fx.slate, fx.board, fx.seats)
const nameById = new Map(fx.seats.map((s) => [s.id, s.name]))
check('the race has a step for every game', rc.steps.length === 20, String(rc.steps.length))
check('the lead changed hands five times', rc.changes === 5, String(rc.changes))
check('Grant took the lead for good after game 15', rc.lockedAt === 15, String(rc.lockedAt))
check('game 15 was UNLV at Hawaii', rc.steps[14].label === 'UNLV at HAW', rc.steps[14].label)
check('Parker led the most games, 7', rc.ledMost.games === 7 && rc.ledMost.ids.map((id) => nameById.get(id)).join() === 'Parker',
  JSON.stringify(rc.ledMost))
check('the last step is the final table',
  rc.steps[19].points[1] === 186 && rc.steps[19].points[2] === 179 && rc.steps[19].rank[1] === 1)
/* Invented, and says so: James takes NEV and SMU, Grant takes LOU, and they finish level
   on 182. A shared week was never led "for good" by anybody. */
const swap = { 'James|WKU': 'NEV', 'James|FSU': 'SMU', 'Grant|MISS': 'LOU' }
const level = fx.board.map((x) => (swap[`${x.player_name}|${x.pick_abbr}`] ? { ...x, pick_abbr: swap[`${x.player_name}|${x.pick_abbr}`] } : x))
const levelRace = race(fx.slate, level, fx.seats)
check('the invented shared week really is level on 182',
  levelRace.steps[19].points[1] === 182 && levelRace.steps[19].points[2] === 182, JSON.stringify(levelRace.steps[19].points))
check('a shared week has no lead taken for good', levelRace.lockedAt === null, String(levelRace.lockedAt))

const un = unanimous(fx.slate, fx.board, fx.seats)
check('all four agreed on nine games', un.length === 9, un.map((x) => x.pick).join(' '))
check('six of them held', un.filter((x) => x.won).length === 6)
check('GT, OKST and FSU burned everyone',
  un.filter((x) => !x.won).map((x) => x.pick).join() === 'GT,OKST,FSU', un.filter((x) => !x.won).map((x) => x.pick).join())
check('47 points went down with Georgia Tech', un.find((x) => x.pick === 'GT').total === 47)

const al = Object.fromEntries(alone(fx.slate, fx.board, fx.seats).map((p) => [p.name, p]))
check('Nicole went alone five times', al.Nicole.picks.length === 5 && al.Nicole.right === 0,
  al.Nicole.picks.map((x) => x.pick).join(' '))
check('Parker went alone three times', al.Parker.picks.length === 3 && al.Parker.right === 0)
check('Grant and James never went alone', al.Grant.picks.length === 0 && al.James.picks.length === 0)

const h = headToHead(fx.slate, fx.board, r.players, 1)
check("Grant's rival is the runner-up, James", h.rival.name === 'James' && h.gap === 7)
check('the head to head adds up to the gap',
  [...h.gained, ...h.lost].reduce((n, x) => n + x.net, 0) === 7)
check('Grant pulled ahead most on UNLV at Hawaii, 10 to 3',
  h.gained[0].label === 'UNLV at HAW' && h.gained[0].net === 7 && h.gained[0].theirs.confidence === 3)
check('James got 6 back on each of Cincinnati and Michigan State',
  h.lost.slice(0, 2).every((x) => x.net === -6), h.lost.map((x) => `${x.label} ${x.net}`).join(' | '))
const hj = headToHead(fx.slate, fx.board, r.players, 2)
check("James's rival is the winner, Grant", hj.rival.name === 'Grant' && hj.gap === -7)

check('the six games everyone got are named',
  r.sweepGames.map((x) => x.winner).join() === 'MSU,USC,ALA,UGA,ORE,TEX', r.sweepGames.map((x) => x.winner).join())

const { schoolField, schoolBadge } = await import(pathToFileURL(join(root, 'src', 'lib', 'schoolField.js')).href)
const teams = Object.fromEntries(JSON.parse(readFileSync(join(root, 'static', 'data', 'teams.json'), 'utf-8')).map((t) => [t.id, t]))
check('Arkansas paints the week cardinal with white type',
  JSON.stringify(schoolField(teams['8'])) === JSON.stringify({ field: '#a32136', ink: '#ffffff' }), JSON.stringify(schoolField(teams['8'])))
check('Tulane paints it green', schoolField(teams['2655']).field === '#006747', schoolField(teams['2655']).field)
check('Kennesaw State gold takes dark type', schoolField(teams['338']).ink === '#111111', JSON.stringify(schoolField(teams['338'])))
check('Georgia paints it red, not charcoal', schoolField(teams['61']).field === '#ba0c2f', schoolField(teams['61']).field)
check('a seat with no school falls back to its own color', schoolField(undefined, '#8A2E4F').field === '#8A2E4F')

/* The solid block a rank sits on: the school's second colour, unless that is a white or a
   pale grey. Grant, 2026-09-28: James wears North Texas, whose second colour is #ffffff,
   "so on the scoreboard it shows as a white square bc the number is white too". */
const contrast = (a, b) => {
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const lum = (h) => {
    const [r, g, bl] = [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [lum(a) + 0.05, lum(b) + 0.05]
  return Math.max(x, y) / Math.min(x, y)
}
const unt = schoolBadge(teams['249'])
check('North Texas gets its green, not its white', unt.field === '#068f33' && unt.ink === '#ffffff',
  JSON.stringify(unt))
check('a pale grey is no better than white: Ohio State takes scarlet',
  schoolBadge(teams['194']).field === '#ba0c2f', JSON.stringify(schoolBadge(teams['194'])))
check('a real school colour is kept: Michigan stays gold and takes dark type',
  schoolBadge(teams['130']).field === '#ffcb05' && schoolBadge(teams['130']).ink === '#111111',
  JSON.stringify(schoolBadge(teams['130'])))
check('a charcoal second colour is not a neutral: Georgia keeps it',
  schoolBadge(teams['61']).field === '#413f3e' && schoolBadge(teams['61']).ink === '#ffffff',
  JSON.stringify(schoolBadge(teams['61'])))
check('a seat with no school still falls back to its own colour',
  schoolBadge(undefined, '#8A2E4F').field === '#8A2E4F')

/* The whole library, because the bug was invisible until one player picked one school. */
const badges = Object.values(teams).map((t) => [t.school, schoolBadge(t)])
const unreadable = badges.filter(([, b]) => contrast(b.field, b.ink) < 3)
check('every school in the library carries a readable rank', unreadable.length === 0,
  unreadable.map(([s, b]) => `${s} ${b.field}/${b.ink} ${contrast(b.field, b.ink).toFixed(2)}`).join(' | '))
const white = badges.filter(([, b]) => b.field.toLowerCase() === '#ffffff')
check('no school is painted flat white', white.length === 0, white.map(([s]) => s).join(' | '))

/* A week nobody could have swung with one result must come back empty rather than
   inventing a nearest miss. Forty points clear is out of reach of any single game. */
const runaway = fx.board.map((row) =>
  row.player_name === 'Grant' ? row : { ...row, pick_abbr: 'ZZZ' },
)
check('a runaway week has no decisive game',
  decisiveGames(fx.slate, runaway, new Map(fx.seats.map((s) => [s.id, s.name]))).length === 0)

/* ----------------------------------------------------------------- the upsets */

const u = upsets(fx.slate, fx.board)
check('three favourites lost', u.length === 3, u.map((x) => x.label).join(' | '))
check('they are ordered by how big the upset was', u[0].line >= u[1].line && u[1].line >= u[2].line)
check('Tulsa was the biggest at 13.5', u[0].label === 'OKST at TLSA' && u[0].line === 13.5)
check('nobody called Tulsa', u[0].calledBy.length === 0)
check('nobody called Colorado',
  u.find((x) => x.label === 'COLO at GT').calledBy.length === 0)

const nev = u.find((x) => x.label === 'WKU at NEV')
check('two people called Nevada', nev.calledBy.length === 2, nev.calledBy.join(', '))
check('they were Grant and Nicole',
  nev.calledBy.includes('Grant') && nev.calledBy.includes('Nicole'))

/* By the numbers says who called which upset. Week 2 read "Grant, Parker and Nicole called
   FAU and USF" when only Nicole had USF (copy audit, 2026-09-14). */
check('Week 1 names both Nevada callers', calledLine(u) === 'Grant and Nicole called NEV', calledLine(u))
const wk2 = [
  { winner: 'FAU', calledBy: ['Grant', 'Parker', 'Nicole'] },
  { winner: 'USF', calledBy: ['Nicole'] },
  { winner: 'OKST', calledBy: [] },
]
check('each set of callers gets its own sentence',
  calledLine(wk2) === 'Grant, Parker and Nicole called FAU. Nicole called USF', calledLine(wk2))
check('the same callers share one sentence',
  calledLine([{ winner: 'A', calledBy: ['Nicole', 'Grant'] }, { winner: 'B', calledBy: ['Grant', 'Nicole'] }]) ===
    'Nicole and Grant called A and B')
check('nobody calling anything is an empty line', calledLine([{ winner: 'A', calledBy: [] }]) === '')

/* -------------------------------------------------------- the rest of the week */

check('favourites went 17 of 20', r.chalk.won === 17 && r.chalk.of === 20,
  `${r.chalk.won}/${r.chalk.of}`)
check('the family went 0-for on three games', r.whiffs.length === 3,
  r.whiffs.map((w) => w.label).join(' | '))
check('SMU at Florida State is one of them',
  r.whiffs.some((w) => w.label === 'SMU at FSU'), r.whiffs.map((w) => w.label).join(' | '))
check('six games were unanimous and right', r.sweeps === 6, String(r.sweeps))

/* ------------------------------------------------------------ gained and lost */

const pb = playerBreakdown(fx.slate, fx.board, fx.seats)
const nicole = pb.find((p) => p.name === 'Nicole')
/* Miami at Stanford and Wisconsin at Notre Dame both cost Nicole exactly 16.0 against
   the field. The tie breaks toward the game she committed more to, which is Notre Dame
   at 2 rather than Stanford at 1. Without that rule this flips on kickoff order. */
check('Nicole lost the most ground at Notre Dame', nicole.worst.label === 'WIS at ND',
  nicole.worst && nicole.worst.label)
check('the tie really was a tie', nicole.worst.edge === -16)
check('and it broke toward the bigger commitment', nicole.worst.confidence === 2)
check('and it was a losing pick', nicole.worst.won === false)
check('a gain is positive and a loss is negative',
  pb.every((p) => (!p.best || p.best.edge > 0) && (!p.worst || p.worst.edge < 0)))
check('solo correct picks are counted',
  pb.every((p) => p.soloRight >= 0 && p.soloRight <= p.correct))

/* -------------------------------------------------- a week still being played */

const midweek = fx.slate.map((g, i) => (i < 5 ? g : { ...g, winner_abbr: null }))
const partial = weekRecap(midweek, fx.board, fx.seats)
check('an unfinished week is not complete', partial.complete === false)
check('and it publishes no recap', partial.decisive.length === 0 && partial.upsets.length === 0)
check('but it still ranks everyone', partial.players.length === 4)

/* ==========================================================================
   src/lib/seasonStats.js

   Week 1 is real; weeks 2 and 3 below are invented, and say so. The season maths is
   arithmetic over weekly rows, so a synthetic set is the right fixture for it: it can
   hold a tied week, a week nobody has played yet and a shared record, none of which
   one real week contains. */

const { seasonStats, seasonTotals, weekHistory, slateSizes } = await import(
  pathToFileURL(join(root, 'src', 'lib', 'seasonStats.js')).href
)

const seat = (id) => fx.seats.find((s) => s.id === id)
const row = (id, week_no, label, points, correct, games) => ({
  player_id: id,
  player_name: seat(id).name,
  player_color: seat(id).color,
  player_team: seat(id).team_id,
  week_no,
  week_label: label,
  points,
  correct,
  games,
})

const seasonRows = [
  // Week 1: the real result.
  row(1, 1, 'Week 1', 186, 16, 20),
  row(2, 1, 'Week 1', 179, 16, 20),
  row(3, 1, 'Week 1', 164, 12, 20),
  row(4, 1, 'Week 1', 147, 10, 20),
  // Week 2: invented, and built to exercise the ties. Grant and James finish level on
  // points AND end the season level on record, so both a shared week and a shared
  // season record get rendered.
  row(1, 2, 'Week 2', 150, 13, 20),
  row(2, 2, 'Week 2', 150, 13, 20),
  row(3, 2, 'Week 2', 120, 11, 20),
  row(4, 2, 'Week 2', 140, 12, 20),
  // Week 3: invented, nothing graded yet.
  row(1, 3, 'Week 3', 0, 0, 0),
  row(2, 3, 'Week 3', 0, 0, 0),
  row(3, 3, 'Week 3', 0, 0, 0),
  row(4, 3, 'Week 3', 0, 0, 0),
]

const s = seasonStats(seasonRows, fx.seats)
const sby = Object.fromEntries(s.players.map((p) => [p.name, p]))

check('an ungraded week is not counted as played', s.played === 2, String(s.played))
check('history runs newest week first', s.weeks[0].week_no === 3)
check('a week with nothing graded has no winner', s.weeks[0].winners.length === 0)
check('week 2 was shared', s.weeks.find((w) => w.week_no === 2).shared === true)
check('and shared by Grant and James',
  s.weeks.find((w) => w.week_no === 2).winners.map((x) => x.name).sort().join(',') === 'Grant,James')
check('week 1 was won outright', s.weeks.find((w) => w.week_no === 1).shared === false)

check('season points add up', sby.Grant.points === 336, String(sby.Grant.points))
check('Grant leads the season', sby.Grant.rank === 1 && sby.James.rank === 2)
check('only graded weeks count towards weeks played', sby.Grant.weeks === 2, String(sby.Grant.weeks))
check('a shared week counts for both people who shared it',
  sby.Grant.weeksWon === 2 && sby.James.weeksWon === 1,
  `Grant ${sby.Grant.weeksWon}, James ${sby.James.weeksWon}`)
check('and for nobody else', sby.Nicole.weeksWon === 0 && sby.Parker.weeksWon === 0)
check('weeks won never exceeds weeks graded',
  s.players.every((p) => p.weeksWon <= s.played))

/* The trap this stat exists to avoid. Grant went 16/20 then 13/20, so his season ceiling
   is 200 + 182 = 382, the two weekly ceilings added. Applying the formula to the season
   totals instead gives ceiling(29, 40) = 754, which would report his efficiency as 45%
   and make the whole column meaningless. */
check('the season ceiling is the sum of the weekly ceilings',
  sby.Grant.ceiling === 382 && sby.Grant.ceiling === ceiling(16, 20) + ceiling(13, 20),
  `${sby.Grant.ceiling} vs ${ceiling(16, 20) + ceiling(13, 20)}`)
check('it is not the formula applied to season totals',
  sby.Grant.ceiling !== ceiling(29, 40), String(ceiling(29, 40)))
check('season efficiency reads as a sane percentage',
  sby.Grant.captured === 88, String(sby.Grant.captured))
check('nobody exceeds their season ceiling',
  s.players.every((p) => p.points <= p.ceiling))

check('best and worst week are found', sby.Grant.best.week_no === 1 && sby.Grant.worst.week_no === 2)

const recs = Object.fromEntries(s.records.map((x) => [x.key, x]))
check('the best week on record is Grant in Week 1', recs.bestWeek.value === '186' &&
  recs.bestWeek.who === 'Grant, Week 1', recs.bestWeek.who)
/* Grant and James both finished 29 of 40. A superlative nobody holds outright is
   shared rather than broken by a tiebreak the house rules do not have. */
check('a tied record names both holders',
  recs.accuracy.who === 'Grant and James', recs.accuracy.who)
check('every record names who holds it', s.records.every((x) => x.who && x.value))

check('an empty season produces nothing rather than throwing',
  seasonStats([], fx.seats).players.length === 0 && seasonTotals([], fx.seats).length === 0)
check('history of nothing is an empty list', weekHistory([]).length === 0)

/* ------------------------------------------------------ a week one game in

   The bug, as it looked on 2026-09-12. One game into Week 2 the Season tab dived every
   form line to near zero, called Grant's worst week a 0, and credited Nicole with winning
   Week 2 because she led after a single game. A week is finished once all twenty games
   are graded, or once a later week has a graded game. Points count live either way. */

const oneGameIn = [
  row(1, 1, 'Week 1', 186, 16, 20), row(2, 1, 'Week 1', 179, 16, 20),
  row(3, 1, 'Week 1', 164, 12, 20), row(4, 1, 'Week 1', 147, 10, 20),
  row(1, 2, 'Week 2', 0, 0, 1), row(2, 2, 'Week 2', 7, 1, 1),
  row(3, 2, 'Week 2', 1, 1, 1), row(4, 2, 'Week 2', 13, 1, 1),
]
const mid = seasonStats(oneGameIn, fx.seats)
const mby = Object.fromEntries(mid.players.map((p) => [p.name, p]))
check('a week one game in is not in the books', mid.played === 1, String(mid.played))
check('and leading it after one game is not winning it',
  mid.weeks.find((w) => w.week_no === 2).winners.length === 0 && mby.Nicole.weeksWon === 0,
  `Nicole ${mby.Nicole.weeksWon}`)
check('its points still count towards the standings',
  mby.Nicole.points === 160 && mby.Grant.points === 186, `${mby.Nicole.points} ${mby.Grant.points}`)
check('an unfinished week cannot be anybody\'s worst week',
  mby.Grant.worst.week_no === 1 && mby.Grant.worst.points === 186, JSON.stringify(mby.Grant.worst))
check('a player with graded picks is in the standings before any week finishes',
  seasonStats(oneGameIn.filter((r) => r.week_no === 2), fx.seats).players.length === 4)

const nextWeekStarted = seasonStats([...oneGameIn, row(1, 3, 'Week 3', 5, 1, 1)], fx.seats)
check('a graded game in a later week finishes the one before it', nextWeekStarted.played === 2,
  String(nextWeekStarted.played))
check('and then it has a winner',
  nextWeekStarted.weeks.find((w) => w.week_no === 2).winners.map((x) => x.name).join() === 'Nicole')

/* Conference championship weekend has ten FBS games, all ten published (Week 14,
   2026-12-04), and it is the pool's last week, so no later week ever finishes it. It
   counts once its own ten are graded, by the size list_weeks reports. */
const champ = [
  ...oneGameIn.filter((r) => r.week_no === 1),
  row(1, 14, 'Week 14', 48, 8, 10), row(2, 14, 'Week 14', 51, 9, 10),
  row(3, 14, 'Week 14', 40, 7, 10), row(4, 14, 'Week 14', 33, 6, 10),
]
const sizes = slateSizes([
  { week_no: 1, slate_size: 20 }, { week_no: 14, slate_size: 10 }, { week_no: 15, slate_size: 0 },
])
check('slateSizes keeps real sizes and drops empty weeks',
  sizes.get(14) === 10 && sizes.get(1) === 20 && !sizes.has(15), JSON.stringify([...sizes]))
const champDone = seasonStats(champ, fx.seats, sizes)
check('a ten-game last week is in the books once its ten are graded', champDone.played === 2,
  String(champDone.played))
check('and it has a winner',
  champDone.weeks.find((w) => w.week_no === 14).winners.map((x) => x.name).join() === 'James')
const champHalf = seasonStats(
  champ.map((r) => (r.week_no === 14 ? { ...r, games: 5 } : r)), fx.seats, sizes)
check('but not with five of its ten graded', champHalf.played === 1, String(champHalf.played))
check('without the sizes it would never finish, which is the bug',
  seasonStats(champ, fx.seats).played === 1)

/* ==========================================================================
   src/lib/weekNav.js

   The arrows on the Week tab. Since 2026-09-12 the tab shows finished weeks only and opens
   on the newest one, so the edge that matters is the week being played: never reachable. */

const { recapWeeks, weekStatus, isComplete, weekNav, boardWeeks, boardNav, winnersByWeek } = await import(
  pathToFileURL(join(root, 'src', 'lib', 'weekNav.js')).href
)

const wk = (id, no, over = {}) => ({
  id, week_no: no, label: `Week ${no}`, published: true,
  starts_at: null, ends_at: null, slate_size: 20, graded: 20, ...over,
})

// Ids deliberately do NOT equal week numbers here: they do in production today, and
// building navigation on that coincidence is exactly what migration 011 exists to avoid.
const WEEKS = [
  wk(101, 1),
  wk(102, 2, { graded: 7 }),                       // in progress
  wk(103, 3, { published: false, slate_size: 0, graded: 0 }),
  wk(104, 4, { published: true, slate_size: 0, graded: 0 }),
  wk(105, 5, { graded: 0 }),
]
/* Today, exactly: Week 1 final, Week 2 being played. */
check('only the finished week is on the tab', recapWeeks(WEEKS).map((w) => w.week_no).join(',') === '1')
const today = weekNav(WEEKS, 101)
check('it opens on Week 1', today.latest && today.latest.id === 101)
check('and both arrows are dead', today.prev === null && today.next === null && today.isLatest === true)
check('the week being played cannot be viewed',
  (() => { const n = weekNav(WEEKS, 102); return !n.current && !n.prev && !n.next })())

/* After Week 2 finishes, with Week 3 under way. */
const LATER = [wk(101, 1), wk(102, 2), wk(106, 3, { graded: 4 })]
const atLatest = weekNav(LATER, 102)
const atFirst = weekNav(LATER, 101)
check('the tab then opens on Week 2', atLatest.latest.id === 102 && atLatest.isLatest === true)
check('back goes to Week 1', atLatest.prev && atLatest.prev.id === 101)
check('forward never reaches Week 3 while it is played', atLatest.next === null)
check('on Week 1 forward goes to Week 2', atFirst.next && atFirst.next.id === 102 && atFirst.prev === null)
check('an older week knows it is not the latest', atFirst.isLatest === false)
check('navigation is by id, not by week number', atFirst.next.week_no === 2)

check('a week with a result missing still counts once a later week has one',
  recapWeeks([wk(1, 1, { graded: 19 }), wk(2, 2, { graded: 3 })]).map((w) => w.week_no).join(',') === '1')
check('weeks come back oldest first',
  recapWeeks([wk(3, 3), wk(1, 1), wk(2, 2)]).map((w) => w.week_no).join(',') === '1,2,3')
check('unpublished and slate-less weeks are never on the tab',
  recapWeeks([wk(1, 1, { published: false }), wk(2, 2, { slate_size: 0, graded: 0 })]).length === 0)
check('no weeks at all does not throw',
  (() => { const n = weekNav(null, 1); return n.list.length === 0 && !n.current && n.latest === null })())

check('an unpublished week says so', weekStatus(WEEKS[2]) === 'not published')
check('a published week with no slate says so', weekStatus(WEEKS[3]) === 'no slate yet')
check('a published slate with nothing graded says so', weekStatus(WEEKS[4]) === 'no results yet')
check('a part-graded week is in progress', weekStatus(WEEKS[1]) === 'in progress')
check('a finished week has no status, so a result shows instead',
  weekStatus(WEEKS[0]) === null)
check('complete means every game graded',
  isComplete(WEEKS[0]) === true && isComplete(WEEKS[1]) === false)
check('a week with no slate is never complete', isComplete(WEEKS[3]) === false)

const wins = winnersByWeek([
  row(1, 1, 'Week 1', 186, 16, 20), row(2, 1, 'Week 1', 179, 16, 20),
  row(1, 2, 'Week 2', 150, 13, 20), row(2, 2, 'Week 2', 150, 13, 20),
  row(1, 3, 'Week 3', 0, 0, 0),
])
check('the week winner is found', wins.get(1).names.join() === 'Grant' && wins.get(1).points === 186)
check('a tied week names both', wins.get(2).names.sort().join(' & ') === 'Grant & James')
check('a week with nothing graded has no winner', wins.get(3) === undefined)

/* ==========================================================================
   src/lib/weekNav.js, the Board's half

   Grant asked for the previous weeks' boards on 2026-09-28. Different rule from the Week
   tab's: the Board is the scoreboard, so the week being played is where it opens and a
   week mid-flight is a real destination. The edge that matters here is the other one,
   forward: a week published early must never be one tap away with every pick hidden. */

// WEEKS again: 101 final, 102 being played, 103 unpublished, 104 published with no slate,
// 105 published with a slate and nothing graded.
const board = boardNav(WEEKS, 102, null)
check('the Board opens on the week being played', board.current && board.current.id === 102)
check('it can step back to Week 1', board.prev && board.prev.id === 101)
check('and never forward past the week being played', board.next === null && board.isLatest === true)
check('a week nobody published is not a destination',
  boardWeeks(WEEKS, 102).map((w) => w.week_no).join(',') === '1,2')

/* The T-18h auto-publish net can put next week's slate up while this one is still being
   played. It carries no picks anyone may see and no score, so the arrow stops short. */
const EARLY = [wk(101, 1), wk(102, 2, { graded: 7 }), wk(107, 3, { graded: 0 })]
check('a week published early is still not reachable', boardNav(EARLY, 102, null).next === null)
check('and it is not in the jump list either',
  boardWeeks(EARLY, 102).map((w) => w.week_no).join(',') === '1,2')

const stepped = boardNav(WEEKS, 102, 101)
check('stepped back, the Board is on Week 1', stepped.current.id === 101)
check('back is then dead and forward returns to the week being played',
  stepped.prev === null && stepped.next.id === 102)
check('an unpublished current week is still where the Board sits, with its own empty state',
  (() => { const n = boardNav([wk(101, 1), wk(103, 3, { published: false, slate_size: 0, graded: 0 })], 103, null)
           return n.current && n.current.id === 103 && n.prev.id === 101 })())
check('the Board does not throw before the week list arrives',
  (() => { const n = boardNav(null, 102, null); return n.list.length === 0 && !n.current })())
check('a week the pager cannot place leaves both arrows dead rather than guessing',
  (() => { const n = boardNav(WEEKS, 102, 999); return !n.current && !n.prev && !n.next })())

/* What the jump list is allowed to call a result. The Board can reach a week in progress,
   and printing its leader in the same place a winner goes would read as a won week. */
check('the week being played is not complete, so it shows its status',
  isComplete(WEEKS[1]) === false && weekStatus(WEEKS[1]) === 'in progress')

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed')
process.exit(failed ? 1 : 0)
