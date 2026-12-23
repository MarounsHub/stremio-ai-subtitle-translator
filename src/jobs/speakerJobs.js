// Makes the "with names" version of a subtitle: the finished translation (or
// the English original) plus who is speaking. Only made when a viewer picks it.
//
// It runs after the translation, never next to it: both use the same Gemini
// limit, and running into that would make the translation itself worse.

import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { cacheGet, cacheSet } from '../cache/diskCache.js';
import { fetchCharacters } from '../context/anilist.js';
import { fetchTitle } from '../context/cinemeta.js';
import { target } from '../language/target.js';
import { downloadSource } from '../sources/downloadSource.js';
import { keyScope } from '../sources/sourceRef.js';
import { addNames, namesToShow } from '../speakers/addNames.js';
import { askGemini, namesLimitedUntil } from '../speakers/askGemini.js';
import { displayNames, findSpeakers } from '../speakers/findSpeakers.js';
import { fetchCharacterList } from '../speakers/tmdb.js';
import { toUnits } from '../speakers/units.js';
import { buildSrt } from '../srt/build.js';
import { parseSubtitles } from '../srt/parse.js';
import { logEvent } from '../util/log.js';
import { ensureTranslation } from './translationJobs.js';
import { needsUpgrade } from './upgradePolicy.js';

// Part of the stored file's name: raise it when the method changes, and files are made again.
const METHOD = 'names4';
const MAX_CUES = 6_000;

const inFlight = new Map(); // key -> Promise

// Every line is asked about twice, so a few requests that failed leave few
// gaps. A file with more than this share missing is shown but not stored.
const MAX_FAILED_SHARE = 0.2;

const progress = new Map(); // key -> { videoId, version, done, of }

/** What is being worked on, for /status. */
export const namesInProgress = () => [...progress.values()];

/** @param {'translated'|'original'} version */
export const namedKey = (source, version) =>
  createHash('sha1')
    .update(`${METHOD}|${config.namesModel}|${config.namesThinking}|${version === 'original' ? 'original' : keyScope(target.code)}|${source.url}`)
    .digest('hex')
    .slice(0, 24);

async function titleOf({ type, videoId }) {
  const [imdbId, season, episode] = videoId.split(':');
  return fetchTitle({ type, imdbId, season: season ? Number(season) : null, episode: episode ? Number(episode) : null }).catch(() => null);
}

async function charactersOf(video, title) {
  const listed = await fetchCharacterList(video).catch((error) => {
    logEvent('names-cast-failed', { videoId: video.videoId, error: error.message });
    return [];
  });
  if (listed.length) return listed;
  const animation = title?.genres?.some((genre) => /animation|anime/i.test(genre));
  return animation ? fetchCharacters(title.title).catch(() => []) : [];
}

const EMBEDDING = /[\u202A-\u202E]/g;

/** The translated texts, lined up with the source's subtitles. */
function translatedTexts(srt, cues) {
  const lines = parseSubtitles(srt).map((cue) => ({ start: cue.start, text: cue.text.replace(EMBEDDING, '') }));
  if (lines.length === cues.length) return lines.map((line) => line.text);
  const byStart = new Map(lines.map((line) => [line.start, line.text]));
  return cues.map((cue) => byStart.get(cue.start) ?? '');
}

/** The same subtitle without names, for when those cannot be had. */
async function plainVersion(source, version, video) {
  if (version === 'translated') return (await ensureTranslation(source, { priority: 'interactive', video })).srt;
  return buildSrt(parseSubtitles(await downloadSource(source.url)));
}

async function produce(key, source, version, video) {
  const startedAt = Date.now();
  const translation = version === 'translated' ? await ensureTranslation(source, { priority: 'interactive', video }) : null;
  const cues = parseSubtitles(await downloadSource(source.url));
  if (!cues.length || cues.length > MAX_CUES) throw new Error(`cannot name ${cues.length} lines`);

  const title = await titleOf(video);
  const characters = await charactersOf(video, title);
  if (!characters.length) throw new Error('no character list for this title');
  const { genres, ...show } = title ?? {};

  const units = toUnits(cues);
  const originals = cues.map((cue) => cue.text);
  const names = await displayNames(characters, originals, { show, target: version === 'translated' ? target : null, ask: askGemini });
  const state = { videoId: video.videoId, version, done: 0, of: 0 };
  progress.set(key, state);
  const { who, failed, batches } = await findSpeakers(units, {
    show,
    characters,
    ask: askGemini,
    onStart: (count) => {
      state.of = count;
    },
    onAnswer: () => state.done++,
  });

  const texts = translation ? translatedTexts(translation.srt, cues) : originals;
  const shown = namesToShow(units, who, names);
  const srt = buildSrt(
    addNames(texts, originals, units, shown).map((text, i) => ({ ...cues[i], text })).filter((cue) => cue.text),
    { rtl: version === 'translated' && target.rtl },
  );
  const spoken = units.filter((unit) => unit.speech).length;
  const meta = {
    version,
    model: config.namesModel,
    videoId: video.videoId,
    characters: characters.length,
    spoken,
    known: who.filter((n) => n >= 0).length,
    shown: shown.filter(Boolean).length,
    failedBatches: failed,
    batches,
    createdAt: new Date().toISOString(),
  };
  logEvent('named', { ...meta, ms: Date.now() - startedAt });
  // A file with many holes in it, or on top of a translation that will be redone, is used now but not kept.
  const keep = failed <= batches * MAX_FAILED_SHARE && !(translation && needsUpgrade(translation.meta));
  return { srt, meta, keep };
}

/**
 * How it is going with one file, for an app that shows it.
 * @returns {Promise<{state:'ready'|'working'|'limit'|'none', done?:number, of?:number, until?:string}>}
 */
export async function namesState(source, version) {
  const key = namedKey(source, version);
  if (await cacheGet(key)) return { state: 'ready' };
  const until = namesLimitedUntil();
  if (until) return { state: 'limit', until };
  if (!inFlight.has(key)) return { state: 'none' };
  const { done = 0, of = 0 } = progress.get(key) ?? {};
  return { state: 'working', done, of };
}

function ensureNamed(source, version, video) {
  const key = namedKey(source, version);
  const running = inFlight.get(key);
  if (running) return running;

  const job = produce(key, source, version, video)
    .then(async (made) => {
      if (made.keep) await cacheSet(key, made.srt, made.meta);
      return made;
    })
    .finally(() => {
      inFlight.delete(key);
      progress.delete(key);
    });
  job.catch((error) => logEvent('names-failed', { videoId: video.videoId, version, error: error.message }));
  inFlight.set(key, job);
  return job;
}

export const getCachedNamed = (source, version) => cacheGet(namedKey(source, version));

/**
 * The version with names. When that fails, or is not ready in time, the same
 * subtitle without names: a viewer who asked for names still gets subtitles.
 * The work goes on, so picking it again later finds it finished.
 */
export async function namedOrPlain(source, version, video, budgetMs) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('names took too long')), budgetMs);
  });
  try {
    return (await Promise.race([ensureNamed(source, version, video), late])).srt;
  } catch (error) {
    logEvent('names-left-out', { videoId: video.videoId, version, error: error.message });
    return plainVersion(source, version, video);
  } finally {
    clearTimeout(timer);
  }
}
