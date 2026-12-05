import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';

const API_KEY = process.env.OPENROUTER_API_KEY;
const MODEL = 'nvidia/nemotron-3.5-super-vl:free';
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // F1-1
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 3;
const RATE_LIMIT = { windowMs: 60_000, max: 6 };
const RECIPE_RATE_LIMIT = { windowMs: 60_000, max: 4 };

if (!API_KEY) {
  console.error('OPENROUTER_API_KEY가 없습니다. .env를 확인하세요.');
  process.exit(1);
}

const PROMPT = `사진에 보이는 식재료만 나열하세요. 식재료가 아닌 물건(용기, 선반 등)은 제외합니다.
반드시 아래 JSON 형식으로만 답하세요. 설명이나 코드 펜스 없이 JSON만 출력합니다.
{"ingredients":[{"name":"한국어 재료 이름","quantity":"대략적 수량(예: 약 6개)","confidence":"high|medium|low"}]}
식재료가 하나도 보이지 않으면 {"ingredients":[]} 를 출력하세요.`;

let lastManualCheck = 0;
const hits = new Map();
function rateLimited(ip, limit = RATE_LIMIT, key = '') {
  const now = Date.now();
  const k = key + ip;
  const arr = (hits.get(k) || []).filter((t) => now - t < limit.windowMs);
  arr.push(now);
  hits.set(k, arr);
  return arr.length > limit.max;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ===== 상태 점검 · 오류 분류 =====
const kst = (ms) => new Date(Number(ms)).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

// 업스트림 오류를 원인별로 분류해 사용자에게 보여 줄 문장까지 만든다
function classifyUpstream(status, body) {
  const meta = body?.error?.metadata || {};
  const resetAt = Number(meta.headers?.['X-RateLimit-Reset']) || null;
  if (status === 429 && meta.limit_source === 'openrouter_free_tier_daily') {
    return { kind: 'daily_limit', resetAt, message: `무료 모델의 하루 사용 한도(50회)를 모두 썼습니다. ${resetAt ? `한국 시간 ${kst(resetAt)}에 초기화됩니다. ` : ''}기다려도 지금은 해결되지 않으며, 크레딧 10달러를 충전하면 하루 1,000회로 늘어납니다.` };
  }
  if (status === 401 || status === 403) return { kind: 'key_invalid', message: 'API 키가 올바르지 않거나 권한이 없습니다. .env의 OPENROUTER_API_KEY를 확인하세요.' };
  if (status === 402) return { kind: 'no_credit', message: 'OpenRouter 크레딧이 부족합니다. 크레딧을 확인하세요.' };
  if (status === 429) return { kind: 'busy', message: '모델 제공자가 일시적으로 혼잡합니다. 잠시 후 다시 시도해 주세요.' };
  if (status === 504) return { kind: 'timeout', message: '모델 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.' };
  if (status === 502) return { kind: 'network', message: 'OpenRouter에 연결하지 못했습니다. 인터넷 연결을 확인하세요.' };
  return { kind: 'upstream_error', message: `모델 서버 오류(HTTP ${status})가 발생했습니다. 잠시 후 다시 시도해 주세요.` };
}

let health = { state: 'checking', kind: 'checking', message: '시작 점검 중…', checkedAt: null, resetAt: null, model: MODEL };
function setHealth(state, info = {}) {
  health = { state, kind: info.kind || state, message: info.message || 'AI 모델이 정상 동작합니다.', checkedAt: Date.now(), resetAt: info.resetAt || null, model: MODEL };
}

async function callChat(content, maxTokens, extra = {}, retries = MAX_RETRIES) {
  const body = JSON.stringify({
    model: MODEL,
    max_tokens: maxTokens,
    ...extra,
    messages: [{ role: 'user', content }],
  });
  let info = null, status = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        const j = await res.json();
        setHealth('ok');
        return j.choices?.[0]?.message?.content ?? '';
      }
      status = res.status;
      info = classifyUpstream(status, await res.json().catch(() => null));
      if (info.kind === 'daily_limit' || info.kind === 'key_invalid' || info.kind === 'no_credit') break; // 재시도해도 소용없고 한도만 소모
      if (status !== 429 && status < 500) break;
    } catch (e) {
      status = e.name === 'TimeoutError' ? 504 : 502;
      info = classifyUpstream(status);
    }
    if (attempt < retries) await sleep(2000 * 2 ** attempt); // 지수 백오프
  }
  setHealth('problem', info);
  const err = new Error('upstream');
  err.status = status;
  err.info = info;
  throw err;
}

// 서버 시작 시 1회: 키·모델·한도를 실제 호출로 확인하고 결과를 터미널에 보고
async function healthCheck() {
  try {
    await callChat('OK라고만 답하세요.', 5, { reasoning: { enabled: false } }, 0);
    console.log(`✅ AI 모델 점검 통과: ${MODEL}`);
  } catch (e) {
    console.error(`❌ AI 모델 점검 실패 [${e.info?.kind || 'unknown'}]: ${e.info?.message || e.message}`);
  }
  return health;
}

const callModel = (dataUrl) => callChat([
  { type: 'text', text: PROMPT },
  { type: 'image_url', image_url: { url: dataUrl } },
], 2000);

// F1-4: 코드 펜스 제거 후 파싱, 스키마 검증
function parseIngredients(text) {
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s === -1 || e === -1) throw new Error('no json');
  const obj = JSON.parse(t.slice(s, e + 1));
  if (!Array.isArray(obj.ingredients)) throw new Error('bad schema');
  const conf = new Set(['high', 'medium', 'low']);
  return obj.ingredients
    .filter((i) => i && typeof i.name === 'string' && i.name.trim())
    .map((i) => ({
      name: i.name.trim().slice(0, 50),
      quantity: typeof i.quantity === 'string' ? i.quantity.trim().slice(0, 50) : '',
      confidence: conf.has(i.confidence) ? i.confidence : 'medium',
    }));
}

async function recognize(dataUrl) {
  for (let parseTry = 0; parseTry < 2; parseTry++) { // 파싱 실패 시 1회 재요청
    const text = await callModel(dataUrl);
    try { return parseIngredients(text); } catch { /* retry */ }
  }
  const err = new Error('parse');
  err.status = 422;
  throw err;
}

// ===== 2단계: 레시피 생성 =====
const BASIC_SEASONINGS = ['소금', '후추', '설탕', '식용유', '간장', '참기름', '물'];
const CUISINES = { any: '', korean: '한식', western: '양식', chinese: '중식', japanese: '일식' };
const LEVELS = { any: '', easy: '쉬움', medium: '보통', hard: '어려움' };
const DIETS = { none: '', vegetarian: '채식(고기·생선·해산물 제외, 달걀·유제품은 허용)', vegan: '비건(동물성 재료 전부 제외)' };

const clean = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

function normalizeRequest(body) {
  const ings = Array.isArray(body?.ingredients) ? body.ingredients : [];
  const ingredients = ings.map((i) => ({ name: clean(i?.name, 50), quantity: clean(i?.quantity, 50) })).filter((i) => i.name).slice(0, 40);
  if (!ingredients.length) throw Object.assign(new Error('no ingredients'), { status: 400 });
  const o = body?.options || {};
  const exclude = (Array.isArray(o.exclude) ? o.exclude : []).map((x) => clean(x, 30)).filter(Boolean).slice(0, 20);
  const avoid = (Array.isArray(o.avoid) ? o.avoid : []).map((x) => clean(x, 60)).filter(Boolean).slice(0, 30);
  return {
    ingredients,
    servings: Math.min(10, Math.max(1, parseInt(o.servings, 10) || 2)),
    maxMinutes: Math.min(240, Math.max(5, parseInt(o.maxMinutes, 10) || 30)),
    diet: Object.hasOwn(DIETS, o.diet) ? o.diet : 'none',
    cuisine: Object.hasOwn(CUISINES, o.cuisine) ? o.cuisine : 'any',
    level: Object.hasOwn(LEVELS, o.level) ? o.level : 'any',
    note: clean(o.note, 200),
    exclude,
    avoid,
  };
}

function buildRecipePrompt(r) {
  const list = r.ingredients.map((i) => `- ${i.name}${i.quantity ? ` (${i.quantity})` : ''}`).join('\n');
  const rules = [
    `${r.servings}인분 기준, 조리 시간 ${r.maxMinutes}분 이내.`,
    `다음은 기본 조미료이므로 있다고 가정합니다: ${BASIC_SEASONINGS.join(', ')}.`,
    '아래 재료 목록에 없는 주재료를 임의로 쓰지 마세요. 꼭 필요한 추가 재료는 "missing"에만 적습니다.',
    CUISINES[r.cuisine] ? `반드시 ${CUISINES[r.cuisine]} 스타일의 요리로, 서로 다른 레시피 3개를 추천하세요.` : '서로 다른 레시피 3개를 추천하세요.',
  ];
  if (LEVELS[r.level]) rules.push(`난이도는 반드시 "${r.level}"(${LEVELS[r.level]}) 수준의 레시피만 추천하세요. difficulty 값도 "${r.level}"로 적으세요.`);
  if (r.exclude.length) rules.push(`절대 사용하지 말 재료(알레르기·기피): ${r.exclude.join(', ')}.`);
  if (DIETS[r.diet]) rules.push(`식단 제한: ${DIETS[r.diet]}.`);
  if (r.avoid.length) rules.push(`이미 추천한 요리라 제외: ${r.avoid.join(', ')}.`);
  if (r.note) rules.push(`추가 요청: ${r.note}`);
  return `당신은 요리 전문가입니다. 냉장고에 있는 재료로 만들 수 있는 레시피를 추천하세요.

[냉장고 재료]
${list}

[조건]
${rules.map((x) => `- ${x}`).join('\n')}

반드시 아래 JSON 형식으로만 답하세요. 설명이나 코드 펜스 없이 JSON만 출력합니다.
{"recipes":[{"title":"요리 이름","summary":"한 줄 설명","servings":2,"time_minutes":15,"difficulty":"easy|medium|hard","ingredients":[{"name":"재료","amount":"분량","have":true}],"missing":["부족한 재료"],"image_query":"영문 일반 요리명 2~4단어(예: Fried rice, Cabbage salad)","steps":["조리 순서 1","조리 순서 2"]}]}
"have"는 위 냉장고 재료나 기본 조미료에 있으면 true, 아니면 false입니다.`;
}

function parseRecipes(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const s0 = t.indexOf('{'), e0 = t.lastIndexOf('}');
  if (s0 === -1 || e0 === -1) throw new Error('no json');
  const obj = JSON.parse(t.slice(s0, e0 + 1));
  if (!Array.isArray(obj.recipes)) throw new Error('bad schema');
  const diffs = new Set(['easy', 'medium', 'hard']);
  const out = [];
  for (const r of obj.recipes) {
    const title = clean(r?.title, 60);
    const steps = Array.isArray(r?.steps) ? r.steps.map((x) => clean(x, 300)).filter(Boolean) : [];
    const ingredients = Array.isArray(r?.ingredients)
      ? r.ingredients.map((i) => ({ name: clean(i?.name, 50), amount: clean(i?.amount, 50), have: i?.have !== false })).filter((i) => i.name)
      : [];
    const minutes = Number(r?.time_minutes);
    if (!title || !steps.length || !ingredients.length || !Number.isFinite(minutes)) continue; // 필수 필드 검증
    out.push({
      title,
      summary: clean(r?.summary, 150),
      servings: Number(r?.servings) > 0 ? Math.round(Number(r.servings)) : 2,
      time_minutes: Math.round(minutes),
      difficulty: diffs.has(r?.difficulty) ? r.difficulty : 'medium',
      ingredients,
      image_query: clean(r?.image_query, 60),
      missing: Array.isArray(r?.missing) ? r.missing.map((x) => clean(x, 50)).filter(Boolean) : [],
      steps,
    });
  }
  if (!out.length) throw new Error('no valid recipes');
  return out;
}

// F2-4: 제외 재료가 들어간 레시피는 모델 응답과 무관하게 서버가 걸러낸다
function filterRecipes(recipes, exclude, avoid, level = 'any') {
  const bad = exclude.map((x) => x.replace(/\s/g, '').toLowerCase());
  const seen = new Set(avoid.map((x) => x.replace(/\s/g, '')));
  return recipes.filter((r) => {
    const names = [r.title, ...r.ingredients.map((i) => i.name), ...r.missing].map((x) => x.replace(/\s/g, '').toLowerCase());
    if (bad.some((b) => names.some((n) => n.includes(b)))) return false;
    if (level !== 'any' && r.difficulty !== level) return false; // 선택한 난이도만 통과
    return !seen.has(r.title.replace(/\s/g, ''));
  });
}

// ===== 메뉴 사진: 위키백과 대표 이미지 검색 (키 불필요, 결과는 참고용) =====
const photoCache = new Map();
async function wikiThumb(lang, query) {
  const u = new URL(`https://${lang}.wikipedia.org/w/api.php`);
  for (const [k, v] of Object.entries({ action: 'query', generator: 'search', gsrsearch: query, gsrlimit: '3', prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '480', format: 'json' })) u.searchParams.set(k, v);
  const res = await fetch(u, { headers: { 'User-Agent': 'RecipeApp/0.1 (local development)' }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) return null;
  const pages = Object.values((await res.json()).query?.pages || {}).sort((a, b) => a.index - b.index);
  const hit = pages.find((p) => p.thumbnail?.source && !/\.svg/i.test(p.thumbnail.source) && !/^(list of|category|index of)/i.test(p.title)); // 목록·분류 문서 제외
  return hit ? { url: hit.thumbnail.source, title: hit.title, page: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}` } : null;
}
async function findPhoto(recipe) {
  const attempts = [['en', recipe.image_query], ['ko', recipe.title]].filter(([, q]) => q);
  for (const [lang, q] of attempts) {
    const key = `${lang}:${q.toLowerCase()}`;
    if (!photoCache.has(key)) {
      try { photoCache.set(key, await wikiThumb(lang, q)); } catch { return null; } // 실패는 캐시하지 않음
    }
    if (photoCache.get(key)) return photoCache.get(key);
  }
  return null;
}

async function generateRecipes(req) {
  let kept = [];
  const avoid = [...req.avoid];
  for (let attempt = 0; attempt < 2 && kept.length < 3; attempt++) { // 부족하거나 파싱 실패 시 1회 재요청
    let parsed;
    let raw = '';
    try { raw = await callChat(buildRecipePrompt({ ...req, avoid }), 4000, { reasoning: { enabled: false } }) /* 추론 토큰이 한도를 소진해 응답이 비거나 잘리는 문제 방지 */; parsed = parseRecipes(raw); }
    catch (e) { if (e.status) throw e; console.error('recipe parse fail:', e.message, '| len', raw.length, '|', JSON.stringify(raw.slice(0, 160))); continue; }
    const have = new Set(kept.map((r) => r.title));
    for (const r of filterRecipes(parsed, req.exclude, req.avoid, req.level)) if (!have.has(r.title) && kept.length < 3) kept.push(r);
    avoid.push(...parsed.map((r) => r.title));
  }
  if (!kept.length) throw Object.assign(new Error('parse'), { status: 422 });
  await Promise.all(kept.map(async (r) => { r.photo = await findPhoto(r).catch(() => null); })); // 사진 실패해도 레시피는 반환
  return kept;
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      if (size > limit) return; // 한도 초과분은 버리고 413으로 응답
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('bad json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const send = (res, status, obj) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};

const MESSAGES = {
  400: '잘못된 요청입니다.',
  413: '요청 데이터가 너무 큽니다. 더 작게 줄여서 다시 시도해 주세요.',
  415: 'JPG, PNG, WEBP 이미지만 올릴 수 있습니다.',
  422: '모델 응답을 해석하지 못했습니다. 다시 시도해 주세요.',
  429: '요청이 너무 잦습니다. 1분쯤 뒤에 다시 시도해 주세요.',
  504: '응답 시간이 초과되었습니다. 다시 시도해 주세요.',
};

// ===== 3단계: 계정 · 프로필 · 저장 레시피 =====
const AUTH_RATE_LIMIT = { windowMs: 60_000, max: 10 };
const cookieOf = (req, name) => (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1] || '';
const currentUser = (req) => store.userFromToken(cookieOf(req, 'sid'));
const secureCookie = (req) => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https';
const sessionCookie = (req, token, maxAge) => `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secureCookie(req) ? '; Secure' : ''}`;
const sendJson = (res, status, obj, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(obj));
};
function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new store.HttpError(401, '로그인이 필요합니다.');
  return u;
}
// CSRF 방어: 상태를 바꾸는 요청은 JSON만 받고, Origin이 있으면 같은 출처여야 한다 (쿠키는 SameSite=Lax)
function checkCsrf(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
  if (!String(req.headers['content-type'] || '').includes('application/json')) throw new store.HttpError(415, 'JSON 요청만 허용됩니다.');
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) throw new store.HttpError(403, '허용되지 않은 출처의 요청입니다.');
}
// 저장할 레시피는 클라이언트 값을 그대로 믿지 않고 다시 검증한다
function validateSavedRecipe(input) {
  let recipe;
  try { recipe = parseRecipes(JSON.stringify({ recipes: [input] }))[0]; } catch { throw new store.HttpError(400, '저장할 레시피 형식이 올바르지 않습니다.'); }
  const ph = input?.photo;
  if (ph && typeof ph.url === 'string' && /^https:\/\/upload\.wikimedia\.org\//.test(ph.url) && /^https:\/\/[a-z]+\.wikipedia\.org\//.test(String(ph.page))) {
    recipe.photo = { url: ph.url.slice(0, 500), title: clean(ph.title, 100), page: String(ph.page).slice(0, 500) }; // 허용된 출처의 사진만 저장
  } else recipe.photo = null;
  recipe.image_query = clean(input?.image_query, 60);
  return recipe;
}
const savedId = (url) => { const m = /^\/api\/saved\/(\d{1,12})(\/favorite)?$/.exec(url.split('?')[0]); return m ? { id: Number(m[1]), fav: !!m[2] } : null; };

async function handleAccount(req, res) {
  const url = req.url;
  if (!url.startsWith('/api/')) return false;
  const path = url.split('?')[0];
  const isAccountRoute = path === '/api/me' || path.startsWith('/api/auth/') || path === '/api/profile' || path === '/api/account' || path === '/api/saved' || savedId(url);
  if (!isAccountRoute) return false;
  checkCsrf(req);
  const ip = req.socket.remoteAddress;

  if (req.method === 'GET' && path === '/api/me') {
    const u = currentUser(req);
    return sendJson(res, 200, u ? { user: { email: u.email }, profile: store.getProfile(u.id) } : { user: null }), true;
  }
  if (req.method === 'POST' && (path === '/api/auth/signup' || path === '/api/auth/login')) {
    if (rateLimited(ip, AUTH_RATE_LIMIT, 'a:')) throw new store.HttpError(429, '시도가 너무 많습니다. 1분 뒤에 다시 시도해 주세요.');
    const b = await readJson(req, 8 * 1024);
    if (path.endsWith('signup') && b.passwordConfirm !== undefined && b.passwordConfirm !== b.password) throw new store.HttpError(400, '비밀번호가 서로 일치하지 않습니다.');
    const user = path.endsWith('signup') ? store.signup(b.email, b.password, b.displayName) : store.login(b.email, b.password);
    const { token, maxAgeSec } = store.createSession(user.id);
    return sendJson(res, 200, { user: { email: user.email }, profile: store.getProfile(user.id) }, { 'Set-Cookie': sessionCookie(req, token, maxAgeSec) }), true;
  }
  if (req.method === 'POST' && path === '/api/auth/logout') {
    store.destroySession(cookieOf(req, 'sid'));
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) }), true;
  }
  const u = requireUser(req);
  if (path === '/api/profile') {
    if (req.method === 'GET') return sendJson(res, 200, store.getProfile(u.id)), true;
    if (req.method === 'PUT') return sendJson(res, 200, store.updateProfile(u.id, await readJson(req, 16 * 1024))), true;
  }
  if (req.method === 'DELETE' && path === '/api/account') {
    store.deleteAccount(u.id, u.email, (await readJson(req, 4 * 1024)).password);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) }), true;
  }
  if (path === '/api/saved') {
    if (req.method === 'POST') {
      const b = await readJson(req, 64 * 1024);
      const ings = (Array.isArray(b.sourceIngredients) ? b.sourceIngredients : []).map((i) => ({ name: clean(i?.name, 50), quantity: clean(i?.quantity, 50) })).filter((i) => i.name).slice(0, 40);
      return sendJson(res, 201, store.saveRecipe(u.id, validateSavedRecipe(b.recipe), ings)), true;
    }
    if (req.method === 'GET') {
      const sp = new URL(url, 'http://x').searchParams;
      return sendJson(res, 200, { items: store.listSaved(u.id, { query: sp.get('q') || '', favorite: sp.get('favorite') === '1' }) }), true;
    }
  }
  const sid = savedId(url);
  if (sid) {
    if (req.method === 'GET' && !sid.fav) return sendJson(res, 200, store.getSaved(u.id, sid.id)), true;
    if (req.method === 'DELETE' && !sid.fav) return store.deleteSaved(u.id, sid.id), sendJson(res, 200, { ok: true }), true;
    if (req.method === 'PATCH' && sid.fav) return sendJson(res, 200, store.toggleFavorite(u.id, sid.id)), true;
  }
  return sendJson(res, 405, { error: '지원하지 않는 요청입니다.' }), true;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

http.createServer(async (req, res) => {
  try {
    if (await handleAccount(req, res)) return;
    if (req.method === 'GET' && req.url === '/api/health') return send(res, 200, health); // 캐시된 결과, 모델 호출 없음
    if (req.method === 'POST' && req.url === '/api/health/check') {
      if (Date.now() - lastManualCheck < 30_000) return send(res, 200, { ...health, throttled: true });
      lastManualCheck = Date.now();
      return send(res, 200, await healthCheck());
    }
    if (req.method === 'POST' && req.url === '/api/recognize') {
      if (rateLimited(req.socket.remoteAddress)) return send(res, 429, { error: MESSAGES[429] });
      const { image } = await readJson(req, 8 * 1024 * 1024);
      const m = /^data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)$/.exec(image || '');
      if (!m || !ALLOWED_MIME.has(m[1])) return send(res, 415, { error: MESSAGES[415] });
      if (Buffer.byteLength(m[2], 'base64') > MAX_IMAGE_BYTES) return send(res, 413, { error: MESSAGES[413] });
      const ingredients = await recognize(image);
      return send(res, 200, { ingredients });
    }
    if (req.method === 'POST' && req.url === '/api/recipes') {
      if (rateLimited(req.socket.remoteAddress, RECIPE_RATE_LIMIT, 'r:')) return send(res, 429, { error: MESSAGES[429] });
      const reqN = normalizeRequest(await readJson(req, 64 * 1024));
      const me = currentUser(req);
      if (me) { // F3-7: 로그인했다면 프로필의 알레르기·제외 재료를 서버가 항상 합쳐서 적용
        const pf = store.getProfile(me.id);
        reqN.exclude = [...new Set([...reqN.exclude, ...pf.allergies, ...pf.excludedIngredients])].slice(0, 40);
      }
      const recipes = await generateRecipes(reqN);
      return send(res, 200, { recipes, assumed: BASIC_SEASONINGS });
    }
    if (req.method === 'GET') {
      const path = req.url.split('?')[0];
      const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
      const file = join(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
      try {
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
        return res.end(data);
      } catch { return send(res, 404, { error: 'not found' }); }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    const status = e.status || 500;
    console.error('error', status, e.info?.kind || '', e.message); // 키/이미지는 로그에 남기지 않음
    if (e.userMessage) return sendJson(res, status, { error: e.userMessage });
    if (e.info) return send(res, status, { error: e.info.message, kind: e.info.kind, resetAt: e.info.resetAt }); // 업스트림 오류는 원인을 그대로 전달
    send(res, status, { error: MESSAGES[status] || '서버 오류가 발생했습니다.' });
  }
}).listen(PORT, () => { console.log(`http://localhost:${PORT}`); healthCheck(); });
