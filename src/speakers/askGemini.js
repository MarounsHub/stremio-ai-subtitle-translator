// Sends a names question to Gemini and reads the JSON answer. Separate from
// the translation's own client code, so nothing here can switch one of the
// translation's request features off or pause it.

import { createHash } from 'node:crypto';
import { cacheGet, cacheSet } from '../cache/diskCache.js';
import { config } from '../config.js';
import { GeminiError, finishReasonOf, geminiGenerate, replyText } from '../translate/geminiClient.js';
import { parseJsonArray } from '../translate/mapResults.js';
import { sleep } from '../util/fetchWithTimeout.js';
import { logEvent } from '../util/log.js';

// A long stretch of film with some thinking. Node itself gives up at five minutes.
const TIMEOUT_MS = 280_000;
const RETRY_DELAYS_MS = [15_000, 45_000];
const MAX_OUTPUT = 65_536;

const features = { thinking: true, schema: true };

/** Gemini 3 and later take a level, older models a budget; -1 leaves it to them. */
const thinking = (model) => (/gemini-([3-9]|\d\d)/.test(model) ? { thinkingLevel: config.namesThinking } : { thinkingBudget: -1 });

const generationConfig = (schema, used) => ({
  responseMimeType: 'application/json',
  maxOutputTokens: MAX_OUTPUT,
  ...(used.schema ? { responseSchema: schema } : {}),
  ...(used.thinking ? { thinkingConfig: thinking(config.namesModel) } : {}),
});

/**
 * Drops an option the model does not accept, one at a time. Requests run next
 * to each other, so it goes by what the refused one was sent with.
 */
function dropOneFeature(used) {
  const name = used.thinking ? 'thinking' : used.schema ? 'schema' : null;
  if (!name) return false;
  if (features[name]) logEvent('names-option-dropped', { option: name, model: config.namesModel });
  features[name] = false;
  return true;
}

// --- the limits of the plan ------------------------------------------------

let nextSlot = 0;

/** Spreads requests out, so the limit per minute is never run into. */
async function waitForTurn() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + 60_000 / config.namesPerMinute;
  if (at > now) await sleep(at - now);
}

/** Google's day begins at midnight in California. */
export function nextReset(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(now);
  const of = (type) => Number(parts.find((part) => part.type === type).value);
  return now.getTime() + (86_400 - (of('hour') * 3600 + of('minute') * 60 + of('second'))) * 1000;
}

let closedUntil = 0;

/** When the names model can be asked again, or null when it can be now. */
export const namesLimitedUntil = () => (Date.now() < closedUntil ? new Date(closedUntil).toISOString() : null);

const limitError = () => new GeminiError('daily limit reached for the names model', { status: 429, dailyLimit: true });

// --- asking ----------------------------------------------------------------

async function ask({ system, user }, schema) {
  for (let attempt = 0; ; ) {
    if (namesLimitedUntil()) throw limitError();
    await waitForTurn();
    // Another request may have run into the limit while this one was waiting.
    if (namesLimitedUntil()) throw limitError();
    const used = { ...features };
    try {
      const data = await geminiGenerate({ system, user, generationConfig: generationConfig(schema, used), model: config.namesModel, timeoutMs: TIMEOUT_MS });
      const items = parseJsonArray(replyText(data));
      if (!items) throw new GeminiError(`names reply was not a JSON array (${finishReasonOf(data)})`, { retryable: true });
      return items;
    } catch (error) {
      if (error.dailyLimit) {
        closedUntil = nextReset();
        throw error;
      }
      if (error.status === 400 && !/api key/i.test(error.message) && dropOneFeature(used)) continue;
      if (!error.retryable || attempt >= RETRY_DELAYS_MS.length) throw error;
      await sleep(RETRY_DELAYS_MS[attempt++]);
    }
  }
}

/**
 * Answers are kept on disk. A film is several requests; when some of them
 * fail, or the day's limit is reached, the next try only asks for those.
 * @returns {Promise<Array<object>>}
 */
export async function askGemini(request, schema) {
  const key = createHash('sha1').update(`${config.namesModel}|${config.namesThinking}|${request.system}|${request.user}`).digest('hex').slice(0, 24);
  const known = await cacheGet(key);
  if (known) return known.meta.items;
  try {
    const items = await ask(request, schema);
    await cacheSet(key, '', { kind: 'names-answer', items });
    return items;
  } catch (error) {
    logEvent('names-request-failed', { model: config.namesModel, status: error.status || 0, message: error.dailyLimit ? 'daily limit reached' : String(error.message).slice(0, 200) });
    throw error;
  }
}
