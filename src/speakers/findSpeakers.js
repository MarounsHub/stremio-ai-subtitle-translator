// Who says each unit: the file is cut into batches, and each batch is asked
// about with some of the lines around it.

import { createSemaphore } from '../util/semaphore.js';
import { NAMES_SCHEMA, SPEAKER_SCHEMA, buildNamesRequest, buildSpeakerRequest } from './speakerPrompt.js';
import { countMentions, distinct, shortNames } from './names.js';

// Larger than a translation batch: the answers are short, a longer stretch of
// story tells more, and fewer requests keep clear of the free tier's limit.
const BATCH = 240;
const BEFORE = 25;
const AFTER = 6;

// As in translate/lineIds.js: ids that do not follow each other can only be copied.
const unitIds = (count) => Array.from({ length: count }, (_, i) => 100 + ((i * 37 + 11) % 1009));

const runLimited = createSemaphore(2);

/**
 * @param {Function} ask (request, schema) => Promise<Array>
 * @returns {Promise<{who:number[], failed:number, batches:number}>}
 *   who[i] = position in `characters`, or -1 when nobody is named
 */
export async function findSpeakers(units, { show, characters, ask }) {
  const who = new Array(units.length).fill(-1);
  const starts = Array.from({ length: Math.ceil(units.length / BATCH) }, (_, i) => i * BATCH);
  const texts = units.map((unit) => unit.text);
  let failed = 0;
  let lastError = null;

  await Promise.all(
    starts.map((start) =>
      runLimited(async () => {
        const batch = units.slice(start, start + BATCH);
        const ids = unitIds(batch.length);
        const request = buildSpeakerRequest({
          show,
          characters,
          units: batch,
          ids,
          before: texts.slice(Math.max(0, start - BEFORE), start),
          after: texts.slice(start + BATCH, start + BATCH + AFTER),
        });
        let items;
        try {
          items = await ask(request, SPEAKER_SCHEMA);
        } catch (error) {
          failed++;
          lastError = error;
          return;
        }
        const lineOf = new Map(ids.map((id, line) => [id, line]));
        for (const item of items) {
          const line = lineOf.get(Number(item?.id));
          const n = Number(item?.who);
          if (line === undefined || item.sure !== 'yes' || !Number.isInteger(n) || n < 1 || n > characters.length) continue;
          if (batch[line].speech) who[start + line] = n - 1;
        }
      }),
    ),
  );
  if (starts.length && failed === starts.length) throw lastError;
  return { who, failed, batches: starts.length };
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
