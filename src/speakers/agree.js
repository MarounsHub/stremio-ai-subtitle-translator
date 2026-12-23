// Turns two rounds of answers into one speaker per line, or none.
//
// Lines are first put together into turns: everything one person says before
// somebody else starts. A name belongs to a whole turn, so it cannot change
// in the middle of a speech.

// Longer than this and it may be somebody else, even in the middle of a sentence.
const SENTENCE_PAUSE = 2;
const TURN_PAUSE = 6;
// This much of what was answered for a turn has to be the same person.
const MAJORITY = 0.7;

const ENDS = /[.?!\u2026:\u2014\u2013-]["'\u201D\u2019)\]]*\s*$/u;
const share = (list, test) => (list.length ? list.filter(test).length / list.length : 0);
const startsSmall = (text) => /^["'\u201C\u2018\u2026.\s]*\p{Ll}/u.test(text);

/** Whether a line goes on with the sentence of the one before. Not every file has the punctuation to tell. */
export function sentenceRules(units) {
  const spoken = units.filter((unit) => unit.speech);
  const punctuated = share(spoken, (unit) => ENDS.test(unit.text)) >= 0.5;
  const capitals = share(spoken, (unit) => startsSmall(unit.text)) <= 0.5;
  return (previous, unit) => {
    if (unit.part || unit.labelled || unit.gap > SENTENCE_PAUSE || /^\s*[-\u2010-\u2015]/.test(unit.text)) return false;
    return (capitals && startsSmall(unit.text)) || (punctuated && !ENDS.test(previous.text));
  };
}

/** @returns {number[][]} the lines of each turn; lines nobody says are in none */
export function toTurns(units, rounds) {
  const continues = sentenceRules(units);
  const turns = [];
  let previous = null;
  units.forEach((unit, i) => {
    if (!unit.speech) return;
    const answers = rounds.map((answers) => answers[i]).filter(Boolean);
    const saidSame = answers.length > 0 && answers.every((answer) => answer.same);
    const goesOn = previous && (continues(previous, unit) || (saidSame && !unit.part && !unit.labelled && unit.gap <= TURN_PAUSE));
    if (goesOn) turns[turns.length - 1].push(i);
    else turns.push([i]);
    previous = unit;
  });
  return turns;
}

/** The person most answers for these lines name, when every round that answered agrees. */
function winner(lines, rounds) {
  const votes = new Map();
  let all = 0;
  let answering = 0;
  for (const answers of rounds) {
    const given = lines.map((i) => answers[i]).filter(Boolean);
    if (given.length) answering++;
    const seen = new Set();
    for (const { who } of given) {
      if (who < 0) continue;
      all++;
      const vote = votes.get(who) ?? { count: 0, rounds: 0 };
      vote.count++;
      if (!seen.has(who)) vote.rounds++;
      seen.add(who);
      votes.set(who, vote);
    }
  }
  const [who, vote] = [...votes].sort((a, b) => b[1].count - a[1].count)[0] ?? [];
  return vote && vote.rounds === answering && vote.count / all >= MAJORITY ? who : -1;
}

/**
 * @param {Array<Array<{same:boolean, who:number}|null>>} rounds one list per round, lined up with the units
 * @returns {number[]}
 */
export function agreeOnSpeakers(units, rounds) {
  const who = new Array(units.length).fill(-1);
  for (const turn of toTurns(units, rounds)) {
    const speaker = winner(turn, rounds);
    // No agreement on the whole turn: perhaps it was two people after all.
    for (const i of turn) who[i] = speaker >= 0 ? speaker : winner([i], rounds);
  }
  return who;
}
