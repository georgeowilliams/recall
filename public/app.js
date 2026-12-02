import { OBJECTS, SAMPLE_PASSAGES, uid, scoreRecall, nextCard, dueCards, metrics, loadState, saveState, localDateKey, STORAGE_KEY } from './engine.js';
import { api, assess, preloadImages } from './ai-client.js';

const loaded = loadState();
let state = loaded.state;
let tab = ['today','practice','cards','progress'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'today';
let filter = 'all';
let exercise = null;
let interval = null;
let toastTimer = null;
let lastFocus = null;
let editorId = null;
let editingCard = false;
let sourceMode = 'sample';
let selectedSample = SAMPLE_PASSAGES[0].id;
let customSource = '';
let customTitle = '';
let aiStatus = { text: { configured: false }, images: { configured: false } };
let aiLoaded = false;
let aiLoadError = '';
let imagePacks = [];
let activeRequest = null;
let aiPanelOpen = false;
let imageJob = null;
let imagePoll = null;
let packBusy = false;
let generationCount = 8;
const app = document.querySelector('#app');
const modalRoot = document.querySelector('#modal-root');
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const icons = {
  today: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  practice: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  cards: '<rect x="7" y="3" width="14" height="17" rx="2"/><path d="M3 7v13a3 3 0 0 0 3 3M11 8h6M11 12h5"/>',
  progress: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  review: '<path d="M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
  pen: '<path d="m16 3 5 5-12 12-6 1 1-6Z M13 6l5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 11h18M7 15h3"/>',
  flame: '<path d="M13 3c1 5-5 5-4 9 1 0 3-1 3-3 5 3 7 6 5 9s-9 4-11-1 1-8 3-9c0 3 1 3 1 3 1-2 3-4 3-8Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v1"/>',
  play: '<path d="m9 5 11 7-11 7Z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>',
  leaf: '<path d="M20 3c-10-1-16 3-16 9a7 7 0 0 0 7 7c6 0 10-6 9-16ZM4 21 15 10"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
};
const icon = (name, cls='') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.info}</svg>`;
const modeIcon = kind => `<div class="mode-icon ${kind}" aria-hidden="true">${icon(kind === 'kim' ? 'eye' : kind === 'review' ? 'review' : 'pen')}</div>`;
const titles = {kim:'Kim’s game',review:'Spaced review',blurt:'The blurt method'};
const subtitles = {kim:'Notice. Hide. Remember.',review:'Keep your knowledge close.',blurt:'Close the source. Find the gaps.'};
const now = () => new Date();

function cancelRequest() { activeRequest?.abort(); activeRequest = null; }
function cardRevision(card) { return JSON.stringify([card.id,card.question,card.answer,card.box,card.dueAt,card.reviewCount]); }
function assessmentMarkup(result) {
  const names={present:'Remembered',partial:'Partly remembered',missing:'Missing',contradicted:'Contradicted',uncertain:'Needs your check'};
  const verdicts={correct:'Core ideas recalled',partial:'Some gaps to revisit',incorrect:'Check the reference again',uncertain:'Your judgment is needed'};
  return `<section class="ai-feedback"><div class="section-line"><h3>${verdicts[result.verdict]}</h3><span class="tag">LOCAL AI</span></div><p>${esc(result.summary)}</p><div class="assessment-points">${result.points.map(p=>`<details class="assessment-point ${p.status}"><summary><span class="point-status">${names[p.status]}</span><span>${esc(p.point)}</span></summary><div class="point-detail"><p>${esc(p.explanation)}</p>${p.evidence?`<p><strong>In your answer</strong><br>“${esc(p.evidence)}”</p>`:''}<p><strong>In the source</strong><br>“${esc(p.sourceQuote)}”</p></div></details>`).join('')}</div><p class="field-help">Assessed by ${esc(result.model)}. Check the explanation if you disagree.</p></section>`;
}

async function refreshAI() {
  try {
    const results=await Promise.all([api('/api/ai/status',{timeout:10000}),api('/api/images/packs',{timeout:10000})]);
    aiStatus=results[0];imagePacks=Array.isArray(results[1].packs)?results[1].packs:[];aiLoadError='';
  } catch(error) { aiLoadError=error.message; }
  aiLoaded=true;
  if(aiPanelOpen)renderLocalAI();else if(exercise?.kind==='kim'&&exercise.phase==='setup')renderKimSetup();else if(!modalRoot.innerHTML)render();
}
function localAI() {
  cancelRequest();clearInterval(interval);interval=null;exercise=null;aiPanelOpen=true;renderLocalAI();
  refreshAI();
  if(imageJob&&['queued','running'].includes(imageJob.status))pollImageJob();
}
function renderLocalAI() {
  const excluded=new Set(state.settings.excludedImageIds||[]);
  sheet(`<h2>Local AI, at your pace.</h2><p class="lead">Get feedback on your answers and build a collection of images to remember.</p><section class="ai-settings-card"><div class="section-line"><h3>Answer assessment</h3><span class="tag">${aiStatus.text?.configured?'CONFIGURED':'OPTIONAL'}</span></div>${aiStatus.text?.configured?`<p>${esc(aiStatus.text.provider)} · <strong>${esc(aiStatus.text.model)}</strong></p><p class="field-help">Write your answer, then choose Assess with local AI. You can always self-check instead.</p>`:`<p>Connect the model running in Ollama on your computer.</p><p class="field-help">Set <code>RECALL_AI_MODEL</code> to an installed model in the server’s <code>.env</code> file and restart Recall. The README has the setup steps.</p>${aiStatus.text?.reason?`<p class="field-help">${esc(aiStatus.text.reason)}</p>`:''}`}</section><section class="ai-settings-card"><div class="section-line"><h3>Images for Kim’s game</h3><span class="tag">${imagePacks.length} PACKS</span></div><p>Generate single-object pictures ahead of play. Review each pack here and exclude anything unclear.</p>${aiStatus.images?.configured?`<p class="field-help">ComfyUI · ${esc(aiStatus.images.checkpoint||'local image model')}</p><div class="form-group"><label for="pack-size">Objects in a new pack</label><select id="pack-size" class="field" ${packBusy?'disabled':''}>${[8,12,16].map(n=>`<option value="${n}" ${generationCount===n?'selected':''}>${n} objects</option>`).join('')}</select></div><button class="button secondary wide" data-action="generate-pack" ${packBusy?'disabled':''}>${packBusy?'Generating images…':'Generate an image pack'}</button>`:`<p class="field-help">Connect a local ComfyUI server and set <code>RECALL_IMAGE_CHECKPOINT</code> to your installed SDXL checkpoint. Existing packs remain usable when the generator is off.</p>`}${imageJob?`<p class="generation-status" role="status">${imageJob.status==='complete'?'Your new pack is ready.':imageJob.status==='failed'?esc(imageJob.error||'Generation did not finish. You can try again.'):`${imageJob.completed||0} of ${imageJob.total||generationCount} images ready. This can take a few minutes.`}</p>`:''}</section>${imagePacks.map((pack,i)=>`<section class="ai-settings-card"><div class="section-line"><h3>Image pack ${imagePacks.length-i}</h3><span class="small-label">${pack.objects.filter(o=>!excluded.has(o.imageId)).length} usable</span></div><p class="field-help">${esc(new Date(pack.createdAt).toLocaleDateString())} · Select this pack in Kim’s game.</p><div class="pack-grid">${pack.objects.map(o=>`<div class="pack-object ${excluded.has(o.imageId)?'excluded':''}"><img src="${esc(o.imageUrl)}" alt="${esc(o.name)}" loading="lazy"><strong>${esc(o.name)}</strong><button class="text-button" data-action="toggle-image" data-id="${esc(o.imageId)}">${excluded.has(o.imageId)?'Include':'Exclude'}</button></div>`).join('')}</div></section>`).join('')}<p class="field-help">AI assessment sends your source and answer to this Recall server and its configured local model. Image packs are stored on the server. Your practice history stays in this browser.</p>${aiLoadError?`<p class="error-text" role="alert">${esc(aiLoadError)}</p>`:''}<button class="text-button" data-action="refresh-ai">Refresh connection settings</button>`,'Local AI');
}
async function generatePack() {
  if(packBusy)return;generationCount=Number(document.querySelector('#pack-size')?.value)||8;packBusy=true;imageJob={status:'queued',completed:0,total:generationCount};renderLocalAI();
  try {
    const result=await api('/api/images/packs',{body:{objectIds:shuffled(OBJECTS).slice(0,generationCount).map(o=>o.id)},timeout:15000});
    imageJob=result.job;if(aiPanelOpen)renderLocalAI();pollImageJob();
  } catch(error) {packBusy=false;imageJob={status:'failed',error:error.message};if(aiPanelOpen)renderLocalAI();}
}
async function pollImageJob() {
  clearTimeout(imagePoll);if(!imageJob?.id)return;
  const id=imageJob.id;
  try {
    const result=await api(`/api/images/jobs/${encodeURIComponent(id)}`,{timeout:15000});
    if(imageJob?.id!==id)return;imageJob=result.job;packBusy=['queued','running'].includes(imageJob.status);
    if(!packBusy){await refreshAI();if(imageJob.status==='complete')toast('Your image pack is ready.');}
    else if(aiPanelOpen){renderLocalAI();imagePoll=setTimeout(pollImageJob,1500);}
  } catch(error) {if(imageJob?.id!==id)return;aiLoadError=`Could not check generation: ${error.message}`;if(error.status===404){packBusy=false;imageJob={...imageJob,status:'failed',error:'The generation job is no longer running. Check the saved packs before trying again.'};}}
  if(aiPanelOpen)renderLocalAI();
}
function toggleImage(id) {
  const next=structuredClone(state),excluded=new Set(next.settings.excludedImageIds||[]);
  if(excluded.has(id))excluded.delete(id);else excluded.add(id);
  next.settings.excludedImageIds=[...excluded];if(commit(next))renderLocalAI();
}

function showStorageError(message) {
  const banner = document.querySelector('#storage-banner');
  banner.textContent = message;
  banner.hidden = !message;
}
if (loaded.error) showStorageError(loaded.error);

function commit(next) {
  const result = saveState(next);
  if (!result.ok) { showStorageError(result.error); toast('Could not save. Your existing saved data is unchanged.'); return false; }
  state = next;
  showStorageError('');
  return true;
}
function toast(message) {
  const el = document.querySelector('#toast');
  el.textContent = message; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => {el.hidden = true;}, 3500);
}
function completedToday() { return new Set(state.sessions.filter(s=>localDateKey(s.at) === localDateKey()).map(s=>s.kind)); }
function navigation() {
  const labels={today:'Today',practice:'Practice',cards:'My cards',progress:'Progress'};
  const html=Object.keys(labels).map(t=>`<a class="nav-link ${tab===t?'active':''}" href="#${t}" ${tab===t?'aria-current="page"':''}>${icon(t)}<span>${labels[t]}</span></a>`).join('');
  document.querySelector('#desktop-nav').innerHTML=html;
  document.querySelector('#mobile-nav').innerHTML=html;
}
function weekMarkup() {
  return metrics(state).weekly.map(day=>`<div class="day ${day.count?'active':''} ${day.date===localDateKey()?'today':''}" aria-label="${esc(day.date)}: ${day.count} sessions"><span class="day-dot">${day.count?icon('check'):''}</span><span>${esc(day.day.slice(0,1))}</span></div>`).join('');
}
function headline(eyebrow,title,description='',action='') { return `<section class="page-head"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1>${description?`<p>${description}</p>`:''}</div>${action}</section>`; }
function todayView() {
  const m=metrics(state), due=dueCards(state).length, completed=completedToday();
  const goal=due || completed.has('review') ? 3 : 2;
  const date=now().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long'});
  const routine=['kim','review','blurt'].map(kind=>`<button class="routine-row" data-action="open-mode" data-kind="${kind}">${modeIcon(kind)}<span class="routine-text"><strong>${titles[kind]}</strong><span>${kind==='review'?`${due} ${due===1?'card':'cards'} ready to revisit`:kind==='kim'?'A fresh set of objects':'Remember in your own words'}</span></span><span class="circle-indicator ${completed.has(kind)?'done':''}" aria-label="${completed.has(kind)?'Practised today':'Ready to practise'}">${completed.has(kind)?icon('check'):''}</span></button>`).join('');
  return `${headline(esc(date),'A little more remembered.','Build a practice. Keep what matters.')}<div class="home-grid"><section class="hero"><div class="eyebrow">YOUR DAILY MOMENT</div><h2>Give your<br>memory a moment.</h2><p>Three small exercises.<br>A little attention, a little recall.</p><button class="button lime" data-action="daily">${icon('play')} Begin today’s practice</button><div class="hero-orbit" aria-hidden="true"><span class="orbit-spark">✳</span><span class="orbit-dot"></span></div></section><section class="today-stack"><div class="section-line"><h2>Today’s practice</h2><span class="small-label">${completed.size} of ${goal} explored</span></div><div class="routine-items">${routine}</div><p class="routine-note">Go at your own pace. Every attempt is practice.</p></section></div><div class="stats-row"><div class="stat"><div class="stat-top">${icon('flame')} Streak</div><div class="stat-number">${m.streak}<span style="font-size:14px;font-family:var(--font);letter-spacing:0"> ${m.streak===1?'day':'days'}</span></div><p>Consistency, gently.</p></div><div class="stat"><div class="stat-top">${icon('check')} Sessions</div><div class="stat-number">${m.sessions}</div><p>${m.sessions?'Little moments, adding up.':'Your first one is waiting.'}</p></div><div class="stat"><div class="stat-top">${icon('cards')} Due cards</div><div class="stat-number">${due}</div><p>${due?'Ready when you are.':'All caught up for now.'}</p></div></div><div class="home-lower"><section class="week-card"><div class="section-line"><h3>Your rhythm</h3><span class="small-label">Last 7 days</span></div><div class="week">${weekMarkup()}</div><p class="week-foot">${m.daysPractised?`${m.daysPractised} ${m.daysPractised===1?'day':'days'} of practice so far.`:'A fresh start. Make today your first mark.'}</p></section><section class="note-card"><span class="note-art" aria-hidden="true">✳</span><div><h3>Try before you peek.</h3><p>Bring an answer to mind, then check it. The attempt is part of the learning.</p></div></section></div>`;
}
function practiceView() {
  return `${headline('YOUR TOOLKIT','Three ways to remember.','Choose a practice to match the moment.',`<button class="button secondary" data-action="local-ai">Local AI</button>`)}<div class="practice-grid"><article class="practice-card"><div class="practice-visual" aria-hidden="true"><span class="visual-tile">🔑</span><span class="visual-tile">🍋</span><span class="visual-tile">🧭</span></div><div class="practice-body"><div class="eyebrow">OBSERVATION & RECALL</div><h2>Kim’s game</h2><p>Take in a collection of objects. When they disappear, write down what stayed with you.</p><button class="button" data-action="open-mode" data-kind="kim">Practise observation</button></div></article><article class="practice-card"><div class="practice-visual review" aria-hidden="true"><div class="mini-flashcard">?</div></div><div class="practice-body"><div class="eyebrow">SPACED REPETITION</div><h2>Spaced review</h2><p>Try your cards from memory. Familiar answers return later; difficult ones return sooner.</p><button class="button" data-action="open-mode" data-kind="review">Review ${dueCards(state).length} ${dueCards(state).length===1?'card':'cards'}</button></div></article><article class="practice-card"><div class="practice-visual blurt" aria-hidden="true"><div class="mini-paper"><span></span><span></span><span></span><span></span></div></div><div class="practice-body"><div class="eyebrow">CLOSED-BOOK RECALL</div><h2>The blurt method</h2><p>Read a short passage, close it, and reconstruct it. Compare your answer and find the gaps.</p><button class="button" data-action="open-mode" data-kind="blurt">Practise recall</button></div></article></div><div class="inline-notice">${icon('leaf')}<span>Choose material that matters to you. Add your own cards and passages to connect practice with your everyday life.</span></div>`;
}
function cardsView() {
  const dueIDs=new Set(dueCards(state).map(c=>c.id));
  const cards=state.cards.filter(c=>filter==='all'||(filter==='due'&&dueIDs.has(c.id))||(filter==='settled'&&c.box>=3));
  return `${headline('YOUR KNOWLEDGE, REVISITED','My cards.','Small questions. Useful things to keep.',`<button class="button" data-action="add-card">${icon('plus')} Add card</button>`)}<div class="cards-toolbar"><div class="filter-row">${[['all',`All ${state.cards.length}`],['due',`Due ${dueIDs.size}`],['settled','Box 3–5']].map(([id,label])=>`<button class="chip ${filter===id?'active':''}" data-action="filter" data-value="${id}">${label}</button>`).join('')}</div>${dueIDs.size?'<button class="button secondary small" data-action="open-mode" data-kind="review">Review due</button>':''}</div>${cards.length?`<div class="cards-list">${cards.map(c=>`<article class="knowledge-card"><div class="card-meta"><span class="tag">BOX ${c.box} OF 5</span>${dueIDs.has(c.id)?'<span class="tag due">Due now</span>':''}</div><h3>${esc(c.question)}</h3><p>${esc(c.answer)}</p><div class="card-actions"><span>${dueIDs.has(c.id)?'Ready to revisit':`Next: ${esc(new Date(c.dueAt).toLocaleDateString(undefined,{day:'numeric',month:'short'}))}`}</span><button class="text-button" data-action="edit-card" data-id="${esc(c.id)}" aria-label="Edit ${esc(c.question)}">Edit</button></div></article>`).join('')}</div>`:`<section class="panel empty">${modeIcon('review')}<h3>${filter==='all'?'Start with one useful question.':'No cards here yet.'}</h3><p>${filter==='due'?'Your cards will return when their next review is due.':filter==='settled'?'Cards move forward as you recall them successfully.':'Add something you would like to remember.'}</p><button class="button secondary" data-action="add-card">Add a card</button></section>`}<div class="inline-notice">${icon('info')}<span>Six sample cards help you get started. Add your own, edit any answer, or remove a card you don’t need. Reviews use five Leitner boxes.</span></div>`;
}
function historyMarkup(s) {
  const description=s.kind==='kim'?`${s.objectCount || s.total} objects · ${Math.round(s.observationSeconds || 0)}s viewing`:s.kind==='review'?`${s.total} ${s.total===1?'card':'cards'} · ${s.reviews?.some(r=>r.method==='ai')?'includes AI grades':'self-checked'}`:s.assessment?'Assessed by local AI':'Checked against the source';
  const date=new Date(s.at).toLocaleDateString(undefined,{day:'numeric',month:'short'});
  return `<button class="history-row history-button" data-action="session-detail" data-id="${esc(s.id)}">${modeIcon(s.kind)}<div class="history-text"><strong>${esc(s.kind==='blurt'?s.title:titles[s.kind])}</strong><span>${date} · ${description}</span></div><div class="history-score">${s.kind==='blurt'?icon('check'):`${s.correct}/${s.total}`}<small>${s.kind==='kim'?'recalled':s.kind==='review'?'remembered':s.assessment?'AI feedback':'self-checked'}</small></div></button>`;
}
function progressView() {
  const m=metrics(state),kim=state.sessions.filter(s=>s.kind==='kim');
  const review=state.sessions.filter(s=>s.kind==='review');
  return `${headline('NOTICE YOUR PRACTICE','Your progress.','A record of what you actually practised.')}<div class="progress-grid"><section class="panel"><div class="section-line"><h3>Object recall</h3>${modeIcon('kim')}</div><div class="progress-metric">${m.kimAverage===null?'—':Math.round(m.kimAverage)+'%'}<small> ${kim.length?'average':'no rounds yet'}</small></div><p class="panel-sub">${kim.length} ${kim.length===1?'round':'rounds'} · immediate recall</p><div class="mini-bars" aria-hidden="true">${(kim.length?kim.slice(-8):Array.from({length:8},()=>null)).map(s=>`<div class="mini-bar ${s?'filled':''}" style="height:${s?Math.max(4,Math.round(s.correct/s.total*100)):5}%"></div>`).join('')}</div><p class="progress-caption">Compare rounds with the same number of objects and viewing time.</p></section><section class="panel"><div class="section-line"><h3>Card reviews</h3>${modeIcon('review')}</div><div class="progress-metric">${m.reviewAccuracy===null?'—':Math.round(m.reviewAccuracy)+'%'}<small> ${review.length?'remembered':'no reviews yet'}</small></div><p class="panel-sub">${review.reduce((sum,s)=>sum+(s.total||0),0)} cards reviewed · ${m.reviewAICount} AI / ${m.reviewManualCount} self-checked</p><div class="mini-bars" aria-hidden="true">${[1,2,3,4,5].map(box=>{const n=state.cards.filter(c=>c.box===box).length;return `<div class="mini-bar ${n?'filled':''}" style="height:${Math.max(5,n/Math.max(state.cards.length,1)*100)}%"></div>`}).join('')}</div><p class="progress-caption">Cards currently in boxes 1–5. Accepted AI assessments and your own grades use the same review schedule.</p></section></div><section class="panel" style="margin-top:18px"><div class="section-line"><h3>Your rhythm</h3><span class="small-label">${m.blurtCount} blurt ${m.blurtCount===1?'session':'sessions'}</span></div><div class="week">${weekMarkup()}</div></section><div class="section-title"><h2>Practice history</h2><span class="small-label">${m.sessions} sessions</span></div><section class="panel">${state.sessions.length?`<div class="history-list">${[...state.sessions].reverse().slice(0,25).map(historyMarkup).join('')}</div>`:`<div class="empty">${modeIcon('kim')}<h3>Your story starts here.</h3><p>Finish an exercise to see its results. There’s no score to chase before you begin.</p><button class="button" data-action="daily">Start a practice</button></div>`}</section><p class="progress-caption">These results describe your practice in each activity. They don’t measure overall memory ability or next-day retention.</p>`;
}
function render() { navigation(); app.innerHTML=({today:todayView,practice:practiceView,cards:cardsView,progress:progressView}[tab])(); }
function setTab(value) { tab=value; location.hash=value; render(); window.scrollTo({top:0,behavior:'instant'}); }
window.addEventListener('hashchange',()=>{const value=location.hash.slice(1);if(['today','practice','cards','progress'].includes(value)&&value!==tab){tab=value;render();window.scrollTo(0,0);}});

function sheet(content,label='Recall exercise') {
  if (!modalRoot.innerHTML) lastFocus=document.activeElement;
  modalRoot.innerHTML=`<div class="modal-backdrop"><section class="modal" role="dialog" aria-modal="true" aria-label="${esc(label)}"><div class="modal-top"><span class="eyebrow">${exercise?.daily?'YOUR DAILY PRACTICE':'A MOMENT TO REMEMBER'}</span><button class="icon-button" data-action="close-modal" aria-label="Close ${esc(label)}">${icon('close')}</button></div><div class="modal-body">${exercise?.daily?`<div class="daily-banner" aria-label="Exercise ${exercise.dailyStep+1} of 3">${[0,1,2].map(i=>`<span class="${i<=exercise.dailyStep?'active':''}"></span>`).join('')}</div>`:''}${content}</div></section></div>`;
  document.body.style.overflow='hidden';
  document.querySelector('.app-shell').inert=true;
  document.querySelector('.bottom-nav').inert=true;
  requestAnimationFrame(()=>(modalRoot.querySelector('[autofocus]') || modalRoot.querySelector('.icon-button'))?.focus());
}
function closeModal() {
  if(editingCard && exercise?.phase==='result'){editingCard=false;editorId=null;if(exercise.kind==='blurt')renderBlurtResult();else if(exercise.kind==='review')renderReview();return;}
  cancelRequest();clearTimeout(imagePoll);aiPanelOpen=false;clearInterval(interval);interval=null;modalRoot.innerHTML='';document.body.style.overflow='';document.querySelector('.app-shell').inert=false;document.querySelector('.bottom-nav').inert=false;exercise=null;editorId=null;editingCard=false;render();lastFocus?.focus?.();
}
function errorInSheet(message) {let el=modalRoot.querySelector('.error-text');if(!el){el=document.createElement('p');el.className='error-text';el.setAttribute('role','alert');modalRoot.querySelector('.modal-body')?.append(el);}el.textContent=message;}
function modeHeading(kind,sub) {return `<div class="mode-heading">${modeIcon(kind)}<div><h2>${titles[kind]}</h2><p>${sub || subtitles[kind]}</p></div></div>`;}
function openMode(kind,daily=false,dailyStep=0) {
  cancelRequest();aiPanelOpen=false;clearTimeout(imagePoll);
  clearInterval(interval);interval=null;
  exercise={kind,phase:'setup',daily,dailyStep,startedAt:Date.now(),id:uid()};
  if(kind==='kim'){exercise.count=state.settings.objectCount;exercise.seconds=state.settings.observationSeconds;exercise.imagePackId=state.settings.kimImagePackId||'';renderKimSetup();}
  if(kind==='review'){exercise.queue=dueCards(state).map(c=>c.id);exercise.index=0;exercise.graded=0;exercise.correct=0;exercise.revealed=false;exercise.phase='review';renderReview();}
  if(kind==='blurt'){sourceMode='sample';selectedSample=SAMPLE_PASSAGES[0].id;customSource='';customTitle='';renderBlurtSetup();}
}
function nextDailyOrClose() {if(exercise?.daily&&exercise.dailyStep<2){const step=exercise.dailyStep+1;openMode(['kim','review','blurt'][step],true,step);}else{const finished=exercise?.daily;closeModal();if(finished)toast('Your daily practice is complete. Nicely done.');}}
function endButton(label='Done') {return `<button class="button wide" data-action="exercise-next">${exercise?.daily&&exercise.dailyStep<2?'Continue daily practice':label}</button>`;}

function kimObjects() {
  const pack=imagePacks.find(p=>p.id===exercise.imagePackId);
  if(!exercise.imagePackId)return OBJECTS;
  if(!pack)return [];
  const excluded=new Set(state.settings.excludedImageIds||[]);
  return pack.objects.filter(o=>!excluded.has(o.imageId));
}
function renderKimSetup() {
  const available=kimObjects().length;
  const counts=[6,8,12,16].filter(n=>n<=available);
  if(!counts.length&&available)counts.push(available);
  if(available&&!counts.includes(exercise.count))exercise.count=counts.at(-1);
  sheet(`${modeHeading('kim')}<p class="lead">Look closely at a set of objects. When the tray is covered, type the names you remember.</p><div class="form-group"><label for="kim-pack">Pictures to remember</label><select class="field" id="kim-pack"><option value="">Simple objects</option>${exercise.imagePackId&&!imagePacks.some(p=>p.id===exercise.imagePackId)?`<option value="${esc(exercise.imagePackId)}" selected>${aiLoaded?'Saved pack unavailable':'Loading your saved pack…'}</option>`:''}${imagePacks.map((pack,i)=>`<option value="${esc(pack.id)}" ${pack.id===exercise.imagePackId?'selected':''}>Image pack ${imagePacks.length-i} · ${esc(new Date(pack.createdAt).toLocaleDateString())}</option>`).join('')}</select><p class="field-help">${exercise.imagePackId?'Generated pictures, with excluded images left out. The timer starts after every picture has loaded.':'Generate picture packs in Local AI, or practise with the familiar object tiles.'}</p></div><div class="form-group"><span class="field-label">Objects to remember</span><div class="choice-row">${counts.map(n=>`<button class="choice ${exercise.count===n?'active':''}" data-action="kim-count" data-value="${n}">${n} objects</button>`).join('')}</div></div><div class="form-group"><span class="field-label">Time to look</span><div class="choice-row">${[15,30,60].map(n=>`<button class="choice ${exercise.seconds===n?'active':''}" data-action="kim-time" data-value="${n}">${n} seconds</button>`).join('')}</div></div><div class="exercise-help">Give each object your attention. You could connect a few into a little story. ${available?'The next screen starts the timer.':(imagePacks.some(p=>p.id===exercise.imagePackId)?'Every picture in this pack is excluded. Choose another pack.':aiLoaded?'This saved pack is unavailable. Choose another pack or simple objects.':'Loading your saved image pack…')}</div><div class="button-row"><button class="button" data-action="kim-start" ${available?'':'disabled'}>Reveal the objects</button></div>`,'Kim’s game');
}
function shuffled(values) {const a=[...values];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
async function startKim() {
  if(exercise?.kind!=='kim'||exercise.phase!=='setup')return;
  const current=exercise,objects=kimObjects();
  if(!current.count||objects.length<current.count){errorInSheet('Choose a pack with enough usable pictures.');return;}
  const candidate=structuredClone(state);candidate.settings.objectCount=current.count;candidate.settings.observationSeconds=current.seconds;candidate.settings.kimImagePackId=current.imagePackId;
  if(!commit(candidate))return;
  current.objects=shuffled(objects).slice(0,current.count);
  if(current.imagePackId){
    current.phase='loading';const controller=new AbortController();activeRequest=controller;
    sheet(`${modeHeading('kim')}<h3>Getting the pictures ready.</h3><p class="lead" role="status">The tray is covered while the images load. Your viewing time has not started.</p>`,'Loading the objects');
    try {await preloadImages(current.objects,controller.signal);} catch(error) {
      if(exercise!==current||activeRequest!==controller)return;
      activeRequest=null;current.phase='setup';renderKimSetup();if(error.name!=='AbortError')errorInSheet(error.message);return;
    }
    if(exercise!==current||activeRequest!==controller)return;activeRequest=null;
  }
  if(exercise!==current)return;
  if(document.hidden){current.phase='ready';sheet(`${modeHeading('kim')}<h3>Your pictures are ready.</h3><button class="button" data-action="kim-observe">Reveal the objects</button>`,'Ready to observe');return;}
  showKimObjects();
}
function showKimObjects() {
  if(exercise?.kind!=='kim'||!['setup','loading','ready'].includes(exercise.phase))return;
  exercise.phase='observe';exercise.observedAt=Date.now();exercise.deadline=exercise.observedAt+exercise.seconds*1000;
  sheet(`${modeHeading('kim','Look closely. Make a few connections.')}<div class="exercise-heading"><h3>Take it all in.</h3><span class="timer-number" id="kim-clock" aria-label="Seconds remaining">${exercise.seconds}s</span></div><div class="timer-bar"><span id="kim-timer" style="width:100%"></span></div><div class="object-grid">${exercise.objects.map(o=>`<div class="object-tile ${o.imageUrl?'generated-tile':''}">${o.imageUrl?`<img class="kim-image" src="${esc(o.imageUrl)}" alt="${esc(o.name)}">`:`<span class="emoji" aria-hidden="true">${o.emoji}</span><span class="object-name">${esc(o.name)}</span>`}</div>`).join('')}</div><button class="button secondary wide" data-action="kim-hide">I’m ready to recall</button>`,'Observe the objects');
  interval=setInterval(tickKim,150);
}
function tickKim() {if(exercise?.phase!=='observe')return;const remaining=Math.max(0,exercise.deadline-Date.now());if(!remaining){hideKim();return;}const clock=document.querySelector('#kim-clock');const bar=document.querySelector('#kim-timer');if(clock)clock.textContent=`${Math.ceil(remaining/1000)}s`;if(bar)bar.style.width=`${remaining/(exercise.seconds*1000)*100}%`;}
function hideKim() {
  if(exercise?.kind!=='kim'||exercise.phase!=='observe')return;
  clearInterval(interval);interval=null;exercise.actualSeconds=Math.min(exercise.seconds,Math.max(1,Math.round((Date.now()-exercise.observedAt)/1000)));exercise.phase='recall';exercise.recall='';
  sheet(`${modeHeading('kim','The objects are hidden.')}<div class="hide-symbol" aria-hidden="true">${icon('eye')}</div><h2 style="text-align:center">What stayed with you?</h2><p class="lead" style="text-align:center">Type the objects you remember.<br>Separate each name with a comma or a new line.</p><form id="kim-recall-form"><div class="form-group"><label for="kim-recall">Objects you remember</label><textarea id="kim-recall" class="field" rows="4" placeholder="Write the names here…" autocomplete="off" autocapitalize="none" spellcheck="false" autofocus></textarea><div class="counter-line"><span>No peeking. Take your time.</span><span>${exercise.count} objects</span></div></div><div class="button-row"><button type="submit" class="button">Check my recall</button></div></form>`,'Recall the objects');
}
function submitKim() {
  if(exercise?.phase!=='recall')return;
  const text=document.querySelector('#kim-recall').value;
  const result=scoreRecall(exercise.objects,text);
  const session={id:exercise.id,kind:'kim',at:now().toISOString(),title:'Kim’s game',correct:result.score,total:result.total,objectCount:result.total,observationSeconds:exercise.actualSeconds,recall:text,extras:result.extras,objectIds:exercise.objects.map(o=>o.id),...(exercise.imagePackId?{imagePackId:exercise.imagePackId}:{}),minutes:(Date.now()-exercise.startedAt)/60000};
  const candidate=structuredClone(state);candidate.sessions.push(session);if(!commit(candidate)){errorInSheet('This result could not be saved. Please try again after checking the storage message.');return;}
  exercise.result=result;exercise.phase='result';renderKimResult();
}
function renderKimResult() {
  const r=exercise.result;
  const list=(items,cls='')=>items.map(o=>`<span class="result-tag ${cls}">${o.emoji?`<span aria-hidden="true">${o.emoji}</span> `:''}${esc(o.name || o)}</span>`).join('');
  sheet(`<div class="result-hero"><div class="result-spark" aria-hidden="true">✳</div><h2>${r.score===r.total?'All accounted for.':'A moment, remembered.'}</h2><div class="result-number">${r.score}<small> / ${r.total}</small></div><p>objects recalled · ${exercise.actualSeconds}s viewing</p></div>${r.correct.length?`<div class="mini-label">You remembered</div><div class="result-tags">${list(r.correct)}</div>`:''}${r.missed.length?`<div class="mini-label">A second look</div><div class="result-tags">${list(r.missed,'missed')}</div>`:''}${r.extras.length?`<div class="mini-label">Not matched to the tray</div><div class="result-tags">${list(r.extras,'extra')}</div><p class="field-help" style="margin-bottom:20px">Names are matched exactly, including common aliases. Check spellings before comparing scores.</p>`:''}${endButton()}<p class="result-foot">Saved to your practice history.</p>`,'Kim’s game results');
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&exercise?.phase==='observe')tickKim();});

function renderReview() {
  if(exercise.index>=exercise.queue.length){
    exercise.phase='result';
    sheet(exercise.graded?`<div class="result-hero"><div class="result-spark" aria-hidden="true">✳</div><h2>A little knowledge, kept.</h2><div class="result-number">${exercise.correct}<small> / ${exercise.graded}</small></div><p>answers graded remembered</p></div><p class="feedback-note">Your cards are scheduled. Missed answers return tomorrow; remembered answers get a longer interval.</p><p class="review-note" style="margin-bottom:24px">Each accepted grade was saved as you went. Your answer and any AI feedback are in the session history.</p>${endButton()}`:`<div class="empty">${modeIcon('review')}<h3>All caught up.</h3><p>There are no cards due right now. Come back when they return, or add something new to remember.</p></div>${endButton('Back to practice')}<button class="text-button wide" style="width:100%;margin-top:13px" data-action="add-card">Add a new card</button>`,'Review complete');return;
  }
  const card=state.cards.find(c=>c.id===exercise.queue[exercise.index]);
  if(!card || new Date(card.dueAt).getTime()>Date.now()){exercise.queue.splice(exercise.index,1);exercise.currentCardId=null;renderReview();return;}
  if(exercise.currentCardId!==card.id){exercise.currentCardId=card.id;exercise.cardRevision=cardRevision(card);exercise.userAnswer='';exercise.assessment=null;exercise.isAssessing=false;exercise.reviewWarning='';}
  if(!exercise.cardRevision)exercise.cardRevision=cardRevision(card);
  const result=exercise.assessment,busy=exercise.isAssessing;
  const controls=exercise.revealed?`${exercise.userAnswer?`<div class="compare-label">Your answer</div><div class="passage">${esc(exercise.userAnswer)}</div>`:''}${result?assessmentMarkup(result):''}${result&&result.verdict!=='uncertain'?`<button class="button wide" data-action="review-accept-ai">Use assessment · ${result.verdict==='correct'?'Remembered':'Forgot / partly'}</button><p class="field-help" style="margin:14px 0">Disagree? Choose your own grade below.</p>`:''}<div class="button-row"><button class="button secondary" data-action="review-grade" data-value="false">Forgot / partly</button><button class="button ${result?'secondary':''}" data-action="review-grade" data-value="true">Remembered</button></div><p class="review-note">The grade you accept determines when this card returns.</p>`:`<div class="form-group"><label for="review-answer">Your answer ${aiStatus.text?.configured?'':'(optional)'}</label><textarea id="review-answer" class="field" rows="3" maxlength="15000" placeholder="Try it in your own words…" ${busy?'readonly':''}>${esc(exercise.userAnswer)}</textarea></div>${aiStatus.text?.configured?`<button class="button wide" data-action="review-assess" ${busy?'disabled':''}>${busy?'Assessing your answer…':'Assess with local AI'}</button><p class="field-help" role="status">${busy?'Checking against the reference. Your answer stays here.':`Uses ${esc(aiStatus.text.model)} on your configured local service.`}</p>`:''}<div class="button-row"><button class="button secondary" data-action="review-reveal">${aiStatus.text?.configured?'Reveal and self-check':'Reveal answer'}</button></div>`;
  sheet(`${modeHeading('review','Try an answer before you reveal it.')}<div class="section-line"><span class="small-label">Card ${exercise.index+1} of ${exercise.queue.length}</span><span class="tag">BOX ${card.box} OF 5</span></div><div class="flash-card"><h3>${esc(card.question)}</h3>${exercise.revealed?`<p class="flash-answer">${esc(card.answer)}</p>`:''}</div>${exercise.reviewWarning?`<p class="error-text" role="alert">${esc(exercise.reviewWarning)}</p>`:''}${controls}`,'Review a card');
}
function revealReview() {
  if(exercise?.kind!=='review'||exercise.phase==='result')return;
  exercise.userAnswer=document.querySelector('#review-answer')?.value.trim()??exercise.userAnswer??'';
  cancelRequest();exercise.isAssessing=false;exercise.revealed=true;renderReview();
}
async function assessReview() {
  if(exercise?.kind!=='review'||exercise.revealed||exercise.isAssessing)return;
  const current=exercise,card=state.cards.find(c=>c.id===current.queue[current.index]);if(!card)return;
  current.userAnswer=document.querySelector('#review-answer').value.trim();
  if(!current.userAnswer){errorInSheet('Write an answer first, or reveal the reference and self-check.');return;}
  const revision=cardRevision(card),controller=new AbortController();cancelRequest();activeRequest=controller;current.cardRevision=revision;current.isAssessing=true;current.reviewWarning='';renderReview();
  try {
    const result=await assess('card',{question:card.question,referenceAnswer:card.answer,userAnswer:current.userAnswer},controller.signal);
    if(exercise!==current||activeRequest!==controller)return;
    const latest=state.cards.find(c=>c.id===card.id);
    if(!latest||cardRevision(latest)!==revision){current.reviewWarning='This card changed in another tab. The old assessment was discarded; check the question again.';current.cardRevision=null;}
    else{current.assessment=result;current.revealed=true;}
  } catch(error) {if(exercise!==current||activeRequest!==controller)return;if(error.name!=='AbortError')current.reviewWarning=error.message;}
  if(exercise===current&&activeRequest===controller){activeRequest=null;current.isAssessing=false;renderReview();}
}
function gradeReview(remembered,method='manual') {
  if(exercise?.kind!=='review'||exercise.phase==='result'||!exercise.revealed)return;
  if(method==='ai'&&(!exercise.assessment||exercise.assessment.verdict==='uncertain'||remembered!==(exercise.assessment.verdict==='correct')))return;
  const id=exercise.queue[exercise.index],candidate=structuredClone(state),card=candidate.cards.find(c=>c.id===id);
  if(!card||new Date(card.dueAt).getTime()>Date.now()){exercise.queue.splice(exercise.index,1);exercise.currentCardId=null;exercise.revealed=false;renderReview();toast('This card changed elsewhere. Moving to the next one.');return;}
  if(cardRevision(card)!==exercise.cardRevision){exercise.assessment=null;exercise.revealed=false;exercise.cardRevision=null;exercise.reviewWarning='This card changed elsewhere. Review the updated question before grading.';renderReview();return;}
  candidate.cards=candidate.cards.map(c=>c.id===id?nextCard(c,remembered):c);
  const correct=exercise.correct+(remembered?1:0),total=exercise.graded+1,at=now().toISOString();
  const review={cardId:id,question:card.question,referenceAnswer:card.answer,userAnswer:exercise.userAnswer||'',remembered,method,at,...(exercise.assessment?{assessment:exercise.assessment}:{})};
  const reviews=[...(exercise.reviews||[]),review];
  const event={id:exercise.id,kind:'review',at,title:'Spaced review',correct,total,reviews,minutes:(Date.now()-exercise.startedAt)/60000};
  const previous=candidate.sessions.findIndex(s=>s.id===exercise.id);if(previous>=0)candidate.sessions[previous]=event;else candidate.sessions.push(event);
  if(!commit(candidate)){errorInSheet('The card was not rescheduled because saving failed.');return;}
  exercise.reviews=reviews;exercise.correct=correct;exercise.graded=total;exercise.index++;exercise.revealed=false;exercise.currentCardId=null;renderReview();
}

function savedPassages() { return [...new Map([...state.sessions].reverse().filter(s=>s.kind==='blurt' && s.source).map(s=>[s.source,s])).values()]; }
function renderBlurtSetup() {
  sheet(`${modeHeading('blurt')}<p class="lead">Read a short passage. Hide it, reconstruct it in your own words, then check what you remembered.</p><div class="source-switch" role="group" aria-label="Passage source"><button class="${sourceMode==='sample'?'active':''}" data-action="blurt-source" data-value="sample">Try a sample</button><button class="${sourceMode==='custom'?'active':''}" data-action="blurt-source" data-value="custom">Use my own</button></div><form id="blurt-setup-form">${sourceMode==='sample'?`<div class="form-group"><label for="sample-select">Choose a passage</label><select class="field" id="sample-select"><optgroup label="Samples">${SAMPLE_PASSAGES.map(s=>`<option value="${s.id}" ${s.id===selectedSample?'selected':''}>${esc(s.title)}</option>`).join('')}</optgroup>${savedPassages().length?`<optgroup label="Your past passages">${savedPassages().map(s=>`<option value="saved:${esc(s.id)}">${esc(s.title)}</option>`).join('')}</optgroup>`:''}</select><p class="field-help">Short passages with key points to check afterwards.</p></div>`:`<div class="form-group"><label for="blurt-title">A title for your passage</label><input id="blurt-title" class="field" placeholder="Something I want to remember" maxlength="100" value="${esc(customTitle)}"></div><div class="form-group"><label for="blurt-source-text">Your source text</label><textarea id="blurt-source-text" class="field" rows="5" placeholder="Paste a short paragraph or two…" maxlength="15000" required>${esc(customSource)}</textarea><p class="field-help">The passage and recall are saved in this browser. Choosing AI assessment sends them to your configured local model.</p></div>`}<div class="button-row"><button type="submit" class="button">Read the passage</button></div></form>`,'Prepare a blurt session');
}
function studyBlurt() {
  if(exercise?.kind!=='blurt'||exercise.phase!=='setup')return;
  if(sourceMode==='sample'){
    const selected=document.querySelector('#sample-select').value;
    const previous=selected.startsWith('saved:') ? state.sessions.find(s=>s.id===selected.slice(6)) : null;
    const passage=previous ? {title:previous.title,text:previous.source,points:[]} : SAMPLE_PASSAGES.find(p=>p.id===selected);
    if(!passage){errorInSheet('That passage is no longer available. Choose another one.');return;}exercise.passage={...passage};
  }else{
    const text=document.querySelector('#blurt-source-text').value.trim();if(!text){errorInSheet('Add a passage to practise with.');return;}
    exercise.passage={title:document.querySelector('#blurt-title').value.trim()||'My passage',text,points:[]};
  }
  exercise.phase='study';
  sheet(`${modeHeading('blurt','Read for meaning. Notice how the ideas connect.')}<h3>${esc(exercise.passage.title)}</h3><div class="passage">${esc(exercise.passage.text)}</div><p class="field-help" style="margin-top:15px">Take the time you need. The next step hides this passage.</p><div class="button-row"><button class="button" data-action="blurt-hide">Hide it and recall</button></div>`,'Read your passage');
}
function hideBlurt() {
  if(exercise?.phase!=='study')return;exercise.phase='recall';exercise.recall='';
  sheet(`${modeHeading('blurt','The source is now hidden.')}<h2>Tell it in your own words.</h2><p class="lead">What was the main idea? Which details, examples, and connections can you reconstruct?</p><form id="blurt-recall-form"><div class="form-group"><label for="blurt-recall">What you remember</label><textarea id="blurt-recall" class="field" rows="8" placeholder="Start with whatever comes to mind…" maxlength="15000" autofocus required></textarea><div class="counter-line"><span>Keep going before you check.</span><span id="word-count">0 words</span></div></div><div class="button-row"><button type="submit" class="button">Compare with the source</button></div></form>`,'Recall your passage');
}
function compareBlurt() {
  if(exercise?.phase!=='recall')return;
  const text=document.querySelector('#blurt-recall').value.trim();if(!text)return;
  exercise.recall=text;exercise.phase='compare';exercise.gap='';exercise.checkedPoints=[];exercise.assessment=null;exercise.isAssessing=false;renderBlurtCompare();
}
function captureBlurtNotes() {
  if(exercise?.kind!=='blurt')return;
  const gap=document.querySelector('#blurt-gap');if(gap)exercise.gap=gap.value.trim();
  if(modalRoot.querySelector('.checklist'))exercise.checkedPoints=[...modalRoot.querySelectorAll('input[name="key-point"]:checked')].map(el=>Number(el.value));
}
function renderBlurtCompare() {
  const result=exercise.assessment,busy=exercise.isAssessing;
  sheet(`${modeHeading('blurt','Check the ideas, not the exact wording.')}<h2>Find what stayed. Spot the gaps.</h2><p class="lead">Compare your recall with the source${aiStatus.text?.configured?', or ask your local model to check the ideas.':'.'}</p><div class="compare-label">Your recall</div><div class="passage">${esc(exercise.recall)}</div>${result?assessmentMarkup(result):aiStatus.text?.configured?`<button class="button secondary wide" data-action="blurt-assess" style="margin-top:18px" ${busy?'disabled':''}>${busy?'Assessing your recall…':'Assess with local AI'}</button><p class="field-help" role="status">${busy?'Building a source-based checklist and comparing your answer.':`Uses ${esc(aiStatus.text.model)} on your configured local service.`}</p>`:''}<div class="compare-label">Original source</div><div class="passage">${esc(exercise.passage.text)}</div>${!result&&exercise.passage.points.length?`<div class="form-group"><span class="field-label">Which key points did you include accurately?</span><div class="checklist">${exercise.passage.points.map((p,i)=>`<label class="check-item"><input type="checkbox" name="key-point" value="${i}" ${(exercise.checkedPoints||[]).includes(i)?'checked':''}><span>${esc(p)}</span></label>`).join('')}</div></div>`:!result?`<div class="exercise-help">Check the main idea, important details and connections. Notice any details you added that weren’t in the source.</div>`:''}<div class="form-group"><label for="blurt-gap">One thing to revisit (optional)</label><textarea class="field" id="blurt-gap" rows="2" style="min-height:85px" placeholder="A detail I missed, or a question for later…" maxlength="3000">${esc(exercise.gap||'')}</textarea></div>${exercise.aiError?`<p class="error-text" role="alert">${esc(exercise.aiError)}</p>`:''}<div class="button-row"><button class="button" data-action="blurt-save">${result?'Save assessment':'Save my self-check'}</button></div>${result?'<button class="text-button" data-action="blurt-manual" style="margin-top:16px">Use my own check instead</button>':''}`,'Check your recall');
}
async function assessBlurt() {
  if(exercise?.kind!=='blurt'||exercise.phase!=='compare'||exercise.isAssessing)return;
  captureBlurtNotes();const current=exercise,controller=new AbortController();cancelRequest();activeRequest=controller;current.isAssessing=true;current.aiError='';renderBlurtCompare();
  try {
    const result=await assess('blurt',{source:current.passage.text,userAnswer:current.recall},controller.signal);
    if(exercise!==current||activeRequest!==controller)return;
    captureBlurtNotes();current.assessment=result;
    if(!current.gap)current.gap=result.points.filter(p=>p.status!=='present').map(p=>p.point).join('\n').slice(0,3000);
  } catch(error) {if(exercise!==current||activeRequest!==controller)return;captureBlurtNotes();if(error.name!=='AbortError')current.aiError=error.message;}
  if(exercise===current&&activeRequest===controller){activeRequest=null;current.isAssessing=false;renderBlurtCompare();}
}
function saveBlurt() {
  if(exercise?.kind!=='blurt'||exercise.phase!=='compare')return;
  captureBlurtNotes();cancelRequest();exercise.isAssessing=false;
  const checked=(exercise.checkedPoints||[]).map(i=>exercise.passage.points[i]);
  const session={id:exercise.id,kind:'blurt',at:now().toISOString(),title:exercise.passage.title,source:exercise.passage.text,recall:exercise.recall,keyPoints:checked,note:exercise.gap,assessmentMethod:exercise.assessment?'ai':'manual',...(exercise.assessment?{assessment:exercise.assessment}:{}),minutes:(Date.now()-exercise.startedAt)/60000};
  const candidate=structuredClone(state);candidate.sessions.push(session);if(!commit(candidate)){renderBlurtCompare();errorInSheet('Your recall could not be saved. It is still shown here.');return;}
  exercise.phase='result';renderBlurtResult();
}
function renderBlurtResult() {
  sheet(`<div class="result-hero"><div class="result-spark" aria-hidden="true">✳</div><h2>From familiar to remembered.</h2><p style="max-width:340px;margin:15px auto 0;line-height:1.8">You retrieved, checked, and found something to revisit. Your passage and recall are saved.</p></div>${exercise.assessment?assessmentMarkup(exercise.assessment):''}${exercise.gap?`<div class="feedback-note"><strong>Your next question</strong><p style="margin-top:7px">${esc(exercise.gap)}</p></div><button class="button secondary wide" style="margin:22px 0 12px" data-action="gap-card">Make a card from this gap</button>`:''}<div style="margin-top:22px">${endButton()}</div><p class="result-foot">Try recalling this passage again tomorrow before reopening it.</p>`,'Blurt session complete');
}

function openCardEditor(id=null,question='',answer='') {
  editingCard=true;editorId=id;const card=id?state.cards.find(c=>c.id===id):null;
  sheet(`<h2>${card?'Edit a card.':'A small thing to remember.'}</h2><p class="lead">Use one clear question and an answer you can check.</p><form id="card-form"><div class="form-group"><label for="card-question">Question</label><textarea id="card-question" class="field" rows="2" style="min-height:85px" placeholder="What do I want to remember?" maxlength="1000" required autofocus>${esc(card?.question || question)}</textarea></div><div class="form-group"><label for="card-answer">Answer</label><textarea id="card-answer" class="field" rows="4" placeholder="A clear, useful answer…" maxlength="8000" required>${esc(card?.answer || answer)}</textarea></div><p class="field-help">${card?'Editing resets the card to box 1, ready for a fresh review.':'New cards start in box 1, ready to review.'}</p><div class="button-row"><button type="submit" class="button">${card?'Save changes':'Save card'}</button></div></form>${card?'<div class="form-footer"><span></span><button class="text-button danger" data-action="delete-card-prompt">Delete card</button></div>':''}`,'Card editor');
}
function saveCard() {
  const question=document.querySelector('#card-question').value.trim(),answer=document.querySelector('#card-answer').value.trim();if(!question||!answer){errorInSheet('Add both a question and an answer.');return;}
  const candidate=structuredClone(state),iso=now().toISOString();
  if(editorId){candidate.cards=candidate.cards.map(c=>c.id===editorId?{...c,question,answer,box:1,dueAt:iso}:c);}else candidate.cards.unshift({id:uid(),question,answer,box:1,dueAt:iso,createdAt:iso,reviewCount:0});
  if(!commit(candidate)){errorInSheet('The card could not be saved. Your text is still here.');return;}
  editorId=null;editingCard=false;
  if(exercise?.kind==='review' && exercise.phase==='result'){openMode('review',exercise.daily,exercise.dailyStep);toast('Card added, ready for review.');return;}
  if(exercise?.kind==='blurt'&&exercise.phase==='result'){renderBlurtResult();toast('Card added, ready for review.');}else{closeModal();toast('Card saved, ready for review.');}
}

function sessionDetail(id) {
  const s=state.sessions.find(item=>item.id===id);if(!s)return;exercise=null;
  const body=s.kind==='blurt'?`<div class="compare-label">Your recall</div><div class="passage">${esc(s.recall)}</div><div class="compare-label">Original source</div><div class="passage">${esc(s.source)}</div>${s.assessment?assessmentMarkup(s.assessment):''}${s.note?`<div class="feedback-note"><strong>To revisit</strong><p>${esc(s.note)}</p></div>`:''}<div class="button-row"><button class="button secondary" data-action="reuse-passage" data-id="${esc(s.id)}">Practise this passage again</button></div>`:s.kind==='kim'?`<div class="result-hero"><div class="result-number">${s.correct}<small> / ${s.total}</small></div><p>objects recalled · ${Math.round(s.observationSeconds)}s viewing</p></div><div class="compare-label">Your answer</div><div class="passage">${esc(s.recall)||'No objects entered.'}</div><p class="field-help">${s.objectCount} objects. This result measures immediate recall.</p>`:`<div class="result-hero"><div class="result-number">${s.correct}<small> / ${s.total}</small></div><p>answers graded remembered</p></div>${(s.reviews||[]).map(r=>`<details class="review-history"><summary>${esc(r.question)}<span class="tag">${r.remembered?'REMEMBERED':'REVISIT'} · ${r.method==='ai'?'AI':'SELF'}</span></summary><div class="compare-label">Your answer</div><div class="passage">${esc(r.userAnswer)||'No typed answer.'}</div><div class="compare-label">Reference</div><div class="passage">${esc(r.referenceAnswer)}</div>${r.assessment?assessmentMarkup(r.assessment):''}</details>`).join('')}`;
  sheet(`<h2>${esc(s.title)}</h2><p class="lead">${esc(new Date(s.at).toLocaleString())}</p>${body}`,'Practice details');
}
function reusePassage(id) {
  const s=state.sessions.find(item=>item.id===id);if(!s?.source)return;
  exercise={kind:'blurt',phase:'study',daily:false,dailyStep:0,startedAt:Date.now(),id:uid(),passage:{title:s.title,text:s.source,points:[]}};
  sheet(`${modeHeading('blurt','Revisit something you have practised.')}<h2>Try recalling it first.</h2><p class="lead">${esc(s.title)}</p><p class="exercise-help">The source stays hidden for this attempt. Reconstruct what you remember, then compare it with the original.</p><div class="button-row"><button class="button" data-action="blurt-hide">Recall without rereading</button></div>`,'Revisit a passage');
}

function about() {
  cancelRequest();aiPanelOpen=false;exercise=null;
  sheet(`<div class="about-brand"><img src="./icon.svg" width="48" height="48" alt=""><h2>recall.</h2></div><div class="about-copy"><p>A small daily practice in noticing, retrieving, and revisiting the things you want to remember.</p><h3>Three practices, honest feedback.</h3><p>Kim’s game checks which objects you recalled. Spaced review and blurt sessions can use a self-check or a local AI assessment. You can inspect the feedback and override card grades. Scores describe each activity; they don’t establish a general improvement in memory.</p><h3>Your data</h3><p>Recall keeps cards, passages, and practice history in this browser on this device. Optional AI assessment sends the selected source and answer to this Recall server and its configured local model. Generated image packs are saved on the server. There’s no account sync. Clearing browser data can remove it, so export a copy if you want to keep your work.</p><button class="button secondary wide" data-action="export">${icon('download')} Export my data</button><button class="button secondary wide" style="margin-top:12px" data-action="local-ai">Set up local AI</button><h3>Built around established methods</h3><ul><li><a href="https://www.scouts.org.uk/activities/play-kims-game/" target="_blank" rel="noopener">Kim’s game: observation and recall</a></li><li><a href="https://www.psychologicalscience.org/journals/psychological-science/j.1467-9280.2006.01693.x/" target="_blank" rel="noopener">Retrieval practice and later retention</a></li><li><a href="https://pubmed.ncbi.nlm.nih.gov/19076480/" target="_blank" rel="noopener">Spacing practice over time</a></li></ul><h3>Make it useful to you</h3><p>Add your own questions and passages. A little practice with things you care about makes each session more useful.</p></div>`,'About Recall');
}
function exportData() {const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`recall-backup-${localDateKey()}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);toast('Your practice data has been exported.');}

document.addEventListener('click',event=>{
  const target=event.target.closest('[data-action]');if(!target||target.disabled)return;
  const {action,value,kind,id}=target.dataset;
  switch(action){
    case 'about':about();break;
    case 'local-ai':localAI();break;
    case 'refresh-ai':refreshAI();break;
    case 'generate-pack':generatePack();break;
    case 'toggle-image':toggleImage(id);break;
    case 'daily':openMode('kim',true,0);break;
    case 'open-mode':openMode(kind);break;
    case 'close-modal':closeModal();break;
    case 'exercise-next':nextDailyOrClose();break;
    case 'kim-count':exercise.count=Number(value);renderKimSetup();break;
    case 'kim-time':exercise.seconds=Number(value);renderKimSetup();break;
    case 'kim-start':startKim();break;
    case 'kim-observe':showKimObjects();break;
    case 'kim-hide':hideKim();break;
    case 'review-reveal':revealReview();break;
    case 'review-assess':assessReview();break;
    case 'review-accept-ai':gradeReview(exercise?.assessment?.verdict==='correct','ai');break;
    case 'review-grade':gradeReview(value==='true');break;
    case 'blurt-source':customSource=document.querySelector('#blurt-source-text')?.value||customSource;customTitle=document.querySelector('#blurt-title')?.value||customTitle;selectedSample=document.querySelector('#sample-select')?.value||selectedSample;sourceMode=value;renderBlurtSetup();break;
    case 'blurt-hide':hideBlurt();break;
    case 'blurt-save':saveBlurt();break;
    case 'blurt-assess':assessBlurt();break;
    case 'blurt-manual':if(exercise?.kind==='blurt'&&exercise.phase==='compare'){captureBlurtNotes();exercise.assessment=null;renderBlurtCompare();}break;
    case 'add-card':openCardEditor();break;
    case 'gap-card':openCardEditor(null,exercise.gap);break;
    case 'edit-card':openCardEditor(id);break;
    case 'filter':filter=value;render();break;
    case 'session-detail':sessionDetail(id);break;
    case 'reuse-passage':reusePassage(id);break;
    case 'export':exportData();break;
    case 'delete-card-prompt':sheet(`<h2>Delete this card?</h2><p class="lead">This removes the card and its review schedule. Your practice history will stay.</p><div class="button-row"><button class="button secondary" data-action="delete-cancel">Keep card</button><button class="button danger" data-action="delete-confirm">Delete card</button></div>`,'Delete card');break;
    case 'delete-cancel':openCardEditor(editorId);break;
    case 'delete-confirm':{const next=structuredClone(state);next.cards=next.cards.filter(c=>c.id!==editorId);if(commit(next)){editingCard=false;closeModal();toast('Card deleted.');}break;}
  }
});
document.addEventListener('submit',event=>{if(!['kim-recall-form','blurt-setup-form','blurt-recall-form','card-form'].includes(event.target.id))return;event.preventDefault();({ 'kim-recall-form':submitKim,'blurt-setup-form':studyBlurt,'blurt-recall-form':compareBlurt,'card-form':saveCard }[event.target.id])();});
document.addEventListener('input',event=>{if(event.target.id==='blurt-recall'){const count=event.target.value.trim().split(/\s+/).filter(Boolean).length;document.querySelector('#word-count').textContent=`${count} ${count===1?'word':'words'}`;}if(event.target.id==='review-answer'&&exercise?.kind==='review')exercise.userAnswer=event.target.value;});
document.addEventListener('change',event=>{if(event.target.id==='kim-pack'&&exercise?.kind==='kim'&&exercise.phase==='setup'){exercise.imagePackId=event.target.value;renderKimSetup();}if(event.target.id==='pack-size')generationCount=Number(event.target.value);});
document.addEventListener('keydown',event=>{
  if(!modalRoot.innerHTML)return;
  if(event.key==='Escape'){closeModal();return;}
  if(event.key!=='Tab')return;
  const focusable=[...modalRoot.querySelectorAll('button,a[href],input,textarea,select,summary,[tabindex="0"]')].filter(el=>!el.disabled&&!el.hidden&&el.getClientRects().length);
  const first=focusable[0],last=focusable.at(-1);
  if(event.shiftKey&&(document.activeElement===first||!modalRoot.contains(document.activeElement))){event.preventDefault();last?.focus();}
  else if(!event.shiftKey&&(document.activeElement===last||!modalRoot.contains(document.activeElement))){event.preventDefault();first?.focus();}
});
window.addEventListener('storage',event=>{if(event.key===STORAGE_KEY){const refreshed=loadState();if(refreshed.error)showStorageError(refreshed.error);else{state=refreshed.state;if(!modalRoot.innerHTML)render();else if(exercise?.kind==='review'&&exercise.phase!=='result'){const card=state.cards.find(c=>c.id===exercise.currentCardId);if(!card||cardRevision(card)!==exercise.cardRevision){cancelRequest();exercise.isAssessing=false;exercise.assessment=null;exercise.revealed=false;exercise.cardRevision=null;exercise.reviewWarning='This card changed in another tab. Check the question before grading.';renderReview();}}}}});
render();
refreshAI();
