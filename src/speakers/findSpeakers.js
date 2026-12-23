// Who says each unit: the file is cut into batches, and each batch is asked
// about with some of the lines around it.

import { createSemaphore } from '../util/semaphore.js';
import { NAMES_SCHEMA, SPEAKER_SCHEMA, buildNamesRequest, buildSpeakerRequest } from './speakerPrompt.js';
import { agreeOnSpeakers } from './agree.js';
import { countMentions, distinct, shortNames } from './names.js';

// Large pieces: a longer stretch of story tells more, and the free tier
// counts requests, only twenty a day for the stronger models.
const LARGEST = 800;
const BEFORE = 25;
const AFTER = 6;

// As in translate/lineIds.js: ids that do not follow each other can only be copied.
const unitIds = (count) => Array.from({ length: count }, (_, i) => 100 + ((i * 37 + 11) % 1009));

const runLimited = createSemaphore(4);

/** Where the batches of a round begin. The second round is cut elsewhere, so no line is near an edge twice. */
const startsOf = (count, round) => {
  if (!count) return [];
  const pieces = Math.ceil(count / LARGEST);
  const size = Math.ceil(count / pieces);
  const starts = [0];
  for (let at = round ? Math.ceil(size / 2) : size; at < count; at += size) starts.push(at);
  return starts;
};

/** One round of questions over the whole file. */
async function askRound(round, units, { show, characters, ask, onAnswer = () => {} }) {
  const answers = new Array(units.length).fill(null);
  const starts = startsOf(units.length, round);
  const texts = units.map((unit) => unit.text);
  let failed = 0;
  let lastError = null;

  await Promise.all(
    starts.map((start, n) =>
      runLimited(async () => {
        const end = starts[n + 1] ?? units.length;
        const batch = units.slice(start, end);
        const ids = unitIds(batch.length);
        const request = buildSpeakerRequest({
          show,
          characters,
          units: batch,
          ids,
          before: texts.slice(Math.max(0, start - BEFORE), start),
          after: texts.slice(end, end + AFTER),
        });
        let items;
        try {
          items = await ask(request, SPEAKER_SCHEMA);
          onAnswer();
        } catch (error) {
          failed++;
          lastError = error;
          return;
        }
        const lineOf = new Map(ids.map((id, line) => [id, line]));
        for (const item of items) {
          const line = lineOf.get(Number(item?.id));
          if (line === undefined) continue;
          const n = Number(item.who);
          const known = item.sure === 'yes' && Number.isInteger(n) && n >= 1 && n <= characters.length;
          answers[start + line] = { same: item.same === 'yes', who: known ? n - 1 : -1 };
        }
      }),
    ),
  );
  return { answers, failed, batches: starts.length, lastError };
}

/**
 * Asked twice, because one answer is far too sure of itself: a model that is
 * guessing seldom guesses the same twice. agreeOnSpeakers decides what is kept.
 * @param {object} context
 * @param {Function} context.ask (request, schema) => Promise<Array>
 * @param {(batches:number) => void} [context.onStart] how many requests it will take
 * @param {() => void} [context.onAnswer] one of them was answered
 * @returns {Promise<{who:number[], failed:number, batches:number}>}
 *   who[i] = position in `characters`, or -1 when nobody is named
 */
export async function findSpeakers(units, context) {
  context.onStart?.(startsOf(units.length, 0).length + startsOf(units.length, 1).length);
  const rounds = await Promise.all([askRound(0, units, context), askRound(1, units, context)]);
  const failed = rounds.reduce((sum, round) => sum + round.failed, 0);
  const batches = rounds.reduce((sum, round) => sum + round.batches, 0);
  if (batches && failed === batches) throw rounds[0].lastError;
  return { who: agreeOnSpeakers(units, rounds.map((round) => round.answers)), failed, batches };
}

/** The name to show for each character. English needs no translating, so nobody is asked. */
export async function displayNames(characters, texts, { show, target, ask }) {
  const mentions = countMentions(characters, texts);
  const english = shortNames(characters, mentions);
  if (!target) return english;

  const items = await ask(buildNamesRequest({ show, characters, mentions, target }), NAMES_SCHEMA);
  const byNumber = new Map(items.map((item) => [Number(item?.n), String(item?.short ?? '').replace(/[:\n]/g, ' ').trim()]));
  const names = characters.map((_, i) => byNumber.get(i + 1) || '');
  if (!names.some(Boolean)) throw new Error('no names came back');
  return distinct(names, characters.map((character, i) => ({ name: names[i] ? `${names[i]} (${english[i]})` : '' })));
}
