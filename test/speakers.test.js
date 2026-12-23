import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';

process.env.ADDON_SECRET = 'a-secret-for-the-tests';
process.env.TARGET_LANG = 'ara';
process.env.GEMINI_API_KEY = 'gemini-key';
process.env.TMDB_API_KEY = 'tmdb-key';
process.env.SPEAKER_NAMES = 'on';
process.env.SPEAKER_NAMES_ENGLISH = 'on';
process.env.NAMES_MODEL = 'gemini-4-names';
process.env.NAMES_PER_MINUTE = '60000';
process.env.HINT_FILES = '0';
process.env.CACHE_DIR = mkdtempSync(path.join(tmpdir(), 'names-'));

const { splitDialogue, toUnits, withName } = await import('../src/speakers/units.js');
const { countMentions, shortNames } = await import('../src/speakers/names.js');
const { addNames, namesToShow } = await import('../src/speakers/addNames.js');
const { displayNames, findSpeakers } = await import('../src/speakers/findSpeakers.js');
const { agreeOnSpeakers, toTurns } = await import('../src/speakers/agree.js');
const { nextReset } = await import('../src/speakers/askGemini.js');
const { toCharacters } = await import('../src/speakers/tmdb.js');
const { handleRequest } = await import('../src/http/router.js');

const cue = (at, text) => ({ start: `00:00:${String(at).padStart(2, '0')},000`, end: `00:00:${String(at + 1).padStart(2, '0')},000`, text });

test('a dialogue is two units, a sentence over two rows is one', () => {
  assert.deepEqual(splitDialogue('- Hi.\n- Hello.'), ['- Hi.', '- Hello.']);
  assert.deepEqual(splitDialogue('Hi.\n- Hello.'), ['Hi.', '- Hello.']);
  assert.deepEqual(splitDialogue('I never\nsaid that.'), ['I never\nsaid that.']);
  assert.deepEqual(splitDialogue('- I never\nsaid that.'), ['- I never\nsaid that.']);
  assert.equal(withName('- مرحبا', 'سامي'), '- \u2063سامي:\u2063 مرحبا');
});

test('sounds, music and signs have no speaker; labels are noticed', () => {
  const units = toUnits([cue(1, '[door slams]'), cue(2, '♪ La la ♪'), cue(3, 'JOHN: Wait!'), cue(4, 'Note: be careful'), cue(20, '(sighs) No.')]);
  assert.deepEqual(units.map((u) => u.speech), [false, false, true, true, true]);
  assert.deepEqual(units.map((u) => u.labelled), [false, false, true, false, false]);
  assert.equal(units[4].gap, 15);
});

test('characters are cleaned, once each', () => {
  const cast = [{ character: 'Tony Stark / Iron Man (voice)', gender: 2 }, { character: 'Tony Stark', gender: 2 }, { character: 'Self' }, { character: '' }, { character: 'Pepper Potts (uncredited)', gender: 1 }];
  assert.deepEqual(toCharacters(cast), [{ name: 'Tony Stark', gender: 'm' }, { name: 'Pepper Potts', gender: 'f' }]);
});

test('short names are what people say, and never the same for two people', () => {
  const people = [{ name: 'Dr. John Watson' }, { name: 'Mary Watson' }, { name: 'The Waiter' }, { name: 'Greg Lestrade' }];
  const said = countMentions(people, ['Watson! Where is Watson?', "It is Watson's hat, Mary.", 'Mary? Mary!']);
  assert.deepEqual(shortNames(people, said), ['Watson', 'Mary', 'The Waiter', 'Greg']);
  assert.deepEqual(shortNames([{ name: 'John A' }, { name: 'John B' }], [{}, {}]), ['John A', 'John B']);
});

test('a name is shown when the speaker changes, after an unknown one and in a new scene', () => {
  const units = toUnits([cue(1, 'a'), cue(2, 'b'), cue(3, '[noise]'), cue(4, 'c'), cue(5, 'd'), cue(6, 'e'), cue(30, 'f'), cue(31, 'MAX: g')]);
  assert.deepEqual(namesToShow(units, [0, 0, -1, 0, -1, 0, 0, 1], ['Sam', 'Max']), ['Sam', null, null, null, null, 'Sam', 'Sam', null]);
});

test('names go to the right half, or nowhere when the halves are gone', () => {
  const originals = ['- Hi.\n- Hello.', '- Yes.\n- No.', 'Fine.'];
  const units = toUnits(originals.map((text, i) => cue(i + 1, text)));
  const shown = ['Sam', 'Max', 'Sam', 'Max', 'Sam'];
  assert.deepEqual(addNames(['- A\n- B', 'A B', 'C'], originals, units, shown), ['- \u2063Sam:\u2063 A\n- \u2063Max:\u2063 B', 'A B', '\u2063Sam:\u2063 C']);
  const own = ['JOHN: Wait!', 'Note: hot'];
  assert.deepEqual(addNames(own, own, toUnits(own.map((text, i) => cue(i + 1, text))), [null, null]), ['\u2063JOHN:\u2063 Wait!', 'Note: hot']);
});

const says = (who, same = false) => ({ who, same });

test('a name cannot change in the middle of a sentence or a speech', () => {
  const units = toUnits([cue(1, 'When you are out there,'), cue(2, 'you listen to me.'), cue(3, 'Dreams make good stories.'), cue(4, 'But this is real.'), cue(5, 'I know.')]);
  const first = [says(0), says(1), says(0, true), says(0, true), says(1)];
  const second = [says(0), says(0, true), says(0, true), says(0, true), says(1)];
  assert.deepEqual(toTurns(units, [first, second]), [[0, 1, 2, 3], [4]]);
  assert.deepEqual(agreeOnSpeakers(units, [first, second]), [0, 0, 0, 0, 1]);
});

test('two rounds that disagree name nobody; one lost round leaves the other', () => {
  const units = toUnits([cue(1, 'Yes.'), cue(2, 'No.'), cue(20, 'Go.')]);
  assert.deepEqual(agreeOnSpeakers(units, [[says(0), says(1), says(2)], [says(1), says(1), says(-1)]]), [-1, 1, -1]);
  assert.deepEqual(agreeOnSpeakers(units, [[says(0), says(1), says(2)], [null, null, null]]), [0, 1, 2]);
});

test('files without punctuation or capitals are not taken for one long sentence', () => {
  const plain = toUnits(['where are you', 'over here', 'come out', 'make me'].map((text, i) => cue(i + 1, text)));
  assert.equal(toTurns(plain, []).length, 4);
  const dialogue = toUnits([cue(1, 'Wait,'), cue(2, '- what?\n- nothing.'), cue(3, 'Fine.'), cue(4, 'Go.'), cue(5, 'Now.')]);
  assert.equal(toTurns(dialogue, []).length, 6);
});

test('only sure answers count, and one lost batch does not lose the rest', async () => {
  const units = toUnits(Array.from({ length: 1700 }, (_, i) => cue(1, `Line ${i}.`)));
  let calls = 0;
  const ask = async ({ user }) => {
    const { lines } = JSON.parse(user);
    if (++calls === 2) throw new Error('limit');
    return lines.map((line) => ({ id: line.id, same: 'no', who: line.text === 'Line 1.' ? 9 : 1, sure: line.text === 'Line 0.' ? 'no' : 'yes' }));
  };
  const { who, failed, batches } = await findSpeakers(units, { characters: [{ name: 'Sam', gender: 'm' }], ask });
  assert.deepEqual([failed, batches], [1, 7]);
  assert.deepEqual(who.slice(0, 4), [-1, -1, 0, 0]);
  assert.equal(who[1699], 0);
  await assert.rejects(findSpeakers(units, { characters: [], ask: async () => { throw new Error('down'); } }), /down/);
  const names = await displayNames([{ name: 'Sam' }, { name: 'Max' }], [], { target: { name: 'Arabic' }, ask: async () => [{ n: 1, short: 'سام:' }] });
  assert.deepEqual(names, ['سام', '']);
});

test('Gemini 4 is asked with a level, and an option it refuses is dropped once', async () => {
  const { askGemini } = await import('../src/speakers/askGemini.js');
  const before = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const { generationConfig: g } = JSON.parse(init.body);
    sent.push([g.thinkingConfig?.thinkingLevel, Boolean(g.responseSchema)]);
    if (g.thinkingConfig) return new Response('unsupported', { status: 400 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '[]' }] } }] });
  };
  try {
    await Promise.all(['x', 'y'].map((user) => askGemini({ system: 'opt', user }, { type: 'ARRAY' })));
    assert.deepEqual(sent[0], ['medium', true]);
    assert.deepEqual(sent.at(-1), [undefined, true], 'the schema is not dropped along with it');
    assert.equal(sent.filter(([level]) => !level).length, 2);
  } finally {
    globalThis.fetch = before;
  }
});

test("Google's day ends at midnight in California", () => {
  assert.equal(new Date(nextReset(new Date('2026-12-23T20:12:00Z'))).toISOString(), '2026-12-24T08:00:00.000Z');
  assert.equal(new Date(nextReset(new Date('2026-07-01T07:00:00Z'))).toISOString(), '2026-07-02T07:00:00.000Z');
});

test('a request that failed is the only one asked again', async () => {
  const { askGemini } = await import('../src/speakers/askGemini.js');
  const before = globalThis.fetch;
  let calls = 0;
  let down = true;
  globalThis.fetch = async (url, init) => {
    calls++;
    const text = JSON.parse(init.body).contents[0].parts[0].text;
    if (down && text === 'b') return new Response('no', { status: 403 });
    return Response.json({ candidates: [{ content: { parts: [{ text: '[{"id":1}]' }] } }] });
  };
  try {
    const all = () => Promise.allSettled(['a', 'b', 'c'].map((user) => askGemini({ system: 's', user }, {})));
    assert.deepEqual((await all()).map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
    down = false;
    assert.deepEqual((await all()).map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled']);
    assert.equal(calls, 4);
  } finally {
    globalThis.fetch = before;
  }
});

// --- the whole way, with the outside world faked ------------------------

const SOURCE = 'https://subs5.strem.io/en/download/1';
const SRT = `1\n00:00:01,000 --> 00:00:02,000\nWhere were you, Max?\n\n2\n00:00:02,000 --> 00:00:03,000\n- At home.\n- Liar!\n\n3\n00:00:03,000 --> 00:00:04,000\n[door slams]\n`;
let namesWork = true;
let limit = false;
let asked = [];
let models = new Set();
const realFetch = globalThis.fetch;

function fakeGemini(body) {
  const request = JSON.parse(body.contents[0].parts[0].text);
  const system = body.systemInstruction.parts[0].text;
  let answer;
  if (limit && !system.startsWith('You are')) {
    asked.push('refused');
    return new Response(`{"error":"${'x'.repeat(400)} GenerateRequestsPerDayPerProjectPerModel"}`, { status: 429 });
  }
  if (system.startsWith('You work out who')) {
    asked.push('speakers');
    if (!namesWork) return new Response('no', { status: 403 });
    answer = request.lines.map((line, i) => ({ id: line.id, same: 'no', who: [1, 2, 1, 1][i], sure: 'yes' }));
  } else if (system.startsWith('These are the characters')) {
    asked.push('names');
    answer = [{ n: 1, short: 'سام' }, { n: 2, short: 'ماكس' }];
  } else {
    asked.push('translate');
    answer = request.lines.map((line) => ({ id: line.id, from: '?', to: '?', ar: line.text.split('\n').map((row) => (row.startsWith('-') ? '- كلام' : 'كلام')).join('\n') }));
  }
  return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(answer) }] } }] });
}

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
  if (url.startsWith('https://opensubtitles-v3')) return Response.json({ subtitles: [{ id: '1', url: SOURCE, lang: 'eng' }] });
  if (url === SOURCE) return new Response(SRT);
  if (url === SOURCE + '2') return new Response(SRT.replace('Max', 'Maxim'));
  if (url.includes('cinemeta')) return Response.json({ meta: { name: 'Film', year: '2020', genres: ['Drama'] } });
  if (url.includes('/3/find/tt0000001')) return Response.json({ movie_results: [{ id: 7 }] });
  if (url.includes('/3/movie/7/credits')) return Response.json({ cast: [{ character: 'Sam Doe', gender: 2 }, { character: 'Max Roe', gender: 2 }] });
  if (url.includes('generativelanguage')) {
    const kind = asked.length;
    const answer = fakeGemini(JSON.parse(init.body));
    models.add(`${asked[kind]} ${/models\/([^:]+)/.exec(url)[1]}`);
    return answer;
  }
  return new Response('', { status: 404 });
};

test('the menu offers names, and picking them gives them', async (t) => {
  const server = http.createServer(handleRequest).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/${process.env.ADDON_SECRET}`;

  const { subtitles } = await (await fetch(`${base}/subtitles/movie/tt0000001.json`)).json();
  assert.deepEqual(subtitles.map((s) => s.lang), ['ara', 'Arabic - AI translation with names', 'English - AI speaker names']);
  assert.equal(subtitles[1].id.replace('names-', 'ai-'), subtitles[0].id);
  const file = async (i) => (await (await fetch(subtitles[i].url)).text()).trim().replace(/[\u202A-\u202E\u2063]/g, '');

  // Names cannot be had: the subtitle comes without them, and is not kept like that.
  namesWork = false;
  assert.doesNotMatch(await file(1), /سام/);
  assert.match(await file(1), /كلام/);
  assert.match(await file(2), /Where were you, Max\?/);

  namesWork = true;
  asked = [];
  const arabic = await file(1);
  assert.match(arabic, /سام: كلام/);
  assert.match(arabic, /- ماكس: كلام\n- سام: كلام/);
  assert.doesNotMatch(await file(0), /سام/, 'the normal translation stays as it is');
  const english = await file(2);
  assert.match(english, /Sam: Where were you, Max\?/);
  assert.match(english, /- Max: At home\.\n- Sam: Liar!/);
  assert.match(english, /\n\[door slams\]/);
  assert.deepEqual(asked, ['speakers', 'speakers', 'speakers'], 'no second translation, and one search for both versions');

  assert.deepEqual([...models].sort(), ['names gemini-4-names', 'speakers gemini-4-names', 'translate gemini-3.1-flash-lite']);
  const status = await (await fetch(`${base}/status`)).json();
  assert.deepEqual(status.speakerNames.working, []);
  assert.equal(status.speakerNames.model, 'gemini-4-names');

  asked = [];
  assert.equal(await file(1), arabic);
  assert.deepEqual(asked, [], 'kept');
  const state = async (i) => (await fetch(subtitles[i].url.replace('named.srt', 'state.json'))).json();
  assert.deepEqual(await state(1), { state: 'ready' });

  // Another film, and the day's limit is reached: asked once, and then left alone.
  limit = true;
  asked = [];
  const other = subtitles[1].url.replace(Buffer.from(SOURCE).toString('base64url'), Buffer.from(SOURCE + '2').toString('base64url'));
  assert.doesNotMatch(await (await fetch(other)).text(), /سام/);
  const until = await (await fetch(other.replace('named.srt', 'state.json'))).json();
  assert.equal(until.state, 'limit');
  assert.ok(Date.parse(until.until) > Date.now());
  const before = asked.filter((kind) => kind !== 'translate').length;
  await (await fetch(other)).text();
  assert.equal(asked.filter((kind) => kind !== 'translate').length, before);
  assert.equal(before, 1);
});
