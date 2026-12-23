// Who is in a film or an episode, by character name, from TMDB. Needs a free
// key (TMDB_API_KEY). The key is never logged: TMDB takes it in the URL, so
// errors here carry a status only, never the address.
//
// This product uses the TMDB API but is not endorsed or certified by TMDB.

import { config } from '../config.js';
import { fetchWithTimeout } from '../util/fetchWithTimeout.js';

const BASE = 'https://api.themoviedb.org/3';
const MAX_CHARACTERS = 40;
const GENDER = { 1: 'f', 2: 'm' };

/** TMDB hands out two kinds of key: a short one for the URL and a long token for a header. */
async function get(path, params = {}) {
  const key = config.tmdbApiKey;
  const isToken = key.length > 40;
  const query = new URLSearchParams(isToken ? params : { ...params, api_key: key });
  const res = await fetchWithTimeout(`${BASE}${path}?${query}`, {
    timeoutMs: 8_000,
    headers: { Accept: 'application/json', ...(isToken ? { Authorization: `Bearer ${key}` } : {}) },
  });
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status}`);
  return res.json();
}

// "Tony Stark / Iron Man (voice)" is one person: the first name is the one people call them by.
const cleanName = (character) =>
  String(character || '')
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+\/\s+/)[0]
    .replace(/\s+/g, ' ')
    .trim();

/** @returns {Array<{name:string, gender:'m'|'f'|'?'}>} most important first */
export function toCharacters(cast) {
  const seen = new Set();
  return cast
    .map((person) => ({ name: cleanName(person.character), gender: GENDER[person.gender] || '?' }))
    .filter(({ name }) => name && !/^(self|himself|herself)$/i.test(name) && !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase()))
    .slice(0, MAX_CHARACTERS);
}

/** @param {{type:'movie'|'series', videoId:string}} video */
export async function fetchCharacterList({ type, videoId }) {
  const [imdbId, season, episode] = videoId.split(':');
  const found = await get(`/find/${imdbId}`, { external_source: 'imdb_id' });

  if (type === 'movie') {
    const id = found.movie_results?.[0]?.id;
    return id ? toCharacters((await get(`/movie/${id}/credits`)).cast || []) : [];
  }
  const id = found.tv_results?.[0]?.id;
  if (!id) return [];
  // The episode's own list has its guests too.
  const credits = await get(`/tv/${id}/season/${Number(season)}/episode/${Number(episode)}/credits`);
  return toCharacters([...(credits.cast || []), ...(credits.guest_stars || [])]);
}
