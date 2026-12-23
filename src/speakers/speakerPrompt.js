// What the model is asked to find out who says each line. It only answers
// with a number per line; it never sees or touches the translation.

const SYSTEM = `You work out who is speaking in the subtitles of a film or an episode.

INPUT: a JSON object.
- "show": what it is.
- "characters": the people who may appear, each {"n", "name", "gender"}.
- "before" and "after": the lines around this batch, for context only.
- "lines": the lines to answer for, each {"id", "text"}; "pause" is the number of seconds of silence before a line. A long pause often means a new scene.

OUTPUT: a JSON array with one object per line, in this field order: {"id", "same", "who", "sure"}. Use exactly the ids you were given, copied as they are, and never skip a line.
- "same": decide this first. "yes" when the person who said the line before is still talking, "no" when somebody else starts, "?" when you cannot tell. People often talk for many lines in a row: a new line on screen is not a new speaker.
- "who": the "n" of the character who says the line, or 0 when it is somebody not in the list, a narrator, text on screen, or you cannot tell.
- "sure": "yes" only when something tells you; otherwise "no".

HOW TO TELL, strongest evidence first:
1. A label in the line itself, such as "JOHN: Wait!".
2. Names said aloud. A name used to call somebody ("Tony, look out!") is the LISTENER, never the speaker; the person who answers next is usually the one who was called.
3. What only one character would say: their job, their family, their plans, their way of talking.
4. The turns of the conversation: a question and its answer have different speakers; a sentence that continues over several lines has one, and so does a speech.
5. What you know about this film or episode, if you recognise the scene.

A WRONG NAME IS WORSE THAN NO NAME. Do not guess from gender alone, and do not simply alternate two names. Short lines such as "Yes" or "What?" are "sure":"yes" only when the lines around them settle it.
If the film hides who somebody is at that moment, answer 0: a name must not give the story away.`;

export const SPEAKER_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { id: { type: 'INTEGER' }, same: { type: 'STRING', enum: ['yes', 'no', '?'] }, who: { type: 'INTEGER' }, sure: { type: 'STRING', enum: ['yes', 'no'] } },
    required: ['id', 'same', 'who', 'sure'],
    propertyOrdering: ['id', 'same', 'who', 'sure'],
  },
};

const LONG_PAUSE = 3;

export function buildSpeakerRequest({ show, characters, units, ids, before, after }) {
  return {
    system: SYSTEM,
    user: JSON.stringify({
      ...(show ? { show } : {}),
      characters: characters.map((character, i) => ({ n: i + 1, ...character })),
      ...(before.length ? { before } : {}),
      ...(after.length ? { after } : {}),
      lines: units.map((unit, i) => ({ id: ids[i], text: unit.text, ...(unit.gap >= LONG_PAUSE ? { pause: Math.round(unit.gap) } : {}) })),
    }),
  };
}

export const NAMES_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { n: { type: 'INTEGER' }, short: { type: 'STRING' } },
    required: ['n', 'short'],
    propertyOrdering: ['n', 'short'],
  },
};

/** One spelling per character, in the language the viewer reads. */
export function buildNamesRequest({ show, characters, mentions, target }) {
  return {
    system: `These are the characters of a film or an episode. For each one give the short name that ${target.name} subtitles would put before what they say.

OUTPUT: a JSON array of {"n", "short"}, one for every character.
- Use the name people call them by, usually one word. "said" shows which parts of the name are spoken, and how often.
- Write it the way ${target.name} subtitles normally write that name, in the ${target.name} alphabet. No vowel marks, no explanations.
- A character known only by what they are ("Waiter", "Police Officer") is translated to ${target.name}.
- Two different characters must not get the same short name.`,
    user: JSON.stringify({
      ...(show ? { show } : {}),
      characters: characters.map((character, i) => ({ n: i + 1, ...character, ...(Object.keys(mentions[i]).length ? { said: mentions[i] } : {}) })),
    }),
  };
}
