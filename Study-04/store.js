// 3단계: 사용자·프로필·저장 레시피 저장소 (내장 SQLite + scrypt, 외부 패키지 없음)
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DB_PATH = process.env.DB_PATH || 'data/app.db';
const SESSION_DAYS = 14;
export const MAX_SAVED = 500; // PRD: 사용자당 저장 레시피 최대 500개
const DIETS = new Set(['none', 'vegetarian', 'vegan']);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; this.userMessage = message; }
}

if (DB_PATH !== ':memory:') mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT '',
    default_servings INTEGER NOT NULL DEFAULT 2,
    allergies TEXT NOT NULL DEFAULT '[]',
    excluded_ingredients TEXT NOT NULL DEFAULT '[]',
    diet_type TEXT NOT NULL DEFAULT 'none'
  );
  CREATE TABLE IF NOT EXISTS saved_recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    recipe_json TEXT NOT NULL,
    source_ingredients TEXT NOT NULL DEFAULT '[]',
    search_text TEXT NOT NULL DEFAULT '',
    is_favorite INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_saved_user ON saved_recipes(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`);

const q = {
  insUser: db.prepare('INSERT INTO users (email, password_hash, created_at) VALUES (?, ?, ?)'),
  userByEmail: db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?'),
  insProfile: db.prepare('INSERT INTO profiles (user_id, display_name) VALUES (?, ?)'),
  getProfile: db.prepare('SELECT display_name, default_servings, allergies, excluded_ingredients, diet_type FROM profiles WHERE user_id = ?'),
  updProfile: db.prepare('UPDATE profiles SET display_name = ?, default_servings = ?, allergies = ?, excluded_ingredients = ?, diet_type = ? WHERE user_id = ?'),
  insSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare('SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  delUser: db.prepare('DELETE FROM users WHERE id = ?'),
  countSaved: db.prepare('SELECT COUNT(*) AS n FROM saved_recipes WHERE user_id = ?'),
  insSaved: db.prepare('INSERT INTO saved_recipes (user_id, title, recipe_json, source_ingredients, search_text, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  getSaved: db.prepare('SELECT * FROM saved_recipes WHERE id = ? AND user_id = ?'), // 항상 user_id로 소유자 확인
  delSaved: db.prepare('DELETE FROM saved_recipes WHERE id = ? AND user_id = ?'),
  favSaved: db.prepare('UPDATE saved_recipes SET is_favorite = 1 - is_favorite WHERE id = ? AND user_id = ?'),
};

// ---------- 비밀번호 ----------
const hashToken = (t) => createHash('sha256').update(t).digest('hex');
function hashPassword(pw) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${scryptSync(pw, salt, 64).toString('base64')}`;
}
function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const got = scryptSync(pw, Buffer.from(salt, 'base64'), expected.length);
  return timingSafeEqual(got, expected);
}
const DUMMY_HASH = hashPassword('dummy-password'); // 없는 이메일일 때도 같은 시간을 쓰게 해 계정 존재 여부 추측을 어렵게 함

function validEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new HttpError(400, '이메일 형식이 올바르지 않습니다.');
  return e;
}
function validPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) throw new HttpError(400, '비밀번호는 8자 이상 128자 이하로 입력해 주세요.');
  return pw;
}

// ---------- 가입·로그인·세션 ----------
export function signup(email, password, displayName = '') {
  const e = validEmail(email); validPassword(password);
  try {
    const r = q.insUser.run(e, hashPassword(password), Date.now());
    q.insProfile.run(r.lastInsertRowid, String(displayName).trim().slice(0, 30));
    return { id: Number(r.lastInsertRowid), email: e };
  } catch (err) {
    if (/UNIQUE/i.test(err.message)) throw new HttpError(409, '이미 가입된 이메일입니다.');
    throw err;
  }
}
export function login(email, password) {
  const u = q.userByEmail.get(String(email || '').trim().toLowerCase());
  const ok = checkPassword(String(password || ''), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) throw new HttpError(401, '이메일 또는 비밀번호가 올바르지 않습니다.');
  return { id: u.id, email: u.email };
}
export function createSession(userId) {
  q.purgeSessions.run(Date.now());
  const token = randomBytes(32).toString('base64url');
  q.insSession.run(hashToken(token), userId, Date.now() + SESSION_DAYS * 86_400_000); // DB에는 해시만 저장
  return { token, maxAgeSec: SESSION_DAYS * 86_400 };
}
export const userFromToken = (token) => (token ? q.sessionUser.get(hashToken(token), Date.now()) || null : null);
export const destroySession = (token) => { if (token) q.delSession.run(hashToken(token)); };

export function deleteAccount(userId, email, password) {
  const u = q.userByEmail.get(email);
  if (!u || !checkPassword(String(password || ''), u.password_hash)) throw new HttpError(403, '비밀번호가 올바르지 않습니다.');
  q.delUser.run(userId); // 프로필·세션·저장 레시피가 CASCADE로 함께 삭제됨
}

// ---------- 프로필 ----------
const list = (arr, n, len) => (Array.isArray(arr) ? arr : []).map((x) => String(x ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, len)).filter(Boolean).slice(0, n);
export function getProfile(userId) {
  const p = q.getProfile.get(userId);
  return {
    displayName: p.display_name, defaultServings: p.default_servings,
    allergies: JSON.parse(p.allergies), excludedIngredients: JSON.parse(p.excluded_ingredients), dietType: p.diet_type,
  };
}
export function updateProfile(userId, b = {}) {
  const servings = Math.min(10, Math.max(1, parseInt(b.defaultServings, 10) || 2));
  const diet = DIETS.has(b.dietType) ? b.dietType : 'none';
  q.updProfile.run(String(b.displayName ?? '').trim().slice(0, 30), servings, JSON.stringify(list(b.allergies, 20, 30)), JSON.stringify(list(b.excludedIngredients, 20, 30)), diet, userId);
  return getProfile(userId);
}

// ---------- 저장 레시피 ----------
const toItem = (r) => ({ id: r.id, title: r.title, recipe: JSON.parse(r.recipe_json), sourceIngredients: JSON.parse(r.source_ingredients), isFavorite: !!r.is_favorite, createdAt: r.created_at });
export function saveRecipe(userId, recipe, sourceIngredients) {
  if (q.countSaved.get(userId).n >= MAX_SAVED) throw new HttpError(409, `저장할 수 있는 레시피는 최대 ${MAX_SAVED}개입니다. 일부를 삭제해 주세요.`);
  const search = [recipe.title, ...recipe.ingredients.map((i) => i.name)].join(' ').toLowerCase();
  const r = q.insSaved.run(userId, recipe.title, JSON.stringify(recipe), JSON.stringify(sourceIngredients), search, Date.now());
  return toItem(q.getSaved.get(r.lastInsertRowid, userId));
}
export function listSaved(userId, { query = '', favorite = false } = {}) {
  const where = ['user_id = ?']; const args = [userId];
  const term = String(query).trim().toLowerCase().slice(0, 50);
  if (term) { where.push("search_text LIKE ? ESCAPE '\\'"); args.push(`%${term.replace(/[\\%_]/g, '\\$&')}%`); }
  if (favorite) where.push('is_favorite = 1');
  return db.prepare(`SELECT * FROM saved_recipes WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT 500`).all(...args).map(toItem);
}
export function getSaved(userId, id) {
  const r = q.getSaved.get(id, userId);
  if (!r) throw new HttpError(404, '레시피를 찾을 수 없습니다.'); // 남의 레시피도 동일하게 404
  return toItem(r);
}
export function deleteSaved(userId, id) { if (!q.delSaved.run(id, userId).changes) throw new HttpError(404, '레시피를 찾을 수 없습니다.'); }
export function toggleFavorite(userId, id) {
  if (!q.favSaved.run(id, userId).changes) throw new HttpError(404, '레시피를 찾을 수 없습니다.');
  return getSaved(userId, id);
}
