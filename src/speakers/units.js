// A "unit" is what one person says inside a subtitle. Most subtitles are one
// unit; "- Hi.\n- Hello." is two, and each may need its own name.

import { hasWords } from '../translate/lineKinds.js';

const DASH = /^\s*[-\u2010-\u2015\u05BE]\s*/;
// A subtitle for the hard of hearing may already say who speaks: "JOHN: Wait!"
const LABEL = /^\s*[-\u2010-\u2015]?\s*[\p{Lu}][\p{Lu}\d .'’#-]{1,24}:\s/u;

/** The parts of a subtitle that begin with a dash; one part when it is not a dialogue. */
export function splitDialogue(text) {
  const parts = [];
  for (const line of text.split('\n')) {
    if (DASH.test(line) || !parts.length) parts.push(line);
    else parts[parts.length - 1] += `\n${line}`;
  }
  const dashes = parts.filter((part) => DASH.test(part)).length;
  return dashes >= 2 || (dashes === 1 && parts.length === 2) ? parts : [text];
}

/** Somebody says this: not only a sound, music or a sign in brackets. */
export function isSpeech(text) {
  const spoken = text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  return !/[♪♫]/.test(text) && hasWords(spoken);
}

const seconds = (time) => {
  const [h, m, s] = time.replace(',', '.').split(':').map(Number);
  return h * 3600 + m * 60 + s;
};

/**
 * @param {Array<{start:string, end:string, text:string}>} cues
 * @returns {Array<{cue:number, part:number, text:string, gap:number, speech:boolean, labelled:boolean}>}
 *   gap = seconds of silence before it. A long one usually means another scene.
 */
export function toUnits(cues) {
  return cues.flatMap((cue, i) => {
    const gap = i ? Math.max(0, seconds(cue.start) - seconds(cues[i - 1].end)) : 0;
    return splitDialogue(cue.text).map((text, part) => ({
      cue: i,
      part,
      text,
      gap: part ? 0 : gap,
      speech: isSpeech(text),
      labelled: LABEL.test(text),
    }));
  });
}

/** Puts the name after the dash, if there is one. */
export const withName = (text, name) => {
  const dash = DASH.exec(text)?.[0] ?? '';
  return `${dash}${name}: ${text.slice(dash.length).trimStart()}`;
};
