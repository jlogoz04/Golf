import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import basicAuth from 'express-basic-auth';
import dotenv from 'dotenv';
import cors from 'cors';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';

dotenv.config();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Database (Neon)
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

// Middleware
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/public', express.static(path.join(__dirname, 'public')));

// ---- Helpers ----
const q = (text, params=[]) => pool.query(text, params);
const adminAuth = basicAuth({ users: { admin: process.env.ADMIN_PASSWORD || 'Golf123' }, challenge: true });

const roundTo1 = (n) => Math.round(n * 10) / 10;

async function initDb(){
  await q(`CREATE TABLE IF NOT EXISTS players (
    id UUID PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
  )`);

  await q(`CREATE TABLE IF NOT EXISTS courses (
    id UUID PRIMARY KEY,
    name TEXT UNIQUE NOT NULL,
    location TEXT,
    hole_pars SMALLINT[] NOT NULL,
    rating NUMERIC(4,1) NOT NULL DEFAULT 72.0,
    slope SMALLINT NOT NULL DEFAULT 113,
    created_at TIMESTAMPTZ DEFAULT now(),
    CHECK (array_length(hole_pars, 1) = 18)
  )`);

  await q(`CREATE TABLE IF NOT EXISTS rounds (
    id UUID PRIMARY KEY,
    player_id UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    course_id UUID NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    date TIMESTAMPTZ NOT NULL DEFAULT now(),
    holes SMALLINT[] NOT NULL,
    total SMALLINT NOT NULL,
    adj_gross SMALLINT NOT NULL,
    differential NUMERIC(5,1),
    created_at TIMESTAMPTZ DEFAULT now(),
    CHECK (array_length(holes, 1) = 18)
  )`);

  await q(`CREATE INDEX IF NOT EXISTS rounds_player_date_idx ON rounds (player_id, date DESC)`);
  await q(`CREATE INDEX IF NOT EXISTS rounds_course_date_idx ON rounds (course_id, date DESC)`);

  // Seed baseline players/courses if empty
  const { rows: pcount } = await q('SELECT COUNT(*)::int AS n FROM players');
  if(pcount[0].n === 0){
    const players = ['Joshua Logozzo','Kian Boyne','Braiden Gray','Michael Elasi','Thomas Kennedy'];
    for(const name of players){
      await q('INSERT INTO players (id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING', [uuidv4(), name]);
    }
  }

  const { rows: ccount } = await q('SELECT COUNT(*)::int AS n FROM courses');
  if(ccount[0].n === 0){
    const defaultPars = Array.from({length:18}, (_,i)=> [3,4,5][i%3]);
    const seedCourses = [
      ['Antill Park Country Golf Club','Picton'],
      ['Georges River Golf Course','Georges Hall'],
      ['Brighton Lakes Recreation & Golf Club','Moorebank'],
      ['The Vale Golf Course','Russell Vale'],
      ['Camden Golf Club','Narellan']
    ];
    for(const [name, loc] of seedCourses){
      await q(`INSERT INTO courses (id,name,location,hole_pars,rating,slope) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (name) DO NOTHING`, [uuidv4(), name, loc, defaultPars, 72.0, 113]);
    }
  }
}

function computeDifferential(adjGross, rating, slope){
  const diff = ((adjGross - Number(rating)) * 113) / Number(slope || 113);
  return roundTo1(diff);
}

// ---- Routes ----
app.get('/api/health', (req,res)=> res.json({ ok: true }));

// Players
app.get('/api/players', async (req,res)=>{
  const { rows } = await q('SELECT id, name FROM players ORDER BY name');
  res.json(rows);
});

app.post('/api/players', adminAuth, async (req,res)=>{
  const { name } = req.body || {};
  if(!name) return res.status(400).json({ error: 'name required' });
  const id = uuidv4();
  await q('INSERT INTO players (id, name) VALUES ($1,$2) ON CONFLICT (name) DO NOTHING', [id, name]);
  res.json({ id, name });
});

// Courses
app.get('/api/courses', async (req,res)=>{
  const { rows } = await q('SELECT id, name, location, hole_pars AS "holePars", rating, slope FROM courses ORDER BY name');
  res.json(rows);
});

app.post('/api/courses', adminAuth, async (req,res)=>{
  const { name, location, holePars, rating=72.0, slope=113 } = req.body || {};
  if(!name) return res.status(400).json({ error: 'name required' });
  const arr = Array.isArray(holePars) && holePars.length===18 ? holePars.map(n=>Number(n)||4) : Array.from({length:18}, ()=>4);
  const id = uuidv4();
  await q('INSERT INTO courses (id, name, location, hole_pars, rating, slope) VALUES ($1,$2,$3,$4,$5,$6)', [id, name, location||null, arr, Number(rating)||72.0, Number(slope)||113]);
  res.json({ id, name, location: location||null, holePars: arr, rating: Number(rating)||72.0, slope: Number(slope)||113 });
});

app.patch('/api/courses/:id', adminAuth, async (req,res)=>{
  const { id } = req.params;
  const { holePars, rating, slope } = req.body || {};
  const parts = [];
  const vals = [];
  let idx = 1;
  if(Array.isArray(holePars) && holePars.length===18){ parts.push(`hole_pars = $${idx++}`); vals.push(holePars.map(n=>Number(n)||4)); }
  if(rating!=null){ parts.push(`rating = $${idx++}`); vals.push(Number(rating)); }
  if(slope!=null){ parts.push(`slope = $${idx++}`); vals.push(Number(slope)); }
  if(parts.length===0) return res.status(400).json({ error: 'no fields to update' });
  vals.push(id);
  await q(`UPDATE courses SET ${parts.join(', ')} WHERE id = $${idx}`, vals);
  const { rows } = await q('SELECT id, name, location, hole_pars AS "holePars", rating, slope FROM courses WHERE id=$1', [id]);
  res.json(rows[0]);
});

// Rounds
app.get('/api/rounds', async (req,res)=>{
  const { playerId, courseId } = req.query;
  const where = [];
  const vals = [];
  if(playerId){ vals.push(playerId); where.push(`player_id = $${vals.length}`); }
  if(courseId){ vals.push(courseId); where.push(`course_id = $${vals.length}`); }
  const sql = `SELECT r.id, r.player_id AS "playerId", r.course_id AS "courseId", r.date, r.holes, r.total, r.adj_gross AS "adjGross", r.differential
               FROM rounds r ${where.length? 'WHERE '+where.join(' AND ') : ''}
               ORDER BY r.date DESC`;
  const { rows } = await q(sql, vals);
  res.json(rows);
});

app.post('/api/rounds', async (req,res)=>{
  const { playerId, courseId, holes, adjGross, date } = req.body || {};
  if(!playerId || !courseId) return res.status(400).json({ error: 'playerId and courseId required' });
  if(!Array.isArray(holes) || holes.length!==18) return res.status(400).json({ error: 'holes must be length 18' });

  const { rows: cr } = await q('SELECT rating, slope FROM courses WHERE id=$1', [courseId]);
  if(cr.length===0) return res.status(400).json({ error: 'course not found' });
  const rating = Number(cr[0].rating)||72.0;
  const slope = Number(cr[0].slope)||113;

  const total = holes.reduce((a,b)=> a + (Number(b)||0), 0);
  const ags = Number(adjGross||total);
  const diff = computeDifferential(ags, rating, slope);

  // Date: accept client-provided ISO (or YYYY-MM-DD), fallback to now
  const dateISO = (date && !isNaN(Date.parse(date))) ? new Date(date).toISOString() : new Date().toISOString();

  const id = uuidv4();
  await q(`INSERT INTO rounds (id, player_id, course_id, date, holes, total, adj_gross, differential)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, playerId, courseId, dateISO, holes.map(n=>Number(n)||0), total, ags, diff]);

  res.json({ id, playerId, courseId, date: dateISO, holes, total, adjGross: ags, differential: diff });
});

// Stats — Player
app.get('/api/stats/player/:id', async (req,res)=>{
  const playerId = req.params.id;
  const { rows: rounds } = await q('SELECT r.*, c.rating, c.slope FROM rounds r JOIN courses c ON c.id=r.course_id WHERE r.player_id=$1 ORDER BY r.date DESC', [playerId]);
  if(rounds.length===0) return res.json({ average: null, bestScore: null, mostPlayedCourse: null, handicap: { value: null, used: 0, total: 0 } });

  const totals = rounds.map(r=> Number(r.total));
  const average = totals.reduce((a,b)=>a+b,0) / totals.length;
  const bestScore = Math.min(...totals);

  // most played course
  const { rows: mp } = await q(`SELECT c.name, COUNT(*) AS n
                                FROM rounds r JOIN courses c ON c.id = r.course_id
                                WHERE r.player_id=$1
                                GROUP BY c.name
                                ORDER BY n DESC, c.name ASC LIMIT 1`, [playerId]);
  const mostPlayedCourse = mp[0]?.name || null;

  // handicap index from last 20 differentials
  const diffs = rounds.slice(0,20).map(r=> Number(r.differential));
  const n = diffs.length;
  const useCount = (n>=20) ? 8 : Math.max(1, Math.round(n * 0.4));
  const best = diffs.sort((a,b)=>a-b).slice(0, useCount);
  const avgBest = best.reduce((a,b)=>a+b,0) / best.length;
  const index = roundTo1(avgBest * 0.96);

  res.json({ average, bestScore, mostPlayedCourse, handicap: { value: index, used: best.length, total: n } });
});

// Stats — Course
app.get('/api/stats/course/:id', async (req,res)=>{
  const courseId = req.params.id;
  const { rows: courseRows } = await q('SELECT id, name, location, hole_pars AS "holePars", rating, slope FROM courses WHERE id=$1', [courseId]);
  if(courseRows.length===0) return res.status(404).json({ error: 'course not found' });
  const course = courseRows[0];

  const { rows: rounds } = await q('SELECT r.*, p.name AS player_name FROM rounds r JOIN players p ON p.id=r.player_id WHERE r.course_id=$1 ORDER BY r.date DESC', [courseId]);
  if(rounds.length===0){
    return res.json({ course, averageAtCourse: null, bestAtCourse: null, easiest: null, hardest: null, bestPlayer: null });
  }

  const totals = rounds.map(r=> Number(r.total));
  const averageAtCourse = totals.reduce((a,b)=>a+b,0) / totals.length;
  const minIdx = totals.indexOf(Math.min(...totals));
  const bestAtCourse = { score: totals[minIdx], by: rounds[minIdx].player_name };

  // hole difficulty
  const agg = course.holePars.map((par, i)=> ({ par: Number(par), total:0, n:0, hole:i+1 }));
  for(const r of rounds){
    r.holes.forEach((s,i)=>{ agg[i].total += Number(s)||0; agg[i].n += 1; });
  }
  const overStats = agg.map(h=>({ hole:h.hole, over:(h.total/h.n) - h.par }));
  overStats.sort((a,b)=> a.over - b.over);
  const easiest = overStats[0];
  const hardest = overStats[overStats.length-1];

  // best player at course
  const map = new Map();
  for(const r of rounds){
    const o = map.get(r.player_id) || { strokes:0, n:0, name:r.player_name };
    o.strokes += Number(r.total); o.n += 1; map.set(r.player_id, o);
  }
  const arr = Array.from(map.values()).map(o=>({ name:o.name, avg:o.strokes/o.n, n:o.n }));
  arr.sort((a,b)=> a.avg - b.avg);
  const bestPlayer = arr[0];

  res.json({ course, averageAtCourse, bestAtCourse, easiest, hardest, bestPlayer });
});

// Milestones feed
app.get('/api/milestones', async (req,res)=>{
  const { rows: rounds } = await q(`SELECT r.*, p.name AS player_name, c.name AS course_name, c.hole_pars AS "holePars"
                                    FROM rounds r
                                    JOIN players p ON p.id=r.player_id
                                    JOIN courses c ON c.id=r.course_id
                                    ORDER BY r.date ASC`);
  const byPlayer = new Map(); // id -> trackers
  const out = [];
  for(const r of rounds){
    const key = r.player_id;
    if(!byPlayer.has(key)){
      byPlayer.set(key, { u100:false, u90:false, u80:false, uplus5:false, par:0, under:0, eagle:0, alby:0, ace:0 });
    }
    const t = byPlayer.get(key);
    const parTotal = (r.hole_pars || r.holePars).reduce((a,b)=>a+Number(b),0);
    const rel = Number(r.total) - parTotal;

    const push = (date, player, ord, what, course) => out.push({ date, player, ord, what, course });

    if(!t.u100 && r.total < 100){ t.u100 = true; push(r.date, r.player_name, 'first', 'under 100', r.course_name); }
    if(!t.u90  && r.total <  90){ t.u90  = true; push(r.date, r.player_name, 'first', 'under 90',  r.course_name); }
    if(!t.u80  && r.total <  80){ t.u80  = true; push(r.date, r.player_name, 'first', 'under 80',  r.course_name); }
    if(!t.uplus5 && rel <= 5){   t.uplus5 = true; push(r.date, r.player_name, 'first', 'under +5', r.course_name); }

    if(rel === 0){ t.par++;   push(r.date, r.player_name, ordinal(t.par),   'scoring par',       r.course_name); }
    if(rel <  0){ t.under++; push(r.date, r.player_name, ordinal(t.under), 'scoring under par', r.course_name); }

    // hole events
    const pars = r.hole_pars || r.holePars;
    r.holes.forEach((s,i)=>{
      const par = Number(pars[i]); const sc = Number(s);
      if(sc === 1){ t.ace++;  push(r.date, r.player_name, ordinal(t.ace),  'hole in one', r.course_name); }
      if(par - sc === 2){ t.eagle++; push(r.date, r.player_name, ordinal(t.eagle), 'eagle', r.course_name); }
      if(par - sc === 3){ t.alby++;  push(r.date, r.player_name, ordinal(t.alby),  'albatross', r.course_name); }
    });
  }
  // newest first
  out.sort((a,b)=> new Date(b.date) - new Date(a.date));
  res.json(out);
});

function ordinal(n){
  const s = ["th","st","nd","rd"], v = n%100; return n + (s[(v-20)%10] || s[v] || s[0]);
}

// Serve SPA
app.get('/', (req,res)=> res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Start
initDb().then(()=>{
  app.listen(PORT, ()=> console.log(`✅ Server running on http://localhost:${PORT}`));
});
