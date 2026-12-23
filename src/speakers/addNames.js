// Writes the names into the subtitles.

import { wrapLine } from '../srt/wrap.js';
import { markLabel, splitDialogue, withName } from './units.js';

// After this much silence the name is shown again, even for the same person.
const NEW_SCENE_SECONDS = 10;

/**
 * Which units get a name: only when somebody else starts speaking. After a
 * line nobody could be named for, the next known speaker is named again.
 * @returns {Array<string|null>} one entry per unit
 */
export function namesToShow(units, who, names) {
  let last = -1;
  return units.map((unit, i) => {
    if (unit.gap >= NEW_SCENE_SECONDS) last = -1;
    if (!unit.speech) return null;
    const speaker = who[i];
    const changed = speaker !== last;
    last = speaker;
    // The file already says it itself.
    return speaker < 0 || !changed || unit.labelled ? null : names[speaker] || null;
  });
}

// The file says it itself; the name only has to be marked.
const OWN_LABEL = Symbol('own label');

/**
 * @param {string[]} texts what is shown, one per subtitle: the translation, or the original
 * @param {string[]} originals the texts the units were made from
 */
export function addNames(texts, originals, units, shown) {
  const perCue = texts.map(() => []);
  units.forEach((unit, i) => perCue[unit.cue].push(unit.labelled && unit.speech ? OWN_LABEL : shown[i]));
  const put = (text, name) => (name === OWN_LABEL ? markLabel(text) : name ? withName(text, name) : text);

  return texts.map((text, i) => {
    const names = perCue[i];
    if (!names.some(Boolean)) return text;
    if (names.length > 1) {
      const parts = splitDialogue(text);
      // The translation merged or split the dialogue: there is no telling which half is whose.
      if (parts.length !== names.length) return text;
      return parts.map((part, k) => put(part, names[k])).join('\n');
    }
    if (names[0] === OWN_LABEL) return markLabel(text);
    // A break that was only put there to fit the screen moves along with the longer text.
    const joined = originals[i].includes('\n') ? text : text.replace(/\n/g, ' ');
    return wrapLine(withName(joined, names[0]));
  });
}
