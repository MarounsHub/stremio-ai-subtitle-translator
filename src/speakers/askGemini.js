// Sends a names question to Gemini and reads the JSON answer. Separate from
// the translation's own client code, so nothing here can switch one of the
// translation's request features off or pause it.

import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { finishReasonOf, geminiGenerate, replyText, thinkingConfigFor } from '../translate/geminiClient.js';
import { parseJsonArray } from '../translate/mapResults.js';
import { sleep } from '../util/fetchWithTimeout.js';
import { logEvent } from '../util/log.js';

const TIMEOUT_MS = 120_000;
// The free tier counts requests per minute: waiting is what helps.
const RETRY_DELAYS_MS = [6_000, 20_000];

const features = { thinking: true, schema: true };

function generationConfig(schema) {
  return {
    responseMimeType: 'application/json',
    maxOutputTokens: 16_384,
    ...(features.schema ? { responseSchema: schema } : {}),
    // Who speaks is worked out from the whole scene, so a little reasoning is worth its time here.
    ...(features.thinking ? { thinkingConfig: thinkingConfigFor(config.namesModel, 'low') } : {}),
  };
}

/** Drops an option the model does not accept, one at a time. */
function dropOneFeature() {
  const name = features.thinking ? 'thinking' : features.schema ? 'schema' : null;
  if (name) features[name] = false;
  return name !== null;
}

async function ask({ system, user }, schema) {
  for (let attempt = 0; ; ) {
    try {
      const data = await geminiGenerate({ system, user, generationConfig: generationConfig(schema), model: config.namesModel, timeoutMs: TIMEOUT_MS });
      const items = parseJsonArray(replyText(data));
      if (!items) throw Object.assign(new Error(`names reply was not a JSON array (${finishReasonOf(data)})`), { retryable: true });
      return items;
    } catch (error) {
      if (error.status === 400 && !/api key/i.test(error.message) && dropOneFeature()) continue;
      if (!error.retryable || attempt >= RETRY_DELAYS_MS.length) throw error;
      await sleep(RETRY_DELAYS_MS[attempt++]);
    }
  }
}

// Answers already had. A film is some twenty requests; when one of them fails,
// the next try only has to ask for that one again.
const MAX_REMEMBERED = 300;
const remembered = new Map();

/** @returns {Promise<Array<object>>} */
export async function askGemini(request, schema) {
  const key = createHash('sha1').update(`${config.namesModel}|${request.system}|${request.user}`).digest('hex');
  const known = remembered.get(key);
  if (known) return known;
  try {
    const items = await ask(request, schema);
    if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value);
    remembered.set(key, items);
    return items;
  } catch (error) {
    logEvent('names-request-failed', { model: config.namesModel, status: error.status || 0, message: String(error.message).slice(0, 200) });
    throw error;
  }
}
