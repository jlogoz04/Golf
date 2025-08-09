// Frontend SPA logic — uses the Express API
const $ = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => Array.from(root.querySelectorAll(sel));
const pad2 = n => String(n).padStart(2,'0');
const formatDateAU = iso => { const d = new Date(iso); return `${pad2(d.getDate())}/${pad2(d.getMonth()+1)}/${d.getFullYear()}`; };
const ordinal = n => { const s=["th","st","nd","rd"], v=n%100; return n+(s[(v-20)%10]||s[v]||s[0]); };

// API
async function api(path, opts={}){
  const res = await fetch(path, { headers: { 'Content-Type':'application/json', ...(opts.headers||{}) }, ...opts });
  if(!res.ok){ throw new Error(await res.text()); }
  return res.json();
}
const getPlayers = ()=> api('/api/players');
const getCourses = ()=> api('/api/courses');
const getRounds = (params={})=> api('/api/rounds'+(params.playerId||params.courseId?`?${new URLSearchParams(params)}`:''));
const postRound  = (body)=> api('/api/rounds', { method:'POST', body: JSON.stringify(body) });
const statsPlayer= (id)=> api(`/api/stats/player/${id}`);
const statsCourse= (id)=> api(`/api/stats/course/${id}`);
const getMilestones= ()=> api('/api/milestones');

// Admin helpers
const admin = {
  get auth(){ return sessionStorage.getItem('adm_auth') || ''; },
  set auth(v){ sessionStorage.setItem('adm_auth', v); },
  headers(){ return this.auth ? { Authorization: `Basic ${this.auth}` } : {}; },
  addPlayer: (name)=> api('/api/players', { method:'POST', headers: admin.headers(), body: JSON.stringify({ name }) }),
  addCourse: (payload)=> api('/api/courses', { method:'POST', headers: admin.headers(), body: JSON.stringify(payload) }),
  updateCourse: (id, payload)=> api(`/api/courses/${id}`, { method:'PATCH', headers: admin.headers(), body: JSON.stringify(payload) })
};

// Router
const PAGES=[ ['page-home','Home'], ['page-person','Personal stats'], ['page-course','Course stats'], ['page-log','Log score'], ['page-admin','Admin'] ];
function initNav(){
  const nav = $('#nav'); nav.innerHTML='';
  PAGES.forEach(([id,label],i)=>{
    const b = document.createElement('button'); b.className='tab'+(i===0?' active':''); b.textContent=label; b.onclick=()=>showPage(id,b); nav.appendChild(b);
  });
}
function showPage(id, btn){ $$('.page').forEach(s=>s.hidden=(s.id!==id)); $$('#nav .tab').forEach(b=>b.classList.toggle('active',b===btn));
  if(id==='page-home') renderHome();
  if(id==='page-person') renderPersonPage();
  if(id==='page-course') renderCoursePage();
  if(id==='page-log') renderLogPage();
  if(id==='page-admin') renderAdminPage();
}

// Home
async function renderHome(){
  const [players, courses, rounds, milestones] = await Promise.all([ getPlayers(), getCourses(), getRounds(), getMilestones() ]);
  const tbody = $('#home-last-table tbody'); tbody.innerHTML='';
  players.forEach(pl=>{
    const r = rounds.filter(x=>x.playerId===pl.id)[0]; // rounds already sorted desc
    const tr = document.createElement('tr');
    const courseName = r ? (courses.find(c=>c.id===r.courseId)?.name || '—') : '—';
    tr.innerHTML = `<td>${pl.name}</td><td>${r?formatDateAU(r.date):'<span class="muted">—</span>'}</td><td>${r? r.total : '<span class="muted">—</span>'}</td><td>${courseName}</td>`;
    tbody.appendChild(tr);
  });

  const area = $('#milestones'); area.innerHTML='';
  if(milestones.length===0){ area.innerHTML='<div class="hint">No milestones yet.</div>'; return; }
  milestones.forEach(ev=>{
    const line = document.createElement('div'); line.className='milestone';
    line.textContent = `| ${formatDateAU(ev.date)} : ${ev.player} achieved their ${ev.ord||ev.ordinal||'—'} ${ev.what} at ${ev.course}`;
    area.appendChild(line);
  });
}

// Personal stats
async function renderPersonPage(){
  const players = await getPlayers(); const sel = $('#person-select');
  sel.innerHTML = players.map(p=>`<option value="${p.id}">${p.name}</option>`).join('');
  sel.onchange = ()=> renderPersonStats(sel.value);
  if(players[0]) renderPersonStats(players[0].id);
}
async function renderPersonStats(playerId){
  const [rounds, s, courses] = await Promise.all([ getRounds({playerId}), statsPlayer(playerId), getCourses() ]);
  if(!rounds.length){
    $('#ps-avg').textContent='—'; $('#ps-best').textContent='—'; $('#ps-most').textContent='—'; $('#ps-hcp').textContent='—'; $('#ps-hcp-hint').textContent='';
    $('#person-rounds').innerHTML = '<div class="hint">No rounds yet for this player.</div>'; return;
  }
  $('#ps-avg').textContent = s.average.toFixed(1);
  $('#ps-best').textContent = String(s.bestScore);
  $('#ps-most').textContent = s.mostPlayedCourse || '—';
  $('#ps-hcp').textContent = s.handicap.value!=null ? s.handicap.value.toFixed(1) : '—';
  $('#ps-hcp-hint').textContent = s.handicap.value!=null ? `(based on ${s.handicap.used} of ${s.handicap.total} rounds)` : '';

  const list = $('#person-rounds'); list.innerHTML='';
  rounds.forEach(r=>{
    const el = document.createElement('details'); el.className='round';
    // compute relative to course par client-side for display
    const course = courses.find(c=>c.id===r.courseId);
    const parTotal = (course?.holePars||[]).reduce((a,b)=>a+Number(b),0);
    const rel = r.total - parTotal; const relTxt = rel===0? 'E' : (rel>0? '+'+rel : String(rel));
    el.innerHTML = `<summary>${formatDateAU(r.date)} — ${course?.name||''} — <strong>${r.total}</strong> (<span class="${rel<0?'good':(rel>0?'bad':'')}">${relTxt}</span>)</summary>`;
    const inner = document.createElement('div'); inner.className='bd';
    const rows = r.holes.map((s,i)=>`<tr><td>${i+1}</td><td>${course?.holePars[i]}</td><td>${s}</td></tr>`).join('');
    const table = `<table><thead><tr><th>Hole</th><th>Par</th><th>Score</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><th>Total</th><th>${parTotal}</th><th>${r.total}</th></tr></tfoot></table>`;
    const rating = course?.rating ?? 72; const slope = course?.slope ?? 113;
    inner.innerHTML = `<div class="hint">Adj. Gross: <code>${r.adjGross}</code> · Course Rating: <code>${rating}</code> · Slope: <code>${slope}</code> · Differential: <code>${r.differential?.toFixed? r.differential.toFixed(1) : r.differential}</code></div><div style="height:8px"></div>${table}`;
    el.appendChild(inner); list.appendChild(el);
  });
}

// Course stats
async function renderCoursePage(){
  const courses = await getCourses(); const sel = $('#course-select');
  sel.innerHTML = courses.map(c=>`<option value="${c.id}">${c.name} — ${c.location||''}</option>`).join('');
  sel.onchange = ()=> renderCourseStats(sel.value);
  if(courses[0]) renderCourseStats(courses[0].id);
}
async function renderCourseStats(courseId){
  const s = await statsCourse(courseId);
  const c = s.course; const parTotal = (c.holePars||[]).reduce((a,b)=>a+Number(b),0);
  $('#cs-name').textContent = c.name; $('#cs-loc').textContent = c.location||'—';
  $('#cs-par').textContent = String(parTotal); $('#cs-rating').textContent = Number(c.rating).toFixed(1);
  if(s.averageAtCourse==null){
    $('#cs-avg').textContent='—'; $('#cs-best').textContent='—'; $('#cs-easiest').textContent='—'; $('#cs-hardest').textContent='—'; $('#cs-bestplayer').textContent='—'; return;
  }
  $('#cs-avg').textContent = s.averageAtCourse.toFixed(1);
  $('#cs-best').textContent = `${s.bestAtCourse.score} by ${s.bestAtCourse.by}`;
  const fmt = (o)=> `Hole ${o.hole} (avg ${(o.over>=0?'+':'')}${o.over.toFixed(2)} vs par)`;
  $('#cs-easiest').textContent = fmt(s.easiest);
  $('#cs-hardest').textContent = fmt(s.hardest);
  $('#cs-bestplayer').textContent = `${s.bestPlayer.name} (avg ${s.bestPlayer.avg.toFixed(1)} over ${s.bestPlayer.n} rounds)`;
}

// Log score
let coursesCache = [];
async function renderLogPage(){
  const [players, courses] = await Promise.all([ getPlayers(), getCourses() ]);
  coursesCache = courses;
  const pSel = $('#log-player'); const cSel = $('#log-course');
  pSel.innerHTML = players.map(p=>`<option value="${p.id}">${p.name}</option>`).join('');
  cSel.innerHTML = courses.map(c=>`<option value="${c.id}">${c.name} — ${c.location||''}</option>`).join('');
  cSel.onchange = buildLogTable; buildLogTable();
  initDateSelectors();
  $('#log-save').onclick = saveLoggedRound;
}
function initDateSelectors(){
  const day = $('#log-day'), mon = $('#log-month'), yr = $('#log-year');
  day.innerHTML = Array.from({length:31}, (_,i)=>`<option value="${i+1}">${i+1}</option>`).join('');
  mon.innerHTML = Array.from({length:12}, (_,i)=>`<option value="${i+1}">${i+1}</option>`).join('');
  const years = []; for(let y=2020;y<=2030;y++) years.push(y);
  yr.innerHTML = years.map(y=>`<option value="${y}">${y}</option>`).join('');
  // default to today (local)
  const d = new Date(); day.value = d.getDate(); mon.value = d.getMonth()+1; yr.value = d.getFullYear();
}
function buildLogTable(){
  const c = coursesCache.find(x=> x.id === $('#log-course').value);
  const wrap = $('#log-table-wrap'); if(!c){ wrap.innerHTML = '<div class="hint">Select a course</div>'; return; }
  const rows=[]; rows.push('<tr><th>Hole</th><th>Par</th><th>Score</th></tr>');
  for(let i=0;i<18;i++){
    const opts = Array.from({length:15}, (_,k)=>`<option value="${k+1}">${k+1}</option>`).join('');
    rows.push(`<tr><td>${i+1}</td><td>${c.holePars[i]}</td><td><select class="score-in" data-hole="${i}"><option value="">—</option>${opts}</select></td></tr>`);
  }
  const parTotal = c.holePars.reduce((a,b)=>a+Number(b),0);
  rows.push(`<tr><th>Total</th><th>${parTotal}</th><th id="log-total-cell">0</th></tr>`);
  wrap.innerHTML = `<table id="log-table"><tbody>${rows.join('')}</tbody></table>`;
  $$('.score-in', wrap).forEach(sel=> sel.addEventListener('change', updateLogTotals));
  updateLogTotals();
}
function updateLogTotals(){
  const c = coursesCache.find(x=> x.id === $('#log-course').value);
  const scores = $$('.score-in').map(s=> Number(s.value)||0);
  const total = scores.reduce((a,b)=>a+b,0);
  $('#log-total-cell').textContent = total; $('#log-total').value = total;
  const rating = Number(c?.rating ?? 72); const slope = Number(c?.slope ?? 113) || 113;
  const agsRaw = Number($('#log-ags').value); const ags = isNaN(agsRaw) || !$('#log-ags').value ? total : agsRaw;
  const diff = ((ags - rating) * 113) / slope;
  $('#log-diff').value = Number.isFinite(diff) ? (Math.round(diff*10)/10).toFixed(1) : '';
}
$('#log-ags')?.addEventListener?.('input', updateLogTotals);
async function saveLoggedRound(){
  const playerId = $('#log-player').value; const courseId = $('#log-course').value;
  const scores = $$('.score-in').map(s=> Number(s.value)||0);
  if(scores.filter(Boolean).length < 18){ $('#log-msg').textContent='Please enter all 18 hole scores.'; return; }
  const adjGross = $('#log-ags').value ? Number($('#log-ags').value) : undefined;
  // Build ISO date from dropdowns at 12:00:00Z to avoid timezone shifts
  const day = Number($('#log-day').value), mon = Number($('#log-month').value), yr = Number($('#log-year').value);
  const date = new Date(Date.UTC(yr, mon-1, day, 12, 0, 0)).toISOString();

  await postRound({ playerId, courseId, holes: scores, adjGross, date });
  $('#log-msg').textContent = 'Round saved!'; setTimeout(()=> $('#log-msg').textContent='', 1500);
  // reset
  $$('.score-in').forEach(s=> s.value=''); $('#log-ags').value=''; updateLogTotals();
  // refresh home & stats caches
  renderHome();
}

// Admin
async function renderAdminPage(){
  const area = $('#admin-content');
  area.innerHTML = `
    <div class="row" style="max-width:460px">
      <div class="field" style="flex:2"><label>Enter admin password</label><input id="adm-pass" type="password" placeholder="Golf123"></div>
      <div><label>&nbsp;</label><button class="btn" id="adm-unlock">Unlock</button></div>
    </div>
    <div id="adm-panels" style="display:none; margin-top:16px"></div>
  `;
  $('#adm-unlock').onclick = async ()=>{
    const pass = $('#adm-pass').value.trim();
    const token = btoa(`admin:${pass}`);
    admin.auth = token;
    const wrap = $('#adm-panels'); wrap.style.display='block'; wrap.innerHTML='';

    wrap.innerHTML += `
      <div class="grid">
        <div class="card col-6"><div class="hd"><h2>Add new player</h2></div>
          <div class="bd">
            <div class="row" style="max-width:520px">
              <div class="field" style="flex:2"><label>Player name</label><input id="new-player-name" type="text" placeholder="e.g. Alex Smith"></div>
              <div><label>&nbsp;</label><button class="btn" id="add-player-btn">Add player</button></div>
            </div>
          </div></div>
        <div class="card col-6"><div class="hd"><h2>Add new course</h2></div>
          <div class="bd">
            <div class="row" style="max-width:720px">
              <div class="field" style="flex:2"><label>Course name</label><input id="new-course-name" type="text"></div>
              <div class="field" style="flex:2"><label>Location</label><input id="new-course-loc" type="text"></div>
              <div><label>&nbsp;</label><button class="btn" id="add-course-btn">Add course</button></div>
            </div>
            <div class="hint">Default rating 72.0, slope 113, all pars 4 — you can edit below.</div>
          </div></div>
        <div class="card col-12"><div class="hd"><h2>Course setup</h2><span class="pill">Par by hole · Course rating · Slope rating</span></div>
          <div class="bd">
            <div class="row" style="max-width:860px">
              <div class="field" style="flex:2"><label>Select course</label><select id="edit-course"></select></div>
              <div class="field"><label>Course rating</label><input id="edit-rating" type="number" step="0.1" min="60" max="80"></div>
              <div class="field"><label>Slope rating</label><input id="edit-slope" type="number" step="1" min="55" max="155"></div>
              <div style="align-self:flex-end"><button class="btn secondary" id="save-course-meta">Save meta</button></div>
            </div>
            <div style="height:12px"></div>
            <div id="pars-grid" class="grid"></div>
            <div style="height:12px"></div>
            <button class="btn" id="save-pars">Save pars</button>
          </div></div>
      </div>`;

    // wire actions
    $('#add-player-btn').onclick = async ()=>{
      const name = $('#new-player-name').value.trim(); if(!name) return alert('Enter a name');
      await admin.addPlayer(name).catch(()=> alert('Auth failed or player exists'));
      $('#new-player-name').value=''; alert('Player added');
    };
    $('#add-course-btn').onclick = async ()=>{
      const name = $('#new-course-name').value.trim(); const location = $('#new-course-loc').value.trim(); if(!name) return alert('Enter a course name');
      await admin.addCourse({ name, location }).catch(()=> alert('Auth failed or course exists'));
      $('#new-course-name').value=''; $('#new-course-loc').value=''; alert('Course added'); refreshEditCourse();
    };

    async function refreshEditCourse(){
      const courses = await getCourses();
      const sel = $('#edit-course'); sel.innerHTML = courses.map(c=>`<option value="${c.id}">${c.name} — ${c.location||''}</option>`).join('');
      const c = courses[0]; if(!c) return; $('#edit-rating').value = c.rating; $('#edit-slope').value = c.slope;
      const grid = $('#pars-grid'); grid.innerHTML='';
      for(let i=0;i<18;i++){
        const block = document.createElement('div'); block.className='col-3';
        block.innerHTML = `<div class="field"><label>Hole ${i+1} par</label><select class="par-pick">${[3,4,5,6].map(v=>`<option ${c.holePars[i]===v?'selected':''}>${v}</option>`).join('')}</select></div>`;
        grid.appendChild(block);
      }
      sel.onchange = async ()=>{
        const cid = sel.value; const cc = (await getCourses()).find(x=>x.id===cid);
        $('#edit-rating').value = cc.rating; $('#edit-slope').value = cc.slope;
        $$('.par-pick').forEach((el,i)=> el.value = cc.holePars[i]);
      };
      $('#save-course-meta').onclick = async ()=>{
        const cid = $('#edit-course').value; const rating = Number($('#edit-rating').value); const slope = Number($('#edit-slope').value);
        await admin.updateCourse(cid, { rating, slope }).catch(()=> alert('Auth failed'));
        alert('Saved');
      };
      $('#save-pars').onclick = async ()=>{
        const cid = $('#edit-course').value; const pars = $$('.par-pick').map(s=> Number(s.value));
        await admin.updateCourse(cid, { holePars: pars }).catch(()=> alert('Auth failed'));
        alert('Saved');
      };
    }
    refreshEditCourse();
  };
}

// Boot
function start(){ initNav(); showPage('page-home', $$('#nav .tab')[0]); }
start();
