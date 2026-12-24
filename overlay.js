// 配信オーバーレイ（縦配信向け）
//   URLの後ろに付けられる設定:
//     ?top=15.5          上のかたまりの位置（画面の高さの%）。TikTokの表示とかぶるときに調整
//     ?width=76          横幅（画面の幅の%）。小さくすると真ん中に寄る
//     ?noticeTop=59      下の告知の位置（画面の高さの%）
//     ?scale=0.9         全体の大きさ
//     ?hide=feed,banner  隠す部品（bar / bar2 / panels / poll / feed / notice / reel / banner / final）
//     ?demo=reel         見た目の確認用にチャレンジを1回回す（&n=3 で3回、&kind=tempo&b=4 で結果を指定）
//     ?app=http://127.0.0.1:3939   つなぐアプリの場所（Web に置いたときの初期値はこれ）
//
// この画面は Web（https://〜）に置いても使える。そのときは、同じPCで動いている
// キー・サバイバルのアプリ（127.0.0.1:3939）につないで、ギフトやキーの情報を受け取る。
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtKey = (k) => (k > 0 ? `+${k}` : k < 0 ? String(k) : '±0');
const PHASE = { idle: '準備中', singing: '歌唱中', voting: '投票中', result: '結果', finished: '決着' };
const TEAM = { obstruct: 'o', rescue: 'r', neutral: 'n' };

const params = new URLSearchParams(location.search);
const root = document.documentElement.style;
if (params.get('scale')) root.setProperty('--s', params.get('scale'));
if (params.get('top')) root.setProperty('--top', params.get('top') + 'vh');
if (params.get('width')) root.setProperty('--w', params.get('width'));
if (params.get('noticeTop')) root.setProperty('--notice-top', params.get('noticeTop') + 'vh');
const hide = (params.get('hide') || '').split(',').map((s) => s.trim()).filter(Boolean);
for (const h of hide) { const el = $(h); if (el) el.style.display = 'none'; }

// 管理画面で決めた位置（上のかたまり・下の告知）を使う。URL に ?top= などがあればそちらを優先
function applyLayout() {
  const L = cfg?.layout;
  if (!L) return;
  if (!params.get('top') && Number.isFinite(L.top)) root.setProperty('--top', L.top + 'vh');
  if (!params.get('noticeTop') && Number.isFinite(L.noticeTop)) root.setProperty('--notice-top', L.noticeTop + 'vh');
}

// つなぐアプリの場所。アプリ自身から開いたとき（localhost）はそのまま、Web から開いたときは 127.0.0.1:3939
const servedByApp = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && location.protocol === 'http:';
const APP = (params.get('app') || (servedByApp ? '' : 'http://127.0.0.1:3939')).replace(/\/$/, '');
const WS_URL = APP ? APP.replace(/^http/, 'ws') + '/ws' : `ws://${location.host}/ws`;
const giftImg = (file) => `${APP}/gifts/${encodeURIComponent(file)}`;

let cfg = null;
let st = null;
let lastKey = null;
let lastSpeed = null;
let lastScore = null;
let finalPending = false;
let bootId = null;

// アプリにつながっていないときは、画面のすみに小さく知らせる（配信中はつながっていれば出ない）
let offlineTimer = null;
function showOffline(on) {
  if (!on) {
    clearTimeout(offlineTimer);
    offlineTimer = null;
    $('offline').classList.add('hidden');
    document.body.classList.remove('offline');
    return;
  }
  // つなぎ直しを何度くり返しても、最初に切れてから3秒たったら出す
  if (offlineTimer || document.body.classList.contains('offline')) return;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    $('offline').classList.remove('hidden');
    document.body.classList.add('offline');
  }, 3000);
}

function connect() {
  let ws;
  try { ws = new WebSocket(WS_URL); } catch { showOffline(true); setTimeout(connect, 3000); return; }
  ws.onopen = () => showOffline(false);
  ws.onclose = () => { showOffline(true); setTimeout(connect, 1500); };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    // アプリが起動し直されたら、配信画面も新しいものに読み直す（LIVE Studio 側で更新しなくてよい）
    if (msg.type === 'hello') {
      if (bootId && msg.bootId !== bootId) location.reload();
      bootId = msg.bootId;
    }
    if (msg.type === 'config') { cfg = msg.config; applyLayout(); renderBar(); render(); }
    if (msg.type === 'state') { st = msg.state; render(); }
    if (msg.type === 'event') onEvent(msg.event);
  };
}

// ---------- ギフト一覧 ----------
function shortLabel(g) {
  const n = Math.abs(g.value);
  switch (g.effect) {
    case 'key': return g.value > 0 ? `キー↑${n > 1 ? n : ''}` : `キー↓${n > 1 ? n : ''}`;
    case 'keyReset': return '原曲キー';
    case 'speed': return g.value > 0 ? '速く' : '遅く';
    case 'reel': return 'チャレンジ';
    case 'pointStreamer': return `${sName()}+${Math.max(1, g.value)}`;
    case 'pointViewers': return `視聴者+${Math.max(1, g.value)}`;
    default: return '';
  }
}
const teamOf = (v) => (v > 0 ? 'o' : 'r'); // キーが上がる＝妨害、下がる＝救助
// 「配信者」の代わりに出す名前
const sName = () => cfg?.streamerName || '月宵ユト';

function renderBar() {
  if (!cfg) return;
  const cells = [];
  if (cfg.likes?.enabled) {
    cells.push(`<div class="cell like" id="cellLikes"><div class="emo">❤<span class="n" id="needLikes">${cfg.likes.perStep}</span></div>
      <div class="cl ${teamOf(cfg.likes.value)}">キー${cfg.likes.value > 0 ? '↑' : '↓'}</div><div class="prog"><i id="progLikes"></i></div></div>`);
  }
  if (cfg.comments?.enabled && cfg.comments.emoji) {
    const mark = cfg.comments.emoji.split(/[,、]/)[0].trim();
    cells.push(`<div class="cell moon" id="cellCmts"><div class="emo">${esc(mark)}<span class="n">${cfg.comments.perStep}</span></div>
      <div class="cl ${teamOf(cfg.comments.value)}">キー${cfg.comments.value > 0 ? '↑' : '↓'}</div><div class="prog"><i id="progCmts"></i></div></div>`);
  }
  // 得点ギフト（月宵ユト+1・視聴者+1）は2段目、それ以外は1段目
  const isPoint = (g) => g.effect === 'pointStreamer' || g.effect === 'pointViewers';
  const giftCell = (g) => {
    const ic = g.image ? `<img class="ic" src="${giftImg(g.image)}" alt="">` : `<div class="emo">🎁</div>`;
    return `<div class="cell">${ic}<div class="cl ${TEAM[g.team] || 'o'}">${esc(shortLabel(g))}</div></div>`;
  };
  for (const g of cfg.gifts) if (!isPoint(g)) cells.push(giftCell(g));
  const cells2 = cfg.gifts.filter(isPoint).map(giftCell);
  $('bar').innerHTML = cells.join('');
  $('bar2').innerHTML = cells2.join('');
  // 1段目が7マスより多いときは、文字と画像を自動で小さくして1列に収める
  const k = Math.min(1, 7 / Math.max(1, cells.length));
  $('bar').style.setProperty('--k', k.toFixed(3));
  $('bar2').style.setProperty('--k', k.toFixed(3));
  $('bar2').style.setProperty('--n2', cells2.length);
  $('bar2').style.width = cells2.length ? `calc(var(--u) * var(--w, 76) / ${Math.max(7, cells.length)} * ${cells2.length})` : '';
  document.querySelectorAll('.nmS').forEach((el) => (el.textContent = sName()));

  // 下の方の告知。1行目と2行目で色を変え、罰ゲームの名前を目立たせる
  const n = $('notice');
  if (cfg.notice && !hide.includes('notice')) {
    const lines = cfg.notice.split('\n');
    const hl = (s) => (cfg.penalty ? esc(s).split(esc(cfg.penalty)).join(`<span class="hl">${esc(cfg.penalty)}</span>`) : esc(s));
    n.innerHTML = lines.map((l, i) => `<div class="${i === 0 && lines.length > 1 ? 'l1' : 'l2'}">${hl(l)}</div>`).join('');
    n.dataset.on = '1';
  } else n.dataset.on = '';
  $('pollNeed').textContent = cfg.successThreshold;
  $('pollLine').style.left = cfg.successThreshold + '%';
}

// ---------- 常時表示 ----------
function render() {
  if (!st) return;
  // 告知は決着画面が出ている間は隠す
  $('notice').classList.toggle('hidden', !($('notice').dataset.on && st.phase !== 'finished'));
  $('roundLabel').textContent = st.round ? `R${st.round}` : 'R-';
  const ph = $('phaseLabel');
  ph.textContent = PHASE[st.phase] || '';
  ph.className = 'phase ' + st.phase;

  // キー（実際に変わった値を表示）
  const k = st.key.applied;
  const kv = $('keyValue');
  kv.textContent = fmtKey(k);
  kv.className = 'sval ' + (k > 0 ? 'plus' : k < 0 ? 'minus' : '');
  if (lastKey !== null && lastKey !== k) bump(kv, Math.abs(k - lastKey) >= 3 ? 'shake' : 'pop');
  lastKey = k;

  // 速度
  const sp = st.speed;
  const sv = $('speedValue');
  sv.innerHTML = `${sp.percent}<small>%</small>`;
  sv.className = 'sval ' + (sp.applied > 0 ? 'plus' : sp.applied < 0 ? 'minus' : '');
  if (lastSpeed !== null && lastSpeed !== sp.applied) bump(sv, 'pop');
  lastSpeed = sp.applied;

  // いいね・コメントの進み具合
  const pl = $('progLikes');
  if (pl) {
    pl.style.width = Math.min(100, (st.counters.likes.progress / st.counters.likes.perStep) * 100) + '%';
    $('needLikes').textContent = st.counters.likes.perStep; // 次のキーまでに必要な数（キーが高いと増える）
  }
  const pc = $('progCmts');
  if (pc) pc.style.width = (st.counters.comments.progress / st.counters.comments.perStep) * 100 + '%';

  // 投票
  const pb = $('poll');
  if (st.phase === 'voting' || (st.poll && st.poll.active)) {
    pb.classList.remove('hidden');
    const [s, f] = pickVotes(st.poll);
    $('pollSN').textContent = s;
    $('pollFN').textContent = f;
    $('pollS').style.width = (s + f ? (s / (s + f)) * 100 : 0) + '%';
  } else pb.classList.add('hidden');

  // スコア
  $('scoreS').textContent = st.score.streamer;
  $('scoreV').textContent = st.score.viewers;
  if (lastScore) {
    if (st.score.streamer > lastScore.streamer) bump($('scoreS'), 'pop');
    if (st.score.viewers > lastScore.viewers) bump($('scoreV'), 'pop');
  }
  lastScore = { ...st.score };

  // 決着の表示（リロードしても出たままにする）
  if (st.phase === 'finished' && st.winner) { if (!finalPending) showFinal(st.winner, st.totalMvp, false); }
  else { finalPending = false; $('final').classList.add('hidden'); }
}

function pickVotes(poll) {
  if (!poll || !poll.options) return [0, 0];
  const o = poll.options;
  const s = o.find((x) => /成功/.test(x.label)) || o[0];
  const f = o.find((x) => x !== s && /失敗/.test(x.label)) || o.find((x) => x !== s);
  return [s?.votes || 0, f?.votes || 0];
}

function bump(el, cls) {
  if (!el) return;
  el.classList.remove('pop', 'shake', 'hit');
  void el.offsetWidth;
  el.classList.add(cls);
}

// ---------- イベント演出 ----------
function onEvent(ev) {
  switch (ev.type) {
    case 'gift': if (ev.mapped) gift(ev); break;
    case 'milestone': milestone(ev); break;
    case 'points': points(ev); break;
    case 'reelResult': reelLimit(ev); break;
    case 'roundStart': showBanner({ b1: `ROUND ${ev.round}`, b2: ev.song ? `♪ ${esc(ev.song)}` : 'スタート！', ms: 2200 }); break;
    case 'singingEnd': showBanner({ b1: '歌い終わり！', b2: '投票してね 🗳', b3: `成功票${cfg?.successThreshold ?? 70}%以上で${esc(sName())}の勝ち`, ms: 3500 }); break;
    case 'result': resultBanner(ev); break;
    case 'finished':
      // 「結果発表」ボタンが押されたら、少しためてから大きく出す
      finalPending = true;
      setTimeout(() => { if (!finalPending) return; finalPending = false; if (st?.phase === 'finished') showFinal(ev.winner, ev.mvp, true); }, 800);
      break;
    case 'reset': case 'undo': $('final').classList.add('hidden'); clearBanners(); break;
  }
}

function effectText(ev) {
  if (!ev.active) return '<span class="sm">（歌唱中だけ有効）</span>';
  switch (ev.effect) {
    case 'speed': {
      if (!ev.speedMoved) return `<span class="sm">${ev.value > 0 ? '最速' : '最遅'}なのでそのまま</span>`;
      const pct = (st?.speed.targetPercent) ?? '';
      return `${ev.speedMoved > 0 ? '速く' : '遅く'}！${pct ? ` → ${pct}%` : ''}`;
    }
    case 'reel': return `チャレンジ${ev.spins?.length > 1 ? ` ×${ev.spins.length}` : ''}！`;
    case 'keyReset': return '原曲キーに！';
    case 'pointStreamer': return `${esc(sName())}+${ev.points}点`;
    case 'pointViewers': return `視聴者+${ev.points}点`;
    default:
      if (ev.moved === 0) return `<span class="sm">${ev.value > 0 ? '上限' : '下限'}なのでそのまま</span>`;
      return `キー${fmtKey(ev.moved)}`;
  }
}

function gift(ev) {
  const img = ev.image ? `<img src="${giftImg(ev.image)}" alt="">` : '';
  addToast(`toast ${ev.team}${ev.first ? ' first' : ''}`,
    `${img}<span class="nm">${ev.first ? '🎉 ' : ''}${esc(ev.nickname)}</span><span>${ev.count > 1 ? '×' + ev.count : ''}</span><span class="eff">${effectText(ev)}</span>`,
    ev.first ? 7000 : 4500);
  if (ev.active && ev.effect === 'reel') reelBanner(ev);
  if (ev.first && ev.effect !== 'reel' && !ev.points) {
    const team = ev.team === 'rescue' ? '😇 救助チームに参戦！' : ev.team === 'obstruct' ? '😈 妨害チームに参戦！' : '';
    showBanner({ cls: 'first', b1: '🎉 初ギフトありがとう！', b2: `${esc(ev.nickname)} さん`, b3: team, ms: 3000 });
  }
}

function addToast(cls, html, ms) {
  if (hide.includes('feed')) return;
  const div = document.createElement('div');
  div.className = cls;
  div.innerHTML = html;
  const feed = $('feed');
  feed.prepend(div);
  while (feed.children.length > 3) feed.lastChild.remove();
  setTimeout(() => { div.classList.add('out'); setTimeout(() => div.remove(), 500); }, ms);
}

// ---- チャレンジ（2段階のルーレット） ----
// 左の枠で「キー」か「テンポ」が決まり、そのあと右の枠で数字が決まる。
// 結果はアプリが決めていて、右が止まる瞬間にアプリがキー・速度を動かす
const REEL_DEFAULT = {
  kinds: ['key', 'tempo'],
  key: [-2, -1, 0, 1, 2],
  tempo: [-10, -5, 0, 5, 10],
  kindMs: 1600,
  secondAt: 2000,
  stopMs: 4200,
  showMs: 6400,
};
const reelCfg = () => (cfg?.reel?.kinds ? cfg.reel : REEL_DEFAULT);
const KIND_NAME = { key: 'キー', tempo: 'テンポ' };
const reelNum = (kind, v) => `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v)}${kind === 'tempo' ? '%' : ''}`;
const reelColor = (v) => (v > 0 ? 'r' : v < 0 ? 'b' : 'g');

// アプリが決めた順番・時刻どおりに1回ずつ回す
function reelBanner(ev) {
  if (hide.includes('reel')) return;
  (ev.spins || []).forEach((spin, i) => setTimeout(() => playReel(ev, spin, i, ev.spins.length), spin.startIn));
}

// cells（[文字, 色]の並び）を win の中で縦に流し、index 番目で止める
function runStrip(win, cells, index, loops, ms) {
  let h = '';
  for (let k = 0; k < loops + 2; k++) for (const [t, c] of cells) h += `<div class="sym ${c} len${t.length}">${esc(t)}</div>`;
  win.innerHTML = `<div class="strip">${h}</div>`;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const s = win.firstElementChild;
    if (!s?.firstElementChild) return;
    // 出てくるときの拡大アニメーションに影響されない、本来の1マスの高さ（小数まで正確に）
    const size = parseFloat(getComputedStyle(s.firstElementChild).height);
    s.style.transition = `transform ${ms / 1000}s cubic-bezier(.15, .7, .2, 1)`;
    s.style.transform = `translateY(${-(loops * cells.length + index) * size}px)`;
  }));
}

let reelHideTimer = null;
function playReel(ev, spin, i, n) {
  const R = reelCfg();
  const el = $('reel');
  clearTimeout(reelHideTimer);
  document.body.classList.add('reeling');
  const img = ev.image ? `<img class="dimg" src="${giftImg(ev.image)}" alt="">` : '';
  el.className = '';
  el.innerHTML = `
    <div class="dhead">${img}<span>${esc(ev.label || 'ローザ')} <b>${esc(ev.nickname)}</b> さんのチャレンジ${n > 1 ? `（${i + 1}/${n}）` : ''}</span></div>
    <div class="machine">
      <div class="win" id="reelL"></div>
      <div class="win" id="reelR"><div class="sym wait">？</div></div>
    </div>
    <div class="dres"><span class="miss">キー？ テンポ？</span></div>`;
  const setRes = (html, pop) => {
    const res = el.querySelector('.dres');
    res.innerHTML = html;
    res.classList.remove('pop');
    void res.offsetWidth;
    if (pop) res.classList.add('pop');
  };
  // 1つ目：キーかテンポか
  runStrip($('reelL'), R.kinds.map((k) => [KIND_NAME[k], 'k-' + k]), R.kinds.indexOf(spin.kind), 10, R.kindMs - 60);
  setTimeout(() => {
    $('reelL').classList.add('hit');
    setRes(`<span class="kind">${KIND_NAME[spin.kind]}！</span>`, true);
  }, R.kindMs);
  // 2つ目：決まった方の数字
  setTimeout(() => {
    runStrip($('reelR'), R[spin.kind].map((v) => [reelNum(spin.kind, v), reelColor(v)]), spin.b, 6, R.stopMs - R.secondAt - 60);
  }, R.secondAt);
  // 結果（アプリ側も同じ瞬間にキー・速度を動かす）
  setTimeout(() => {
    $('reelR').classList.add('hit');
    const v = spin.value;
    if (v) setRes(`<span class="${v > 0 ? 'up' : 'down'}">${KIND_NAME[spin.kind]} ${reelNum(spin.kind, v)}！</span>`, true);
    else setRes(`<span class="miss">${KIND_NAME[spin.kind]}はそのまま</span>`, true);
  }, R.stopMs);
  // 次のチャレンジが続かなければ消す
  reelHideTimer = setTimeout(() => {
    el.classList.add('out');
    reelHideTimer = setTimeout(() => { el.classList.add('hidden'); document.body.classList.remove('reeling'); }, 450);
  }, R.showMs - 450);
}

// 上限・下限にぶつかって、出た数字どおりに動けなかったときだけ、ひと言そえる
function reelLimit(ev) {
  if (ev.moved === ev.value || hide.includes('reel')) return;
  setTimeout(() => {
    const res = $('reel').querySelector('.dres');
    if (res) res.insertAdjacentHTML('beforeend', `<div class="limit">${ev.value > 0 ? '上限' : '下限'}なので${ev.moved ? reelNum(ev.kind, ev.moved) + 'だけ' : 'そのまま'}</div>`);
  }, 250);
}

function points(ev) {
  const img = ev.image ? `<img src="${giftImg(ev.image)}" alt="">` : '';
  const who = ev.side === 'streamer' ? esc(sName()) : '視聴者';
  showBanner({
    cls: ev.side === 'streamer' ? 'pstreamer' : 'pviewers',
    html: `${img}<div class="b1">${who} +${ev.n}点！</div><div class="b2">${esc(ev.nickname)} さんの${esc(ev.label)}</div>
      <div class="b3"><span style="color:var(--streamer)">${ev.score.streamer}</span> - <span style="color:var(--viewers)">${ev.score.viewers}</span></div>`,
    ms: 3800,
  });
  confetti(50, ev.side === 'streamer' ? ['#36b3ff', '#9ad6ff', '#fff'] : ['#ff4d6a', '#ff9aab', '#fff']);
}

function milestone(ev) {
  const mark = ev.kind === 'likes' ? '❤' : esc((ev.emoji || '').split(/[,、]/)[0]);
  const what = `${mark} ${ev.amount ?? ev.perStep * ev.steps}${ev.kind === 'likes' ? 'いいね' : 'コメント'}`;
  const eff = ev.moved ? `キー${fmtKey(ev.moved)}！` : `${ev.value > 0 ? '上限' : '下限'}なのでそのまま`;
  bump($(ev.kind === 'likes' ? 'cellLikes' : 'cellCmts'), 'hit');
  addToast('toast milestone', `<span>${what}達成！</span><span class="eff">${eff}</span>`, 5000);
  showBanner({ cls: 'milestone', b1: `${what}達成！`, b2: eff, b3: ev.nickname ? `ラストは ${esc(ev.nickname)} さん` : '', ms: 2600 });
}

function resultBanner(ev) {
  const votes = ev.rate != null ? `成功 ${ev.success}票 ／ 失敗 ${ev.fail}票（${ev.rate.toFixed(0)}%）` : ev.source === 'giveup' ? 'ギブアップ…' : '';
  const mv = [];
  if (ev.mvp?.obstruct) mv.push(`😈 妨害MVP ${esc(ev.mvp.obstruct.nickname)}`);
  if (ev.mvp?.rescue) mv.push(`😇 救助MVP ${esc(ev.mvp.rescue.nickname)}`);
  showBanner({
    cls: ev.win ? 'win' : 'lose',
    b1: ev.win ? '成功！' : '失敗…',
    b2: `${ev.win ? esc(sName()) : '視聴者'}の1勝<span style="color:var(--streamer)">${ev.score.streamer}</span> - <span style="color:var(--viewers)">${ev.score.viewers}</span>`,
    b3: [votes, mv.join('　')].filter(Boolean).join('<br>'),
    ms: 5000,
  });
  confetti(40, ev.win ? ['#36b3ff', '#9ad6ff', '#fff'] : ['#ff4d6a', '#ff9aab', '#fff']);
}

// バナーは重ならないよう順番に出す
const queue = [];
let showing = false;
function showBanner(item) {
  if (hide.includes('banner')) return;
  queue.push(item);
  if (!showing) nextBanner();
}
function nextBanner() {
  const item = queue.shift();
  const el = $('banner');
  if (!item) { showing = false; el.classList.add('hidden'); return; }
  showing = true;
  el.className = item.cls || '';
  el.innerHTML = item.html || `<div class="b1">${item.b1}</div>${item.b2 ? `<div class="b2">${item.b2}</div>` : ''}${item.b3 ? `<div class="b3">${item.b3}</div>` : ''}`;
  if (item.onShow) item.onShow(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(nextBanner, 400);
  }, item.ms);
}
function clearBanners() { queue.length = 0; }

function showFinal(winner, mvp, celebrate) {
  if (!cfg || hide.includes('final')) return;
  const el = $('final');
  const wasHidden = el.classList.contains('hidden');
  clearBanners();
  $('banner').classList.add('hidden');
  el.className = winner;
  const mv = [];
  if (mvp?.obstruct) mv.push(`😈 妨害MVP ${esc(mvp.obstruct.nickname)}`);
  if (mvp?.rescue) mv.push(`😇 救助MVP ${esc(mvp.rescue.nickname)}`);
  let head;
  let big;
  if (winner === 'viewers') {
    head = `${esc(sName())}の負け…`;
    big = `次回、${esc(cfg.penalty)}<br>決定！`;
  } else if (winner === 'streamer') {
    head = `${esc(sName())}の勝ち！`;
    big = cfg.reward ? `次回、${esc(cfg.reward)}<br>決定！` : `${esc(cfg.penalty)}<br>回避！`;
  } else {
    head = '結果は…';
    big = '引き分け！';
  }
  el.innerHTML = `
    <div class="f0">🏁 結果発表 🏁</div>
    <div class="f0b">${head}</div>
    <div class="f1">${big}</div>
    <div class="f2"><span class="fs">${esc(sName())} <b style="color:var(--streamer)">${st?.score.streamer ?? ''}</b></span> - <span class="fs"><b style="color:var(--viewers)">${st?.score.viewers ?? ''}</b> 視聴者</span></div>
    ${mv.length ? `<div class="f3">${mv.join('<br>')}</div>` : ''}`;
  if (celebrate && wasHidden) confetti(140, ['#ffd23f', '#ff4d6a', '#36b3ff', '#fff']);
}

function confetti(n, colors) {
  if (hide.includes('banner')) return;
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 2.5 + Math.random() * 2.5 + 's';
    c.style.animationDelay = Math.random() * 0.8 + 's';
    $('stage').append(c);
    setTimeout(() => c.remove(), 6000);
  }
}

connect();

// 見た目の確認用：?demo=reel を付けると、この画面の中だけでチャレンジを回す（ゲームには影響しない）
//   ?demo=reel&n=3 で3回続けて  ／  ?demo=reel&kind=tempo&b=4 で結果を指定（kind は key か tempo、b は 0〜4 で小さい順）
if (params.get('demo') === 'reel') {
  setTimeout(() => {
    const R = reelCfg();
    const n = Math.max(1, Math.min(5, Number(params.get('n')) || 1));
    const spins = Array.from({ length: n }, (_, i) => {
      const kind = R.kinds.includes(params.get('kind')) ? params.get('kind') : R.kinds[Math.floor(Math.random() * R.kinds.length)];
      const b = params.has('b') ? Math.min(R[kind].length - 1, Math.max(0, Number(params.get('b')) || 0)) : Math.floor(Math.random() * R[kind].length);
      return { kind, b, value: R[kind][b], startIn: i * R.showMs };
    });
    const rosa = cfg?.gifts.find((g) => g.effect === 'reel');
    onEvent({ type: 'gift', mapped: true, active: true, effect: 'reel', team: 'neutral', nickname: 'プレビュー', label: rosa?.label || 'ローザ',
      image: rosa?.image || '', count: n, spins, value: 1 });
  }, 600);
}
