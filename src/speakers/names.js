// The short name shown for each character: "Tony", not "Anthony Stark". One
// spelling per character for the whole film, decided once.

const TITLES = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'sir', 'lady', 'lord', 'the', 'a', 'an', 'of', 'det', 'detective', 'officer', 'agent', 'captain', 'capt', 'sgt', 'lt', 'prof', 'professor', 'king', 'queen', 'prince', 'princess', 'father', 'sister', 'aunt', 'uncle', 'young', 'old']);

const bare = (word) => word.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');

/** How often each part of each character's name is said, e.g. {Tony: 41, Stark: 12}. */
export function countMentions(characters, texts) {
  const said = new Map();
  for (const word of texts.join('\n').split(/[^\p{L}\d'’-]+/u)) {
    // "Tony's" is Tony.
    const name = word.replace(/['’]s$/i, '');
    said.set(name, (said.get(name) || 0) + 1);
  }
  return characters.map(({ name }) =>
    Object.fromEntries(
      name
        .split(' ')
        .map(bare)
        .filter((part) => part && !TITLES.has(part.toLowerCase()) && said.has(part))
        .map((part) => [part, said.get(part)]),
    ),
  );
}

/** Short names in the language the list is in, without asking anyone: the part people actually say. */
export function shortNames(characters, mentions) {
  const short = characters.map(({ name }, i) => {
    const best = Object.entries(mentions[i]).sort((a, b) => b[1] - a[1])[0]?.[0];
    // Nobody says it: the first name, or all of "The Waiter".
    const words = name.split(' ');
    return best || (TITLES.has(bare(words[0]).toLowerCase()) ? name : words[0]);
  });
  return distinct(short, characters);
}

/** Two people with the same short name would be worse than long names. */
export function distinct(short, characters) {
  return short.map((name, i) => (short.some((other, k) => k !== i && other === name) ? characters[i].name : name));
}
