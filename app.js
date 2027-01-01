/* ==========================================================================
 * 中级经济师备考系统（商业订阅版）· 前端主程序
 * 架构：Cloudflare Pages 静态托管 + Supabase Auth/RLS/RPC（题库全部服务端鉴权按需下发）
 * ========================================================================== */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const SCORING = { single: 1, multi: 2, multiPart: 0.5, caseFull: 2 };
  const TECH_LABEL = {
    concept: '概念辨析', number: '数字警戒线', formula: '公式计算', policy: '政策时点',
    reverse: '反向选择', classification: '归类包含', cause: '因果图形', subject: '主体归属', case: '案例应用'
  };
  const SUBJ_META = {
    eb: {
      id: 'eb', name: '经济基础知识', short: '经济基础', icon: '📘',
      partWord: '六大板块', chapterCount: 37,
      examFull: { n: 105, s: 70, m: 35, c: 0, fullScore: 140, pass: 84 }
    },
    hr: {
      id: 'hr', name: '人力资源管理专业知识和实务', short: '人力资源', icon: '📗',
      partWord: '四大模块', chapterCount: 19,
      examFull: { n: 100, s: 60, m: 20, c: 20, fullScore: 140, pass: 84 }
    }
  };
  const _LT = 'ABCDEFGHIJ';

  // ---------------- 科目与基础工具 ----------------
  function detectSubject() {
    try {
      const q = new URLSearchParams(location.search).get('subject');
      if (q === 'eb' || q === 'hr') localStorage.setItem('eb_subject_v1', q);
    } catch (_) {}
    let s = 'eb';
    try { s = localStorage.getItem('eb_subject_v1') || 'eb'; } catch (_) {}
    return s === 'hr' ? 'hr' : 'eb';
  }
  const SUBJ = detectSubject();
  const SCFG = SUBJ_META[SUBJ];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const _p2 = (n) => (n < 10 ? '0' : '') + n;
  const fmtDate = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.getFullYear() + '-' + _p2(d.getMonth() + 1) + '-' + _p2(d.getDate());
  };
  const fmtTime = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    return fmtDate(d) + ' ' + _p2(d.getHours()) + ':' + _p2(d.getMinutes());
  };

  function getDeviceId() {
    const k = 'eb_device_id_v1';
    try {
      let id = localStorage.getItem(k);
      if (!id) {
        id = 'dev_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        localStorage.setItem(k, id);
      }
      return id;
    } catch (_) { return 'dev_ephemeral'; }
  }
  const DEVICE_ID = getDeviceId();

  // ---------------- 应用全局状态 ----------------
  let sb = null;
  let SESSION = null;
  let ACCESS = { logged_in: false, role: 'user', eb_active: false, hr_active: false };
  let CATALOG = [];          // 当前科目章节目录（来自 get_chapter_catalog RPC）
  let PARTS = [];            // [{partId, partName, chapters:[]}]
  let PAPERS = [];           // 当前科目试卷目录（来自 papers_meta）
  let COUNTS = {};           // 当前科目题量聚合（来自 get_subject_counts RPC）
  const CH_CACHE = {};       // ch_num -> full chapter row + quiz[]
  const CQ_CACHE = {};       // ch_num -> cq questions[]
  const Q_STORE = {};        // question.id -> normalized question object
  let SIM_LIST = null;       // 当前科目可访问的模拟题列表
  let SIM_SHOWN = 60;
  let PRAC_SHOWN = 60;
  let PRAC_STATUS = 'all', SIM_STATUS = 'all';
  let CURRENT_VIEW = 'home';

  // ---------------- Toast 轻提示 / 深色主题 / 备考目标 ----------------
  function showToast(msg, type) {
    const stack = $('toastStack');
    if (!stack || !msg) return;
    const el = document.createElement('div');
    el.className = 'toast-item' + (type ? (' ' + type) : '');
    el.textContent = String(msg);
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .22s';
      setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 240);
    }, 2200);
  }
  window.showToast = showToast;

  function applyTheme(mode) {
    const dark = mode === 'dark';
    if (dark) document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    const btn = $('themeToggle');
    if (btn) btn.textContent = dark ? '☀️ 日间' : '🌙 夜间';
    try { localStorage.setItem('eb_theme_v1', dark ? 'dark' : 'light'); } catch (_) {}
  }

  function defaultExamDateStr() {
    const now = new Date();
    const y = now.getFullYear();
    const pickSat = (yr) => {
      const d = new Date(yr, 10, 1);
      const off = (6 - d.getDay() + 7) % 7;
      d.setDate(1 + off);
      return d;
    };
    let target = pickSat(y);
    if (target.getTime() < now.getTime() - 86400000) target = pickSat(y + 1);
    return target.getFullYear() + '-' + _p2(target.getMonth() + 1) + '-' + _p2(target.getDate());
  }
  function loadGoals() {
    const def = { examDate: defaultExamDateStr(), dailyTarget: 30 };
    try {
      const raw = JSON.parse(localStorage.getItem('eb_goal_v1') || 'null');
      if (raw && typeof raw === 'object') {
        if (raw.examDate && /^\d{4}-\d{2}-\d{2}$/.test(raw.examDate)) def.examDate = raw.examDate;
        if (+raw.dailyTarget >= 5 && +raw.dailyTarget <= 300) def.dailyTarget = Math.round(+raw.dailyTarget);
      }
    } catch (_) {}
    return def;
  }
  function saveGoals(g) {
    try { localStorage.setItem('eb_goal_v1', JSON.stringify(g)); } catch (_) {}
  }

  // 用户进度状态（按 user_id × subject 隔离）
  function emptyDel() { return { rec: {}, wrong: {}, fav: {}, master: {}, recClearAt: 0, histClearAt: 0, wrongClearAt: 0, favClearAt: 0 }; }
  let REC = {}, HIST = [], MASTER = {}, WRONG = {}, FAV = {}, DEL = emptyDel();
  let _syncTimer = null, _syncDirty = false, _lastPullAt = 0;
  let _histOpen = false, _histShown = 20, _recItemsOpen = false, _recItemsShown = 20;

  function hasVip(subj) {
    const s = subj || SUBJ;
    if (ACCESS.role === 'admin') return true;
    return s === 'hr' ? !!ACCESS.hr_active : !!ACCESS.eb_active;
  }

  function localKey(name) {
    const uid = (SESSION && SESSION.user && SESSION.user.id) || 'anon';
    return 'eb_pro_' + name + '__' + uid + '__' + SUBJ;
  }

  function loadLocalState() {
    const g = (n, d) => { try { const v = JSON.parse(localStorage.getItem(localKey(n)) || 'null'); return v == null ? d : v; } catch (_) { return d; } };
    REC = g('rec', {});
    HIST = Array.isArray(g('hist', [])) ? g('hist', []) : [];
    MASTER = g('master', {});
    WRONG = g('wrong', {});
    FAV = g('fav', {});
    const dl = g('del', null);
    DEL = {
      rec: (dl && dl.rec) || {},
      wrong: (dl && dl.wrong) || {},
      fav: (dl && dl.fav) || {},
      master: (dl && dl.master) || {},
      recClearAt: +(dl && dl.recClearAt) || 0,
      histClearAt: +(dl && dl.histClearAt) || 0,
      wrongClearAt: +(dl && dl.wrongClearAt) || 0,
      favClearAt: +(dl && dl.favClearAt) || 0
    };
  }

  function saveLocalState() {
    const s = (n, v) => { try { localStorage.setItem(localKey(n), JSON.stringify(v)); } catch (_) {} };
    s('rec', REC); s('hist', HIST); s('master', MASTER); s('wrong', WRONG); s('fav', FAV); s('del', DEL);
  }

  // ---------------- 统一评分引擎（EB 单/多选 + HR 案例分析题 2 分） ----------------
  function qIsMulti(q) { return !!q && (q.qtype === 'm' || q.type === 'm'); }
  function qFullScore(q) {
    if (q && (q.is_case || q.isCase)) return SCORING.caseFull;
    return qIsMulti(q) ? SCORING.multi : SCORING.single;
  }
  function scoreMax(qs) { return qs.reduce((acc, q) => acc + qFullScore(q), 0); }
  function pickedArr(ua) {
    if (ua == null) return [];
    const raw = Array.isArray(ua) ? ua : [ua];
    const out = [];
    raw.forEach((i) => { const n = +i; if (Number.isFinite(n) && n >= 0 && out.indexOf(n) < 0) out.push(n); });
    return out;
  }
  function qScoreDetail(q, ua) {
    const multi = qIsMulti(q), full = qFullScore(q);
    const ans = multi ? (Array.isArray(q.answer) ? q.answer.slice() : [q.answer]) : [q.answer];
    const picked = pickedArr(ua);
    const base = { score: 0, full, ok: false, picked: picked.length, right: 0, wrong: 0, partial: false };
    if (!picked.length) return Object.assign(base, { kind: 'blank' });
    if (!multi) {
      const ok = picked.length === 1 && picked[0] === ans[0];
      return Object.assign(base, { score: ok ? full : 0, ok, right: ok ? 1 : 0, wrong: ok ? 0 : 1, kind: ok ? 'full' : 'wrong' });
    }
    const wrong = picked.filter((i) => ans.indexOf(i) < 0).length;
    const right = picked.length - wrong;
    if (wrong) return Object.assign(base, { right, wrong, kind: 'wrong' });
    if (picked.length === ans.length) return Object.assign(base, { score: full, ok: true, right, kind: 'full' });
    return Object.assign(base, { score: +(SCORING.multiPart * right).toFixed(2), right, partial: true, kind: 'partial' });
  }
  function isAnswered(a) { return a != null && (!Array.isArray(a) || a.length > 0); }
  function ansLetters(a) {
    if (a == null) return '';
    const arr = Array.isArray(a) ? a.slice().sort((x, y) => x - y) : [a];
    return arr.map((i) => _LT.charAt(i)).join('');
  }
  function qScoreBadgeHtml(q, ua) {
    const d = qScoreDetail(q, ua);
    const cls = d.kind === 'full' ? 'full' : (d.kind === 'partial' ? '' : 'zero');
    return '<span class="qscore ' + cls + '">' + (d.kind === 'partial' ? '少选 ' : '') + d.score + ' / ' + d.full + ' 分</span>';
  }

  // 解析分块渲染（兼容【原解析】/四段式 + 【逐项分析】）
  function exNorm(t) {
    return String(t || '').replace(/[\t \u3000]{2,}/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  function fmtExplain(ex) {
    if (!ex) return '（暂无解析）';
    ex = String(ex);
    const re = /【([^】]+)】/g, labels = [], pos = [];
    let m;
    while ((m = re.exec(ex))) { labels.push(m[1]); pos.push(m.index + m[0].length); }
    if (labels.length < 2) return '解析：' + esc(exNorm(ex));
    const secs = [];
    for (let i = 0; i < labels.length; i++) {
      const start = pos[i], end = (i + 1 < labels.length) ? ex.indexOf('【', start) : ex.length;
      secs.push({ label: labels[i], body: ex.slice(start, end) });
    }
    let stepBody = null;
    const out = [];
    for (const s of secs) {
      if (s.label === '解题步骤') { stepBody = s.body; continue; }
      if (s.label === '逐项分析') {
        let merged = stepBody && stepBody.trim() ? ('解题思路：' + exNorm(stepBody).replace(/\s+/g, ' ') + '\n\n') : '';
        merged += exNorm(s.body);
        out.push({ label: (stepBody && stepBody.trim()) ? '解题步骤与逐项分析' : '逐项分析', body: merged });
        stepBody = null;
        continue;
      }
      out.push(s);
    }
    if (stepBody && stepBody.trim()) out.push({ label: '解题步骤', body: stepBody });
    return out.map((s) => '<div class="exsec"><div class="exh">' + esc(s.label) + '</div><div class="exb">' + esc(exNorm(s.body)) + '</div></div>').join('');
  }
  function ansBadgeHtml(a, opts, isM) {
    const arr = Array.isArray(a) ? a.slice().sort((x, y) => x - y) : [a];
    const lts = arr.map((i) => '<span class="lt">' + _LT.charAt(i) + '</span>').join('');
    return '<div class="exans"><span class="lb">✅ 正确答案</span>' + lts + '<span style="font-size:12px;color:var(--muted)">' + (isM ? ('多选题 · 共 ' + arr.length + ' 项') : '单选题') + '</span></div>';
  }

  // ---------------- 云端进度同步（带单条 tombstone + 清空水位线合并） ----------------
  function mergePayload(remote) {
    if (!remote || typeof remote !== 'object') return;
    if (remote.del && typeof remote.del === 'object') {
      ['rec', 'wrong', 'fav', 'master'].forEach((b) => {
        const src = remote.del[b];
        if (!src || typeof src !== 'object') return;
        for (const k in src) { const ts = +src[k] || 0; if (ts > (DEL[b][k] || 0)) DEL[b][k] = ts; }
      });
      ['recClearAt', 'histClearAt', 'wrongClearAt', 'favClearAt'].forEach((k) => {
        const ts = +remote.del[k] || 0;
        if (ts > (DEL[k] || 0)) DEL[k] = ts;
      });
    }
    const rCut = DEL.recClearAt || 0, hCut = DEL.histClearAt || 0, wCut = DEL.wrongClearAt || 0, fCut = DEL.favClearAt || 0;
    for (const k in REC) { const t = (REC[k] && REC[k].t) || 0; if (t <= rCut || (DEL.rec[k] && DEL.rec[k] >= t)) delete REC[k]; }
    HIST = HIST.filter((h) => h && (h.t || 0) > hCut);
    for (const k in WRONG) { const t = +WRONG[k] || 0; if (t <= wCut || (DEL.wrong[k] && DEL.wrong[k] >= t)) delete WRONG[k]; }
    for (const k in FAV) { const t = +FAV[k] || 0; if (t <= fCut || (DEL.fav[k] && DEL.fav[k] >= t)) delete FAV[k]; }
    for (const k in DEL.master) { if (DEL.master[k] && MASTER[k] && !((remote.master && remote.master[k]) && ((remote.ts || 0) > DEL.master[k]))) delete MASTER[k]; }

    if (remote.rec) {
      for (const k in remote.rec) {
        const r = remote.rec[k]; if (!r) continue;
        const rt = r.t || 0;
        if (rt <= rCut || (DEL.rec[k] && DEL.rec[k] >= rt)) continue;
        if (!REC[k] || rt > (REC[k].t || 0)) REC[k] = r;
      }
    }
    if (Array.isArray(remote.hist)) {
      const seen = {};
      HIST.concat(remote.hist).forEach((h) => {
        if (!h || !h.t || h.t <= hCut) return;
        seen[h.t + '|' + (h.title || '')] = h;
      });
      HIST = Object.keys(seen).map((k) => seen[k]).sort((a, b) => (a.t || 0) - (b.t || 0)).slice(-200);
    }
    if (remote.wrong) {
      for (const k in remote.wrong) {
        const t = +remote.wrong[k] || 0;
        if (!t || t <= wCut || (DEL.wrong[k] && DEL.wrong[k] >= t)) continue;
        if (!WRONG[k] || t > (+WRONG[k] || 0)) WRONG[k] = t;
      }
    }
    if (remote.fav) {
      for (const k in remote.fav) {
        const t = +remote.fav[k] || 0;
        if (!t || t <= fCut || (DEL.fav[k] && DEL.fav[k] >= t)) continue;
        if (!FAV[k] || t > (+FAV[k] || 0)) FAV[k] = t;
      }
    }
    if (remote.master) {
      for (const k in remote.master) {
        if (!remote.master[k]) continue;
        if (DEL.master[k] && DEL.master[k] >= (remote.ts || 0)) continue;
        MASTER[k] = true;
      }
    }
  }

  function setSyncStatus(msg) { const el = $('syncStatusText'); if (el) el.textContent = msg || ''; }

  async function syncPull() {
    if (!sb || !SESSION) return;
    setSyncStatus('云端拉取中…');
    try {
      const { data, error } = await sb.from('user_sync')
        .select('payload')
        .eq('user_id', SESSION.user.id)
        .eq('subject', SUBJ)
        .maybeSingle();
      if (error) throw error;
      if (data && data.payload) {
        mergePayload(data.payload);
        saveLocalState();
      }
      _lastPullAt = Date.now();
      updateBadgesAndProgress();
      setSyncStatus('已同步 ' + fmtTime(_lastPullAt));
    } catch (e) {
      setSyncStatus('拉取失败：' + (e.message || e));
    }
  }

  async function syncPush() {
    if (!sb || !SESSION) return;
    _syncDirty = false;
    setSyncStatus('上传中…');
    try {
      const { data } = await sb.from('user_sync')
        .select('payload')
        .eq('user_id', SESSION.user.id)
        .eq('subject', SUBJ)
        .maybeSingle();
      if (data && data.payload) mergePayload(data.payload);
      saveLocalState();
      const payload = { v: 2, ts: Date.now(), rec: REC, hist: HIST, master: MASTER, wrong: WRONG, fav: FAV, del: DEL };
      const { error } = await sb.from('user_sync').upsert({
        user_id: SESSION.user.id,
        subject: SUBJ,
        payload,
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id,subject' });
      if (error) throw error;
      _lastPullAt = Date.now();
      setSyncStatus('已同步到云端 ✓');
    } catch (e) {
      _syncDirty = true;
      setSyncStatus('同步失败：' + (e.message || e));
    }
  }

  function scheduleSync() {
    saveLocalState();
    updateBadgesAndProgress();
    _syncDirty = true;
    if (_syncTimer) clearTimeout(_syncTimer);
    _syncTimer = setTimeout(syncPush, 1800);
  }

  function flushSyncNow() {
    if (!_syncDirty) return;
    if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
    saveLocalState();
    void syncPush();
  }

  function recPut(qid, ua, r, sc) {
    REC[qid] = { a: ua === undefined ? null : ua, r, sc, t: Date.now() };
    delete DEL.rec[qid];
    scheduleSync();
  }
  function recDel(qid) {
    delete REC[qid];
    DEL.rec[qid] = Date.now();
    scheduleSync();
  }
  function setWrong(qid, on) {
    if (on) { WRONG[qid] = Date.now(); delete DEL.wrong[qid]; }
    else { delete WRONG[qid]; DEL.wrong[qid] = Date.now(); }
    scheduleSync();
    refreshCardToggleBtns(qid);
  }
  function setFav(qid, on) {
    if (on) { FAV[qid] = Date.now(); delete DEL.fav[qid]; }
    else { delete FAV[qid]; DEL.fav[qid] = Date.now(); }
    scheduleSync();
    refreshCardToggleBtns(qid);
  }
  function toggleMaster(chNum) {
    const k = String(chNum);
    if (MASTER[k]) { delete MASTER[k]; DEL.master[k] = Date.now(); }
    else { MASTER[k] = true; delete DEL.master[k]; }
    scheduleSync();
    renderLearn();
  }
  function refreshCardToggleBtns(qid) {
    document.querySelectorAll('[data-favid="' + qid + '"]').forEach((b) => {
      b.classList.toggle('on', !!FAV[qid]);
      b.textContent = FAV[qid] ? '★ 已收藏' : '☆ 收藏';
    });
    document.querySelectorAll('[data-wrid="' + qid + '"]').forEach((b) => {
      b.classList.toggle('on', !!WRONG[qid]);
      b.textContent = WRONG[qid] ? '✗ 已记错' : '○ 记错题';
    });
  }

  // ---------------- 付费墙弹窗 & 会员状态渲染 ----------------
  function openVipModal(reason) {
    $('vipModalReason').textContent = reason || '该内容为会员专享，免费账号可试刷每科前 2 章与最新 1 套真题。输入兑换码即可立即解锁全库！';
    $('modalPurchaseGuide').textContent = CFG.PURCHASE_GUIDE || '';
    $('modalRedeemMsg').textContent = '';
    $('modalRedeemCode').value = '';
    $('vipModal').classList.remove('hidden');
  }
  function closeVipModal() { $('vipModal').classList.add('hidden'); }

  function renderVipChrome() {
    const pill = $('topVipPill');
    const active = hasVip(SUBJ);
    const exp = SUBJ === 'hr' ? ACCESS.hr_expires_at : ACCESS.eb_expires_at;
    if (ACCESS.role === 'admin') {
      pill.className = 'vip-pill on';
      pill.textContent = '🛡️ 管理员 · 全库已解锁';
    } else if (active) {
      pill.className = 'vip-pill on';
      pill.textContent = '👑 会员有效至 ' + fmtDate(exp);
    } else {
      pill.className = 'vip-pill free';
      pill.textContent = '🆓 免费试刷版 · 开通会员';
    }
    const navAdmin = $('navAdmin');
    if (navAdmin) navAdmin.style.display = ACCESS.role === 'admin' ? '' : 'none';
  }

  async function redeemCode(inputId, msgId) {
    const code = ($(inputId).value || '').trim();
    const msgEl = $(msgId);
    if (!code) { msgEl.textContent = '请输入兑换码'; msgEl.className = 'gate-msg'; return; }
    msgEl.textContent = '正在核销兑换码…'; msgEl.className = 'gate-msg ok';
    try {
      const { data, error } = await sb.rpc('redeem_membership', { p_code: code });
      if (error) throw error;
      if (!data || !data.ok) {
        msgEl.textContent = (data && data.error) || '兑换失败，请检查兑换码';
        msgEl.className = 'gate-msg';
        return;
      }
      $(inputId).value = '';
      const subjLabel = data.subject === 'all' ? '双科通关卡' : (data.subject === 'hr' ? '人力资源' : '经济基础');
      msgEl.textContent = '🎉 激活成功！已开通「' + subjLabel + '」（+' + data.days + '天，有效期至 ' + fmtDate(data.expires_at) + '）';
      msgEl.className = 'gate-msg ok';
      await refreshCatalogAndAccess();
      renderCurrentView();
    } catch (e) {
      msgEl.textContent = '核销异常：' + (e.message || e);
      msgEl.className = 'gate-msg';
    }
  }

  // ---------------- 数据拉取（Supabase 按需加载） ----------------
  function registerQs(arr) {
    (arr || []).forEach((q) => { Q_STORE[q.id] = q; });
  }

  async function refreshCatalogAndAccess() {
    const [accRes, catRes, cntRes, pmRes] = await Promise.all([
      sb.rpc('get_my_access'),
      sb.rpc('get_chapter_catalog', { p_subject: SUBJ }),
      sb.rpc('get_subject_counts', { p_subject: SUBJ }),
      sb.from('papers_meta').select('*').eq('subject', SUBJ).order('year_span', { ascending: false }).order('paper_id', { ascending: true })
    ]);
    if (accRes.data) ACCESS = accRes.data;
    CATALOG = catRes.data || [];
    COUNTS = cntRes.data || {};
    PAPERS = pmRes.data || [];

    // 清空缓存以便会员解锁后立刻可拉取新内容
    Object.keys(CH_CACHE).forEach((k) => delete CH_CACHE[k]);
    Object.keys(CQ_CACHE).forEach((k) => delete CQ_CACHE[k]);
    SIM_LIST = null;

    const partMap = {};
    PARTS = [];
    CATALOG.forEach((c) => {
      if (!partMap[c.part_id]) {
        partMap[c.part_id] = { partId: c.part_id, partName: c.part_name, chapters: [] };
        PARTS.push(partMap[c.part_id]);
      }
      partMap[c.part_id].chapters.push(c);
    });
    renderVipChrome();
    fillSelects();
    updateBadgesAndProgress();
  }

  async function fetchChapterDetail(chNum) {
    if (CH_CACHE[chNum]) return CH_CACHE[chNum];
    const [chRes, qzRes] = await Promise.all([
      sb.from('chapters').select('*').eq('subject', SUBJ).eq('ch_num', chNum).maybeSingle(),
      sb.from('questions').select('*').eq('subject', SUBJ).eq('pool', 'quiz').eq('ch_num', chNum).order('id')
    ]);
    if (chRes.error || !chRes.data) return null;
    const quiz = qzRes.data || [];
    registerQs(quiz);
    CH_CACHE[chNum] = Object.assign({}, chRes.data, { quiz });
    return CH_CACHE[chNum];
  }

  async function fetchChapterCq(chNum) {
    if (CQ_CACHE[chNum]) return CQ_CACHE[chNum];
    const { data, error } = await sb.from('questions')
      .select('*').eq('subject', SUBJ).eq('pool', 'cq').eq('ch_num', chNum).order('id');
    if (error) throw error;
    const rows = data || [];
    registerQs(rows);
    CQ_CACHE[chNum] = rows;
    return rows;
  }

  async function fetchSimAll() {
    if (SIM_LIST) return SIM_LIST;
    const { data, error } = await sb.from('questions')
      .select('*').eq('subject', SUBJ).eq('pool', 'sim').order('id');
    if (error) throw error;
    SIM_LIST = data || [];
    registerQs(SIM_LIST);
    return SIM_LIST;
  }

  async function fetchPaperQs(paperId) {
    const { data, error } = await sb.from('questions')
      .select('*').eq('subject', SUBJ).eq('pool', 'paper').eq('paper_id', paperId).order('paper_no', { ascending: true });
    if (error) throw error;
    const rows = data || [];
    registerQs(rows);
    return rows;
  }

  async function ensureQsLoaded(ids) {
    const missing = ids.filter((id) => !Q_STORE[id]);
    if (!missing.length) return;
    for (let i = 0; i < missing.length; i += 80) {
      const chunk = missing.slice(i, i + 80);
      const { data } = await sb.from('questions').select('*').in('id', chunk);
      registerQs(data || []);
    }
  }

  // ---------------- 公共卡片渲染与即时判分 ----------------
  function cardHtml(q, showTags, reveal) {
    const id = q.id;
    const isM = qIsMulti(q);
    // 即使在错题本/收藏夹（reveal=true）中也保留历史作答记录，清晰标出你曾经错选的选项
    const rec = REC[id] || null;
    const hasAns = !!(rec && isAnswered(rec.a));
    const done = !!(reveal || rec);
    const ansArr = done ? (Array.isArray(q.answer) ? q.answer : [q.answer]) : [];
    const uaArr = hasAns ? pickedArr(rec.a) : [];
    const tags = [];
    if (rec) {
      const scTxt = typeof rec.sc === 'number' ? (' · 得 ' + rec.sc + '/' + qFullScore(q) + ' 分') : '';
      tags.push('<span class="tag ' + (rec.r === 1 ? 'year' : 'real') + '">' + (rec.r === 1 ? '✅ 答对' : (rec.r === 0 ? '❌ 答错' : '👁 已看答案')) + scTxt + '</span>');
    }
    if (showTags) {
      if (q.is_case) tags.push('<span class="tag cs">案例分析题</span>');
      if (q.src === 'real') tags.push('<span class="tag real">真题' + (q.year ? '·' + q.year : '') + '</span>');
      else if (q.src === 'new') tags.push('<span class="tag new">2026原创</span>');
      else if (q.src === 'core') tags.push('<span class="tag new">高频核心</span>');
      if (q.tech && TECH_LABEL[q.tech]) tags.push('<span class="tag tech">' + TECH_LABEL[q.tech] + '</span>');
      if (q.kp) tags.push('<span class="kp">' + esc(q.kp) + '</span>');
    }
    const mark = (i) => {
      if (!done) return '';
      const sel = uaArr.indexOf(i) >= 0 ? ' sel' : '';
      if (ansArr.indexOf(i) >= 0) return ' ok' + sel;
      if (uaArr.indexOf(i) >= 0) return ' no' + sel;
      return ' dim';
    };
    const opts = (q.options || []).map((o, i) => {
      const wrongHint = (done && uaArr.indexOf(i) >= 0 && ansArr.indexOf(i) < 0) ? '<span class="opt-picked-tag no">你的错选</span>'
        : ((done && uaArr.indexOf(i) >= 0 && ansArr.indexOf(i) >= 0) ? '<span class="opt-picked-tag ok">你已选</span>' : '');
      if (isM) {
        const box = done ? '' : ('<input type="checkbox" data-i="' + i + '"> ');
        return '<label class="opt' + mark(i) + '" data-i="' + i + '">' + box + '<span style="flex:1">' + esc(o) + '</span>' + wrongHint + '</label>';
      }
      return '<div class="opt' + mark(i) + '" data-i="' + i + '"><span style="flex:1">' + esc(o) + '</span>' + wrongHint + '</div>';
    }).join('');
    const act = (isM && !done) ? '<div class="qact"><button class="btn pri q-submit" type="button">提交判分</button></div>' : '';
    let exHead = '';
    if (done && hasAns) {
      const d = qScoreDetail(q, rec.a);
      const uCls = d.ok ? 'ok' : (d.partial ? 'part' : 'no');
      const uLts = uaArr.slice().sort((x, y) => x - y).map((i) => '<span class="lt ' + uCls + '">' + _LT.charAt(i) + '</span>').join('');
      exHead = '<div class="exans exans-user"><span class="lb ' + uCls + '">' + (d.ok ? '✓ 你的答案' : (d.partial ? '½ 你的答案（少选）' : '✗ 你的错选')) + '</span>' +
        uLts + qScoreBadgeHtml(q, rec.a) + '</div>';
    }
    const exHtml = done ? (exHead + ansBadgeHtml(q.answer, q.options, isM) + fmtExplain(q.explain)) : '';
    const coll = '<div class="qcoll">' +
      (done ? '<button class="cbtn q-redo" data-id="' + id + '" type="button">↺ 重做本题</button>'
            : '<button class="cbtn q-reveal" data-id="' + id + '" type="button">👁 看答案</button>') +
      '<button class="cbtn fav' + (FAV[id] ? ' on' : '') + '" data-favid="' + id + '" type="button">' + (FAV[id] ? '★ 已收藏' : '☆ 收藏') + '</button>' +
      '<button class="cbtn wrong' + (WRONG[id] ? ' on' : '') + '" data-wrid="' + id + '" type="button">' + (WRONG[id] ? '✗ 已记错' : '○ 记错题') + '</button>' +
      (reveal ? '<button class="cbtn q-jump" data-jumpid="' + id + '" type="button">↩ 回到原题</button>' : '') +
      '</div>';
    return '<div class="q' + (rec ? (' hasrec' + (rec.r === 0 ? ' recno' : '')) : '') + '" data-qid="' + id + '" data-done="' + (done ? '1' : '') + '">' +
      '<div class="qmeta">' + tags.join('') + '</div><div class="qt">' + esc(q.q) + '</div>' +
      '<div class="opts">' + opts + '</div>' + act +
      '<div class="qex' + (done ? ' show' : '') + '">' + exHtml + '</div>' + coll + '</div>';
  }

  function replaceCardDom(card, q, showTags) {
    const tmp = document.createElement('div');
    tmp.innerHTML = cardHtml(q, showTags, false);
    card.parentNode.replaceChild(tmp.firstChild, card);
  }

  // 全局卡片点击委托
  document.addEventListener('click', (e) => {
    const jmpP = e.target.closest('[data-jumppaper]');
    if (jmpP) { void jumpToPaper(jmpP.dataset.jumppaper); return; }
    const jmpB = e.target.closest('[data-jumpid]');
    if (jmpB) { void jumpToQ(jmpB.dataset.jumpid); return; }
    const favB = e.target.closest('[data-favid]');
    if (favB) { setFav(favB.dataset.favid, !FAV[favB.dataset.favid]); return; }
    const wrB = e.target.closest('[data-wrid]');
    if (wrB) { setWrong(wrB.dataset.wrid, !WRONG[wrB.dataset.wrid]); return; }

    const card = e.target.closest('.q');
    if (!card) return;
    const q = Q_STORE[card.dataset.qid];
    if (!q) return;

    if (e.target.closest('.q-redo')) {
      recDel(q.id);
      replaceCardDom(card, q, true);
      return;
    }
    if (e.target.closest('.q-reveal')) {
      if (card.dataset.done === '1') return;
      recPut(q.id, null, -1, 0);
      replaceCardDom(card, q, true);
      return;
    }
    if (e.target.closest('.q-submit')) {
      if (card.dataset.done === '1') return;
      const checked = Array.from(card.querySelectorAll('input[type=checkbox]')).filter((c) => c.checked).map((c) => +c.dataset.i);
      if (!checked.length) { showToast('请至少选择一个选项', 'warn'); return; }
      const d = qScoreDetail(q, checked);
      if (!d.ok) setWrong(q.id, true);
      recPut(q.id, checked, d.ok ? 1 : 0, d.score);
      replaceCardDom(card, q, true);
      return;
    }
    const opt = e.target.closest('.opt');
    if (opt && !qIsMulti(q) && card.dataset.done !== '1') {
      const idx = +opt.dataset.i;
      const d = qScoreDetail(q, idx);
      if (!d.ok) setWrong(q.id, true);
      recPut(q.id, idx, d.ok ? 1 : 0, d.score);
      replaceCardDom(card, q, true);
    }
  });

  // ---------------- 视图渲染 ----------------
  function fillSelects() {
    const fill = (id, withAll) => {
      const sel = $(id);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = (withAll ? '<option value="">全部板块</option>' : '') +
        PARTS.map((p) => '<option value="' + p.partId + '">' + esc(p.partName) + '</option>').join('');
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    };
    fill('learnPart', false);
    fill('practicePart', false);
    fill('simPart', true);
    const st = $('simTech');
    if (st && st.options.length <= 1) {
      Object.keys(TECH_LABEL).forEach((k) => {
        const o = document.createElement('option'); o.value = k; o.textContent = TECH_LABEL[k]; st.appendChild(o);
      });
    }
  }

  function updateBadgesAndProgress() {
    const st = recStats();
    const masterCnt = Object.keys(MASTER).filter((k) => MASTER[k]).length;
    const chTotal = CATALOG.length || SCFG.chapterCount;
    $('progBar').style.width = (chTotal ? Math.min(100, masterCnt / chTotal * 100) : 0) + '%';
    $('progTxt').textContent = '已掌握 ' + masterCnt + ' / ' + chTotal + ' 章';
    $('doneBar').style.width = (st.totalMain ? Math.min(100, st.mainDone / st.totalMain * 100) : 0) + '%';
    $('doneTxt').textContent = '已练习 ' + st.mainDone + ' / ' + (st.totalMain || '—') + ' 题';

    const setB = (id, n) => {
      const el = $(id);
      if (!el) return;
      el.textContent = n ? String(n) : '';
      el.style.display = n ? '' : 'none';
    };
    setB('wrongBadge', Object.keys(WRONG).length);
    setB('favBadge', Object.keys(FAV).length);
    setB('recordBadge', st.done);
    const mw = $('mobWrongBadge');
    if (mw) {
      const wn = Object.keys(WRONG).length;
      mw.textContent = wn > 99 ? '99+' : String(wn);
      mw.style.display = wn ? '' : 'none';
    }
  }

  function renderHomeHero(st) {
    const g = loadGoals();
    const parts = g.examDate.split('-');
    const examTs = new Date(+parts[0], +parts[1] - 1, +parts[2]).getTime();
    const today0 = new Date(); today0.setHours(0, 0, 0, 0);
    const daysLeft = Math.max(0, Math.ceil((examTs - today0.getTime()) / 86400000));
    const cdEl = $('heroCountdown');
    if (cdEl) {
      cdEl.innerHTML = daysLeft > 0
        ? ('距离 ' + esc(g.examDate) + ' 考试还有 <b>' + daysLeft + '</b> 天')
        : ('已到达目标考试日（' + esc(g.examDate) + '），祝逢考必过！');
    }
    const todayEl = $('heroTodayTxt');
    if (todayEl) {
      const hit = st.today >= g.dailyTarget;
      todayEl.innerHTML = '今日已完成 <b>' + st.today + ' / ' + g.dailyTarget + '</b> 题' + (hit ? ' <span style="color:var(--green);font-weight:700">🎉 已达标</span>' : '');
    }
    const stEl = $('heroStreakTxt');
    if (stEl) stEl.innerHTML = '连续打卡 <b>' + st.streak + '</b> 天';
    const bar = $('heroGoalBar');
    if (bar) bar.style.width = Math.min(100, Math.round(st.today / Math.max(1, g.dailyTarget) * 100)) + '%';
    const rb = $('heroResumeBtn');
    if (rb) rb.textContent = Object.keys(REC).length ? '▶ 继续上次刷题' : '▶ 开始第 1 章试刷';
  }

  function renderHome() {
    $('homeOverviewTitle').textContent = '📊 ' + SCFG.name + ' · 备考总览';
    const pt = $('homePartsTitle');
    if (pt) pt.textContent = '📊 ' + SCFG.partWord + '权重与题量';
    const active = hasVip(SUBJ);
    const st = recStats();
    renderHomeHero(st);
    const covPct = st.totalMain ? Math.min(100, Math.round(st.mainDone / st.totalMain * 100)) : 0;
    const stats = [
      { v: COUNTS.chapters || CATALOG.length, k: '总章节数', cls: '' },
      { v: COUNTS.cq || 0, k: '章节练习题', cls: '' },
      { v: COUNTS.sim || 0, k: '精编模拟题', cls: '' },
      { v: COUNTS.papers || PAPERS.length, k: '历年真题卷', cls: '' },
      { v: st.mainDone + '<small>/' + (st.totalMain || '—') + '</small>', k: '已练习（覆盖率 ' + covPct + '%）', cls: ' g' },
      { v: active ? '全库解锁' : ('免费 ' + (COUNTS.free_q || 0) + ' 题'), k: active ? '当前权限' : '试刷题量', cls: active ? ' p' : '' }
    ];
    $('homeStatGrid').innerHTML = stats.map((s) => '<div class="rstat' + s.cls + '"><div class="v">' + s.v + '</div><div class="k">' + s.k + '</div></div>').join('');

    const { stats: partStats, missingSim } = computePartStats();
    const byCq = (COUNTS && COUNTS.by_part_cq) || {};
    const bySim = (COUNTS && COUNTS.by_part_sim) || {};
    $('homePartsGrid').innerHTML = PARTS.map((p) => {
      const o = partStats[p.partId] || { t: 0, d: 0, ok: 0, no: 0 };
      const cqN = +byCq[p.partId] || 0;
      const simN = +bySim[p.partId] || 0;
      const pct = o.t ? Math.min(100, Math.round(o.d / o.t * 100)) : 0;
      const freeN = p.chapters.filter((c) => c.unlocked).length;
      const unlockTxt = !active ? (' · 已解锁 ' + freeN + '/' + p.chapters.length + ' 章') : '';
      return '<div class="hc" data-go-part="' + p.partId + '">' +
        '<div class="n">' + p.chapters.length + '章</div>' +
        '<div class="hc-title">' + esc(p.partName) + '</div>' +
        '<div class="hc-sub">章节练习题 ' + cqN + ' 题 · 真题模拟 ' + simN + ' 题' + unlockTxt + '</div>' +
        '<div class="hc-done">✅ 已练习 ' + o.d + ' / ' + (o.t || '—') + ' 题（' + pct + '%）</div>' +
      '</div>';
    }).join('');
    $('homePartsGrid').querySelectorAll('[data-go-part]').forEach((el) => {
      el.onclick = () => { $('learnPart').value = el.dataset.goPart; showView('learn'); };
    });
    ensureSimPartIds(missingSim, () => { if (CURRENT_VIEW === 'home') renderHome(); });
  }

  function renderLearn() {
    const pid = $('learnPart').value || (PARTS[0] && PARTS[0].partId);
    const part = PARTS.find((p) => p.partId === pid);
    const body = $('learnBody');
    if (!part) { body.innerHTML = '<div class="empty">暂无章节数据（请先完成题库导入）</div>'; return; }
    $('learnStat').textContent = '共 ' + part.chapters.length + ' 章';
    body.innerHTML = '';
    part.chapters.forEach((c) => {
      const ch = document.createElement('div');
      ch.className = 'ch';
      ch.dataset.ch = String(c.ch_num);
      const badge = c.unlocked
        ? (c.is_free && !hasVip(SUBJ) ? '<span class="badge-free">免费试学</span>' : '')
        : '<span class="badge-lock">🔒 会员专享</span>';
      const mBadge = MASTER[String(c.ch_num)] ? '<span class="badge-master">✓ 已掌握</span>' : '';
      ch.innerHTML = '<div class="chh"><span class="num">' + c.ch_num + '</span><span class="tt">' + esc(c.title) + '</span>' +
        badge + mBadge + '<span style="margin-left:auto;color:var(--muted)">▾</span><span class="w">' + esc(c.weight) + '</span></div>' +
        '<div class="chb"><div class="empty">加载中…</div></div>';
      ch.querySelector('.chh').onclick = async () => {
        if (!c.unlocked) {
          openVipModal('「第 ' + c.ch_num + ' 章 ' + c.title + '」为会员专享讲义。输入兑换码即可立即解锁全部章节！');
          return;
        }
        ch.classList.toggle('open');
        if (!ch.classList.contains('open') || ch.dataset.loaded === '1') return;
        const detail = await fetchChapterDetail(c.ch_num);
        const chb = ch.querySelector('.chb');
        if (!detail) { chb.innerHTML = '<div class="empty">需要会员权限才能查看本章讲义。</div>'; return; }
        const fw = (detail.framework || []).map((x) => '<li>' + esc(x) + '</li>').join('');
        const pts = (detail.points || []).map((x) => typeof x === 'string'
          ? '<div class="pt">' + esc(x) + '</div>'
          : '<div class="pt"><b>' + esc(x.t || '') + '</b>' + (x.d ? '：' + esc(x.d) : '') + '</div>').join('');
        const fms = (detail.formulas || []).length
          ? '<h3>📐 重要公式 / 指标</h3>' + detail.formulas.map((f) => '<span class="fm">' + esc(typeof f === 'string' ? f : ((f.name || '') + '：' + (f.expr || ''))) + '</span> ').join('')
          : '';
        const conf = (detail.confusions || []).length
          ? '<h3>🔍 易混辨析</h3><div class="conf">' + detail.confusions.map((x) => '<div class="col"><div class="lab">' + esc(x.a) + ' / ' + esc(x.b) + '</div>' + esc(x.diff || x.note || '') + '</div>').join('') + '</div>'
          : '';
        const qz = (detail.quiz || []).map((qq) => cardHtml(qq, false, false)).join('');
        chb.innerHTML = '<h3>🗂 知识框架</h3><ul>' + fw + '</ul>' + pts + fms + conf +
          '<h3>✅ 章节自测</h3>' + (qz || '<div class="empty">本章暂无自测题</div>') +
          '<button class="btn" style="margin-top:10px" id="mBtn_' + c.ch_num + '">' + (MASTER[String(c.ch_num)] ? '取消掌握' : '标记已掌握') + '</button>';
        const mb = chb.querySelector('#mBtn_' + c.ch_num);
        if (mb) mb.onclick = () => toggleMaster(c.ch_num);
        ch.dataset.loaded = '1';
      };
      body.appendChild(ch);
    });
  }

  function fillPracticeChapters() {
    const pid = $('practicePart').value || (PARTS[0] && PARTS[0].partId);
    const part = PARTS.find((p) => p.partId === pid);
    const sel = $('practiceCh');
    if (!part) { sel.innerHTML = ''; return; }
    sel.innerHTML = part.chapters.map((c) => '<option value="' + c.ch_num + '">第 ' + c.ch_num + ' 章 ' + esc(c.title) + (c.unlocked ? (c.is_free && !hasVip(SUBJ) ? '（免费）' : '') : ' 🔒') + '</option>').join('');
  }

  async function renderPractice() {
    const chNum = +($('practiceCh').value || 0);
    const meta = CATALOG.find((c) => c.ch_num === chNum);
    const body = $('practiceBody');
    const moreBar = $('practiceMoreBar');
    if (!meta) { body.innerHTML = '<div class="empty">暂无章节</div>'; moreBar.style.display = 'none'; return; }
    if (!meta.unlocked) {
      $('practiceStat').textContent = '🔒 会员专享';
      moreBar.style.display = 'none';
      body.innerHTML = '<div class="empty"><h3>🔒 第 ' + meta.ch_num + ' 章「' + esc(meta.title) + '」为会员专享题库</h3>' +
        '<p>免费账号可试刷每科第 1–2 章练习题。</p>' +
        '<button class="btn pri" id="pracUnlockBtn" type="button">👑 立即兑换解锁</button></div>';
      const b = $('pracUnlockBtn');
      if (b) b.onclick = () => openVipModal('解锁「第 ' + meta.ch_num + ' 章」及全库章节练习题');
      return;
    }
    body.innerHTML = '<div class="empty">正在从云端加载本章练习题…</div>';
    try {
      const qs = await fetchChapterCq(chNum);
      const filtered = qs.filter((q) => {
        if (PRAC_STATUS === 'todo') return !REC[q.id];
        if (PRAC_STATUS === 'wrong') return !!(WRONG[q.id] || (REC[q.id] && REC[q.id].r === 0));
        return true;
      });
      const show = filtered.slice(0, PRAC_SHOWN);
      body.innerHTML = show.length
        ? show.map((q) => cardHtml(q, true, false)).join('')
        : '<div class="empty">' + (PRAC_STATUS === 'todo' ? '🎉 本章题目已全部做完！' : (PRAC_STATUS === 'wrong' ? '👏 本章暂无错题！' : '本章暂无练习题')) + '</div>';
      $('practiceStat').textContent = PRAC_STATUS === 'all'
        ? ('本章共 ' + qs.length + ' 题')
        : ('筛选 ' + filtered.length + ' / 共 ' + qs.length + ' 题');
      moreBar.style.display = filtered.length > show.length ? '' : 'none';
      $('practiceMore').textContent = '加载更多（还有 ' + (filtered.length - show.length) + ' 题）';
    } catch (e) {
      body.innerHTML = '<div class="empty">加载失败：' + esc(e.message || e) + '</div>';
    }
  }

  async function renderSim() {
    const body = $('simBody');
    body.innerHTML = '<div class="empty">正在加载模拟题…</div>';
    try {
      const all = await fetchSimAll();
      const pid = $('simPart').value, tp = $('simType').value, tc = $('simTech').value;
      const list = all.filter((q) => {
        if (pid && q.part_id !== pid) return false;
        if (tp && q.qtype !== tp) return false;
        if (tc && q.tech !== tc) return false;
        if (SIM_STATUS === 'todo') return !REC[q.id];
        if (SIM_STATUS === 'wrong') return !!(WRONG[q.id] || (REC[q.id] && REC[q.id].r === 0));
        return true;
      });
      const show = list.slice(0, SIM_SHOWN);
      const tip = !hasVip(SUBJ) ? '<p class="pill warn">当前为免费试刷版，仅展示第 1–2 章模拟题（共 ' + all.length + ' 题）；开通会员即可解锁全库 ' + (COUNTS.sim || '') + ' 道精编模拟题。<button class="btn pri" style="margin-left:8px" id="simUnlockBtn" type="button">立即解锁</button></p>' : '';
      body.innerHTML = tip + (show.length ? show.map((q) => cardHtml(q, true, false)).join('') : '<div class="empty">当前筛选条件下暂无题目</div>');
      const ub = $('simUnlockBtn'); if (ub) ub.onclick = () => openVipModal('解锁全部精编模拟题与逐项解析');
      $('simStat').textContent = '当前可刷 ' + list.length + ' 题' + (!hasVip(SUBJ) && COUNTS.sim ? ('（全库 ' + COUNTS.sim + ' 题）') : '');
      const moreBar = $('simMoreBar');
      moreBar.style.display = list.length > show.length ? '' : 'none';
      $('simMore').textContent = '加载更多（还有 ' + (list.length - show.length) + ' 题）';
    } catch (e) {
      body.innerHTML = '<div class="empty">加载失败：' + esc(e.message || e) + '</div>';
    }
  }

  // ---------------- 历年真题 ----------------
  let paperRun = null;

  function renderPapersList() {
    $('papersList').style.display = 'block';
    $('papersRun').style.display = 'none';
    $('papersReport').style.display = 'none';
    $('papersStat').textContent = '共 ' + PAPERS.length + ' 套真实考卷（最新 1 套免费试刷）';
    if (!PAPERS.length) { $('papersCards').innerHTML = '<div class="empty">暂无真题数据</div>'; return; }
    const latestHistForPaper = (p) => {
      for (let i = HIST.length - 1; i >= 0; i--) {
        const h = HIST[i];
        if (!h || h.m !== 'paper') continue;
        if (h.paper_id === p.paper_id || h.title === p.title || (h.title && p.title && (h.title.includes(p.title) || p.title.includes(h.title)))) return h;
      }
      return null;
    };
    $('papersCards').innerHTML = PAPERS.map((p) => {
      const unlocked = p.is_free || hasVip(SUBJ);
      const badge = unlocked
        ? (p.is_free && !hasVip(SUBJ) ? '<span class="badge-free">免费试刷</span>' : '')
        : '<span class="badge-lock">🔒 会员专享</span>';
      const lh = latestHistForPaper(p);
      const scoreBadge = lh
        ? (() => {
          const pass = histIsPass(lh);
          return '<span class="pscore ' + (pass ? 'pass' : 'fail') + '">' + (pass ? '✓ ' : '✗ ') + lh.score + ' / ' + lh.max + ' 分 · ' + (pass ? '合格' : '未合格') + '</span>';
        })()
        : '';
      const brk = '单选 ' + p.single_cnt + ' + 多选 ' + p.multiple_cnt + (p.case_cnt ? (' + 案例分析 ' + p.case_cnt) : '');
      return '<div class="pcard" data-pid="' + p.paper_id + '" data-unlocked="' + (unlocked ? '1' : '0') + '">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><span class="pt">' + esc(p.title) + '</span>' + badge + scoreBadge + '</div>' +
        '<div class="pm">' + esc(p.year_span) + ' · 共 ' + p.total + ' 题（' + brk + '）· ' + p.points + ' 分</div>' +
        '<button class="btn ' + (unlocked ? 'pri' : '') + '" type="button">' + (unlocked ? (lh ? '↺ 再次答题' : '▶ 开始答题') : '🔒 解锁本卷') + '</button></div>';
    }).join('');
    $('papersCards').querySelectorAll('.pcard').forEach((card) => {
      card.onclick = () => {
        const pid = +card.dataset.pid;
        const meta = PAPERS.find((x) => x.paper_id === pid);
        if (card.dataset.unlocked !== '1') {
          openVipModal('「' + (meta ? meta.title : '该套真题') + '」为会员专享试卷，输入兑换码即可解锁全部 ' + PAPERS.length + ' 套真题！');
          return;
        }
        openPaper(meta);
      };
    });
  }

  async function openPaper(meta) {
    $('papersList').style.display = 'none';
    $('papersReport').style.display = 'none';
    $('papersRun').style.display = 'block';
    $('paperTitle').textContent = meta.title;
    $('papersMain').innerHTML = '<div class="empty">正在从云端加载试卷…</div>';
    try {
      const qs = await fetchPaperQs(meta.paper_id);
      if (!qs.length) { showToast('未能加载到题目，请确认会员权限或重试。', 'warn'); renderPapersList(); return; }
      const ua = qs.map((q) => (REC[q.id] && isAnswered(REC[q.id].a) ? REC[q.id].a : null));
      const done = qs.map((q) => !!(REC[q.id] && isAnswered(REC[q.id].a)));
      paperRun = { meta, qs, idx: 0, userAns: ua, done, submitted: false };
      renderPaperQuestion();
    } catch (e) {
      showToast('加载失败：' + (e.message || e), 'err');
      renderPapersList();
    }
  }

  function renderPaperQuestion() {
    const s = paperRun, q = s.qs[s.idx], isM = qIsMulti(q), ua = s.userAns[s.idx], done = s.done[s.idx];
    const optsHtml = (q.options || []).map((o, i) => {
      const sel = isM ? (Array.isArray(ua) && ua.includes(i)) : (ua === i);
      let cls = 'eopt';
      if (done) {
        const ans = Array.isArray(q.answer) ? q.answer : [q.answer];
        if (sel) cls += ' sel';
        if (ans.includes(i)) cls += ' ok';
        else if (sel) cls += ' no';
        else cls += ' dim';
      } else if (sel) cls += ' sel';
      return '<div class="' + cls + '" data-i="' + i + '">' + esc(o) + '</div>';
    }).join('');
    const favWr = '<div class="qcoll">' +
      '<button class="cbtn fav' + (FAV[q.id] ? ' on' : '') + '" data-favid="' + q.id + '" type="button">' + (FAV[q.id] ? '★ 已收藏' : '☆ 收藏') + '</button>' +
      '<button class="cbtn wrong' + (WRONG[q.id] ? ' on' : '') + '" data-wrid="' + q.id + '" type="button">' + (WRONG[q.id] ? '✗ 已记错' : '○ 记错题') + '</button></div>';
    const act = done
      ? '<div class="qex show" style="margin-top:12px"><div style="margin-bottom:8px"><b>本题得分：</b>' + qScoreBadgeHtml(q, ua) + '</div>' + ansBadgeHtml(q.answer, q.options, isM) + fmtExplain(q.explain) + '</div>' +
        '<div class="bar" style="margin-top:10px"><button class="btn" id="pRedoBtn" type="button">↺ 重做本题</button></div>' + favWr
      : '<div class="bar" style="margin-top:12px"><button class="btn pri" id="pJudgeBtn" ' + (isAnswered(ua) ? '' : 'disabled') + ' type="button">提交判分 · 查看解析</button></div>' + favWr;
    $('papersMain').innerHTML =
      '<div class="qmeta"><span class="tag real">真题' + (q.year ? '·' + q.year : '') + '</span>' +
      (q.is_case ? '<span class="tag cs">案例分析题 · ' + (isM ? '多选' : '单选') + '</span>' : '<span class="tag tech">' + (isM ? '多选' : '单选') + '</span>') +
      (q.kp ? '<span class="kp">' + esc(q.kp) + '</span>' : '') + '</div>' +
      '<div class="qt">第 ' + (s.idx + 1) + ' 题 / 共 ' + s.qs.length + ' 题　' + esc(q.q) + '</div>' +
      '<div class="opts" id="paperOpts">' + optsHtml + '</div>' + act;
    $('paperProgress').textContent = '已答 ' + s.userAns.filter(isAnswered).length + ' / ' + s.qs.length;
    $('paperPalette').innerHTML = s.qs.map((qq, i) => {
      let st = '';
      if (s.done[i]) { const d = qScoreDetail(qq, s.userAns[i]); st = d.partial ? ' half' : (d.ok ? ' ok' : ' no'); }
      else if (isAnswered(s.userAns[i])) st = ' done';
      return '<button class="pnum' + (i === s.idx ? ' cur' : '') + st + '" data-pidx="' + i + '" type="button">' + (i + 1) + '</button>';
    }).join('');
    $('paperPalette').querySelectorAll('.pnum').forEach((b) => {
      b.onclick = () => {
        s.idx = +b.dataset.pidx;
        const sh = $('paperPaletteSheet'); if (sh) sh.classList.remove('open');
        renderPaperQuestion();
      };
    });
    const jb = $('pJudgeBtn');
    if (jb) jb.onclick = () => {
      const d = qScoreDetail(q, s.userAns[s.idx]);
      s.done[s.idx] = true;
      recPut(q.id, s.userAns[s.idx], d.ok ? 1 : 0, d.score);
      if (!d.ok) setWrong(q.id, true);
      renderPaperQuestion();
    };
    const rb = $('pRedoBtn');
    if (rb) rb.onclick = () => { recDel(q.id); s.userAns[s.idx] = null; s.done[s.idx] = false; renderPaperQuestion(); };
  }

  $('papersMain').addEventListener('click', (e) => {
    const o = e.target.closest('.eopt');
    if (!o || !paperRun || paperRun.submitted || paperRun.done[paperRun.idx]) return;
    const i = +o.dataset.i, q = paperRun.qs[paperRun.idx], isM = qIsMulti(q);
    if (isM) {
      let arr = Array.isArray(paperRun.userAns[paperRun.idx]) ? paperRun.userAns[paperRun.idx].slice() : [];
      arr = arr.includes(i) ? arr.filter((x) => x !== i) : arr.concat(i);
      paperRun.userAns[paperRun.idx] = arr;
    } else paperRun.userAns[paperRun.idx] = i;
    renderPaperQuestion();
  });

  function finalizePaper() {
    const s = paperRun;
    if (!s || s.submitted) return;
    if (s.userAns.filter(isAnswered).length < s.qs.length && !confirm('还有未作答的题目，确定交卷吗？')) return;
    s.submitted = true;
    let score = 0, correct = 0, sc = 0, mc = 0, cc = 0, partial = 0;
    s.qs.forEach((q, i) => {
      const ua = s.userAns[i], d = qScoreDetail(q, ua);
      score += d.score;
      if (d.ok) { correct++; if (q.is_case) cc++; else if (qIsMulti(q)) mc++; else sc++; }
      else { setWrong(q.id, true); if (d.partial) partial++; }
      if (isAnswered(ua)) recPut(q.id, ua, d.ok ? 1 : 0, d.score);
    });
    score = +score.toFixed(2);
    const maxScore = scoreMax(s.qs), passScore = Math.ceil(maxScore * 0.6), pass = score >= passScore;
    HIST.push({ m: 'paper', paper_id: s.meta.paper_id, title: s.meta.title, score, max: maxScore, pass, correct, total: s.qs.length, t: Date.now() });
    scheduleSync();
    $('papersRun').style.display = 'none';
    $('papersReport').style.display = 'block';
    $('papersReport').innerHTML = buildReportHtml('📊 真题交卷报告', s.qs, s.userAns, { score, maxScore, passScore, pass, correct, sc, mc, cc, partial }, () => { paperRun = null; renderPapersList(); });
    bindReportToggles($('papersReport'));
  }

  // ---------------- 限时模考 ----------------
  let examState = null;

  function renderExamConfig() {
    const F = SCFG.examFull;
    $('examModeFull').textContent = '全真模拟 · ' + F.n + ' 题 · 90 分钟（单选' + F.s + ' + 多选' + F.m + (F.c ? (' + 案例' + F.c) : '') + '）' + (hasVip(SUBJ) ? '' : ' 🔒 会员专享');
    $('examConfigDesc').textContent = '采用墙钟倒计时，切后台不漂移，到点自动收卷。全真卷满分 ' + F.fullScore + ' 分，' + F.pass + ' 分合格；未开通会员可免费使用「20 题体验模考」。';
    $('examConfig').style.display = 'block';
    $('examRun').style.display = 'none';
    $('examReport').style.display = 'none';
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  async function startExam() {
    const mode = $('examMode').value;
    if (mode === 'full' && !hasVip(SUBJ)) {
      openVipModal('全真限时模考（' + SCFG.examFull.n + ' 题 / 140 分）为会员专享功能；免费账号可选择「20 题体验模考」或兑换会员解锁全真模拟。');
      return;
    }
    $('examStart').disabled = true;
    $('examStart').textContent = '正在组卷…';
    try {
      const { data, error } = await sb.from('questions').select('*').eq('subject', SUBJ).in('pool', ['cq', 'sim']);
      if (error) throw error;
      const pool = data || [];
      registerQs(pool);
      let qs = [], dur = 20 * 60, title = '体验 / 快速模考（20题 / 20分钟）';
      if (mode === 'full') {
        const F = SCFG.examFull;
        if (F.c) {
          const s = shuffle(pool.filter((q) => !q.is_case && q.qtype === 's')).slice(0, F.s);
          const m = shuffle(pool.filter((q) => !q.is_case && q.qtype === 'm')).slice(0, F.m);
          const c = shuffle(pool.filter((q) => q.is_case)).slice(0, F.c);
          qs = shuffle(s.concat(m, c));
        } else {
          const s = shuffle(pool.filter((q) => q.qtype === 's')).slice(0, F.s);
          const m = shuffle(pool.filter((q) => q.qtype === 'm')).slice(0, F.m);
          qs = shuffle(s.concat(m));
        }
        dur = 90 * 60;
        title = '全真模拟（' + qs.length + '题 / 90分钟）';
      } else {
        qs = shuffle(pool).slice(0, 20);
      }
      if (!qs.length) { showToast('当前可用题库为空，请先导入题库。', 'warn'); return; }
      examState = {
        qs, idx: 0, userAns: new Array(qs.length).fill(null),
        dur, remaining: dur, endTime: Date.now() + dur * 1000,
        title, submitted: false, timer: null
      };
      $('examConfig').style.display = 'none';
      $('examReport').style.display = 'none';
      $('examRun').style.display = 'block';
      $('examTitle').textContent = title;
      renderExamQuestion();
      tickExamTimer();
      examState.timer = setInterval(tickExamTimer, 1000);
    } catch (e) {
      showToast('组卷失败：' + (e.message || e), 'err');
    } finally {
      $('examStart').disabled = false;
      $('examStart').textContent = '▶ 开始模考';
    }
  }

  function tickExamTimer() {
    const s = examState;
    if (!s || s.submitted) return;
    s.remaining = Math.max(0, Math.ceil((s.endTime - Date.now()) / 1000));
    const m = Math.floor(s.remaining / 60), sec = s.remaining % 60;
    const hud = $('examTimer');
    hud.textContent = _p2(m) + ':' + _p2(sec);
    hud.classList.toggle('warn', s.remaining <= 900 && s.remaining > 300);
    hud.classList.toggle('danger', s.remaining <= 300);
    if (s.remaining <= 0) {
      clearInterval(s.timer);
      showToast('⏰ 时间到，系统已自动收卷！', 'warn');
      finalizeExam(true);
    }
  }

  function renderExamQuestion() {
    const s = examState, q = s.qs[s.idx], isM = qIsMulti(q), ua = s.userAns[s.idx];
    const opts = (q.options || []).map((o, i) => {
      const sel = isM ? (Array.isArray(ua) && ua.includes(i)) : (ua === i);
      return '<div class="eopt' + (sel ? ' sel' : '') + '" data-i="' + i + '">' + esc(o) + '</div>';
    }).join('');
    $('examMain').innerHTML =
      '<div class="qmeta">' + (q.is_case ? '<span class="tag cs">案例分析题 · ' + (isM ? '多选' : '单选') + '</span>' : '<span class="tag tech">' + (isM ? '多选' : '单选') + '</span>') +
      (q.kp ? '<span class="kp">' + esc(q.kp) + '</span>' : '') + '</div>' +
      '<div class="qt">第 ' + (s.idx + 1) + ' 题 / 共 ' + s.qs.length + ' 题　' + esc(q.q) + '</div>' +
      '<div class="opts">' + opts + '</div>';
    $('examProgress').textContent = '已答 ' + s.userAns.filter(isAnswered).length + ' / ' + s.qs.length;
    $('examPalette').innerHTML = s.qs.map((_, i) => '<button class="pnum' + (i === s.idx ? ' cur' : '') + (isAnswered(s.userAns[i]) ? ' done' : '') + '" data-eidx="' + i + '" type="button">' + (i + 1) + '</button>').join('');
    $('examPalette').querySelectorAll('.pnum').forEach((b) => {
      b.onclick = () => {
        s.idx = +b.dataset.eidx;
        const sh = $('examPaletteSheet'); if (sh) sh.classList.remove('open');
        renderExamQuestion();
      };
    });
  }

  $('examMain').addEventListener('click', (e) => {
    const o = e.target.closest('.eopt');
    if (!o || !examState || examState.submitted) return;
    const i = +o.dataset.i, q = examState.qs[examState.idx], isM = qIsMulti(q);
    if (isM) {
      let arr = Array.isArray(examState.userAns[examState.idx]) ? examState.userAns[examState.idx].slice() : [];
      arr = arr.includes(i) ? arr.filter((x) => x !== i) : arr.concat(i);
      examState.userAns[examState.idx] = arr;
    } else examState.userAns[examState.idx] = i;
    renderExamQuestion();
  });

  function finalizeExam(forced) {
    const s = examState;
    if (!s || s.submitted) return;
    if (!forced && s.userAns.filter(isAnswered).length < s.qs.length && !confirm('还有未作答题目，确定交卷吗？')) return;
    s.submitted = true;
    if (s.timer) clearInterval(s.timer);
    let score = 0, correct = 0, sc = 0, mc = 0, cc = 0, partial = 0;
    s.qs.forEach((q, i) => {
      const ua = s.userAns[i], d = qScoreDetail(q, ua);
      score += d.score;
      if (d.ok) { correct++; if (q.is_case) cc++; else if (qIsMulti(q)) mc++; else sc++; }
      else { setWrong(q.id, true); if (d.partial) partial++; }
      if (isAnswered(ua)) recPut(q.id, ua, d.ok ? 1 : 0, d.score);
    });
    score = +score.toFixed(2);
    const maxScore = scoreMax(s.qs), passScore = Math.ceil(maxScore * 0.6), pass = score >= passScore;
    HIST.push({ m: 'exam', title: s.title, score, max: maxScore, pass, correct, total: s.qs.length, t: Date.now() });
    scheduleSync();
    $('examRun').style.display = 'none';
    $('examReport').style.display = 'block';
    $('examReport').innerHTML = buildReportHtml('📊 模考报告', s.qs, s.userAns, { score, maxScore, passScore, pass, correct, sc, mc, cc, partial }, () => { examState = null; renderExamConfig(); });
    bindReportToggles($('examReport'));
  }

  function buildReportHtml(title, qs, userAns, r, onBack) {
    window.__reportBackCb = onBack;
    const rate = qs.length ? Math.round(r.correct / qs.length * 100) : 0;
    const rows = qs.map((q, i) => {
      const ua = userAns[i], d = qScoreDetail(q, ua);
      const mk = d.partial ? '½' : (d.ok ? '✓' : '✗');
      return '<div class="rq"><div class="rqh" data-rq="' + i + '"><span class="tag new">' + (i + 1) + '</span><b>' + mk + '</b><span style="flex:1">' + esc(q.q) + '</span><span style="font-weight:700;color:var(--gold)">' + d.score + '/' + d.full + '分</span></div>' +
        '<div class="rqb" id="rqb_' + i + '"><div style="margin-bottom:6px"><b>你的答案：</b>' + (isAnswered(ua) ? ansLetters(ua) : '未作答') + '　<b>正确答案：</b>' + ansLetters(q.answer) + '</div>' + fmtExplain(q.explain) + '</div></div>';
    }).join('');
    return '<h2>' + title + '</h2>' +
      '<div class="exam-score ' + (r.pass ? '' : 'fail') + '">' + r.score + '<span style="font-size:18px;color:var(--muted)"> / ' + r.maxScore + ' 分</span></div>' +
      '<p style="font-weight:700;color:' + (r.pass ? 'var(--green)' : 'var(--red)') + '">' + (r.pass ? '🎉 合格' : '❌ 未合格') + '（合格线 ' + r.passScore + ' 分）· 正确率 ' + rate + '%</p>' +
      '<p class="pill">单选正确 ' + r.sc + ' 道 · 多选正确 ' + r.mc + ' 道' + (SUBJ === 'hr' ? (' · 案例分析正确 ' + r.cc + ' 道') : '') + ' · 少选部分得分 ' + r.partial + ' 道</p>' +
      '<div class="bar"><button class="btn pri" onclick="window.__reportBackCb && window.__reportBackCb()">↩ 返回</button></div>' + rows;
  }
  function bindReportToggles(root) {
    root.querySelectorAll('[data-rq]').forEach((h) => {
      h.onclick = () => { const b = root.querySelector('#rqb_' + h.dataset.rq); if (b) b.classList.toggle('show'); };
    });
  }

  // ---------------- 错题本 / 错题专练 / 收藏 / 记录 / 评分 / VIP / 运营后台 ----------------
  let wrongDrill = null;

  async function renderCollection(which) {
    const isW = which === 'wrong';
    if (isW) {
      wrongDrill = null;
      $('wrongList').style.display = 'block';
      $('wrongDrill').style.display = 'none';
      $('wrongDrillReport').style.display = 'none';
    }
    const set = isW ? WRONG : FAV;
    const kw = ($(isW ? 'wKw' : 'fKw').value || '').trim();
    const ids = Object.keys(set).sort((a, b) => (set[b] || 0) - (set[a] || 0));
    const body = $(isW ? 'wrongBody' : 'favBody');
    if (!ids.length) {
      $(isW ? 'wrongStat' : 'favStat').textContent = '共 0 条';
      body.innerHTML = '<div class="empty">' + (isW ? '暂无错题，答错会自动收录到这里。' : '暂无收藏，点击题卡上的 ☆ 即可收藏。') + '</div>';
      return;
    }
    body.innerHTML = '<div class="empty">加载中…</div>';
    await ensureQsLoaded(ids);
    const items = ids.map((id) => Q_STORE[id]).filter((q) => q && (!kw || (q.q || '').includes(kw)));
    $(isW ? 'wrongStat' : 'favStat').textContent = '共 ' + items.length + ' 条';
    body.innerHTML = items.length ? items.slice(0, 60).map((q) => cardHtml(q, true, true)).join('') : '<div class="empty">没有匹配的题目（或对应科目会员已过期）。</div>';
  }

  async function startWrongDrill() {
    const kw = ($('wKw').value || '').trim();
    const ids = Object.keys(WRONG).sort((a, b) => (WRONG[b] || 0) - (WRONG[a] || 0));
    if (!ids.length) { showToast('当前错题本为空，太棒了！', 'ok'); return; }
    await ensureQsLoaded(ids);
    const qs = ids.map((id) => Q_STORE[id]).filter((q) => q && (!kw || (q.q || '').includes(kw)));
    if (!qs.length) { showToast('没有可练习的错题', 'warn'); return; }
    wrongDrill = { qs, idx: 0, userAns: new Array(qs.length).fill(null), done: new Array(qs.length).fill(false), cleared: 0 };
    $('wrongList').style.display = 'none';
    $('wrongDrillReport').style.display = 'none';
    $('wrongDrill').style.display = 'block';
    renderWrongDrillQuestion();
  }

  function renderWrongDrillQuestion() {
    const s = wrongDrill;
    if (!s) return;
    const q = s.qs[s.idx], isM = qIsMulti(q), ua = s.userAns[s.idx], done = s.done[s.idx];
    $('wdProgress').textContent = '第 ' + (s.idx + 1) + ' / ' + s.qs.length + ' 题';
    $('wdCleared').textContent = '已攻克 ' + s.cleared + ' 题';
    const optsHtml = (q.options || []).map((o, i) => {
      const sel = isM ? (Array.isArray(ua) && ua.includes(i)) : (ua === i);
      let cls = 'eopt';
      if (done) {
        const ans = Array.isArray(q.answer) ? q.answer : [q.answer];
        if (sel) cls += ' sel';
        if (ans.includes(i)) cls += ' ok';
        else if (sel) cls += ' no';
        else cls += ' dim';
      } else if (sel) cls += ' sel';
      return '<div class="' + cls + '" data-i="' + i + '">' + esc(o) + '</div>';
    }).join('');
    const act = done
      ? '<div class="qex show" style="margin-top:12px"><div style="margin-bottom:8px"><b>本题判分：</b>' + qScoreBadgeHtml(q, ua) + '</div>' + ansBadgeHtml(q.answer, q.options, isM) + fmtExplain(q.explain) + '</div>'
      : '<div class="bar" style="margin-top:12px"><button class="btn pri" id="wdJudgeBtn" ' + (isAnswered(ua) ? '' : 'disabled') + ' type="button">提交判分（答对自动移出错题本）</button></div>';
    $('wdMain').innerHTML =
      '<div class="qmeta">' + (q.is_case ? '<span class="tag cs">案例分析题 · ' + (isM ? '多选' : '单选') + '</span>' : '<span class="tag tech">' + (isM ? '多选' : '单选') + '</span>') +
      (q.kp ? '<span class="kp">' + esc(q.kp) + '</span>' : '') + '</div>' +
      '<div class="qt">' + esc(q.q) + '</div>' +
      '<div class="opts">' + optsHtml + '</div>' + act;
    $('wdPrev').disabled = s.idx <= 0;
    $('wdNext').textContent = (s.idx >= s.qs.length - 1) ? '🏁 查看专练总结' : '下一题 →';
    const jb = $('wdJudgeBtn');
    if (jb) jb.onclick = () => {
      const d = qScoreDetail(q, s.userAns[s.idx]);
      s.done[s.idx] = true;
      recPut(q.id, s.userAns[s.idx], d.ok ? 1 : 0, d.score);
      if (d.ok) {
        s.cleared++;
        setWrong(q.id, false);
        showToast('✓ 答对了！已自动移出错题本', 'ok');
      } else {
        showToast('仍需巩固，请查看下方逐项解析', 'warn');
      }
      renderWrongDrillQuestion();
    };
  }

  function finishWrongDrill() {
    const s = wrongDrill;
    if (!s) return;
    $('wrongDrill').style.display = 'none';
    $('wrongDrillReport').style.display = 'block';
    const doneCnt = s.done.filter(Boolean).length;
    $('wrongDrillReport').innerHTML =
      '<h2>🎉 本轮错题专练完成</h2>' +
      '<div class="rgrid">' +
        '<div class="rstat p"><div class="v">' + doneCnt + '<small>/' + s.qs.length + '</small></div><div class="k">本轮练习题数</div></div>' +
        '<div class="rstat g"><div class="v">' + s.cleared + '<small>题</small></div><div class="k">已攻克并移出错题本</div></div>' +
        '<div class="rstat r"><div class="v">' + Object.keys(WRONG).length + '<small>题</small></div><div class="k">错题本剩余</div></div>' +
      '</div>' +
      '<div class="bar"><button class="btn pri" id="wdBackList" type="button">↩ 返回错题本</button></div>';
    $('wdBackList').onclick = () => renderCollection('wrong');
    wrongDrill = null;
  }

  $('wdMain').addEventListener('click', (e) => {
    const o = e.target.closest('.eopt');
    if (!o || !wrongDrill || wrongDrill.done[wrongDrill.idx]) return;
    const i = +o.dataset.i, q = wrongDrill.qs[wrongDrill.idx], isM = qIsMulti(q);
    if (isM) {
      let arr = Array.isArray(wrongDrill.userAns[wrongDrill.idx]) ? wrongDrill.userAns[wrongDrill.idx].slice() : [];
      arr = arr.includes(i) ? arr.filter((x) => x !== i) : arr.concat(i);
      wrongDrill.userAns[wrongDrill.idx] = arr;
    } else wrongDrill.userAns[wrongDrill.idx] = i;
    renderWrongDrillQuestion();
  });

  function histPassLine(h) { return Math.ceil((+h.max || 140) * 0.6); }
  function histIsPass(h) { return typeof h.pass === 'boolean' ? h.pass : ((+h.score || 0) >= histPassLine(h)); }
  function normTitle(s) { return String(s || '').replace(/[\s()（）《》·\-—]/g, ''); }
  function findPaperForHist(h) {
    if (!h) return null;
    if (h.paper_id != null) {
      const byId = PAPERS.find((p) => p.paper_id === +h.paper_id);
      if (byId) return byId;
    }
    if (h.title) {
      const exact = PAPERS.find((p) => p.title === h.title);
      if (exact) return exact;
      const nt = normTitle(h.title);
      const fuzzy = PAPERS.find((p) => {
        const np = normTitle(p.title);
        return np && nt && (np === nt || nt.includes(np) || np.includes(nt));
      });
      if (fuzzy) return fuzzy;
    }
    return null;
  }

  async function jumpToPaper(paperId) {
    const meta = PAPERS.find((p) => p.paper_id === +paperId);
    if (!meta) { showToast('未找到对应的历年真题套卷', 'warn'); return; }
    if (!meta.is_free && !hasVip(SUBJ)) {
      openVipModal('「' + meta.title + '」为会员专享试卷，开通会员后即可回到原卷查看与重做。');
      return;
    }
    showView('papers');
    await openPaper(meta);
    if (window.scrollTo) window.scrollTo(0, 0);
  }
  window.jumpToPaper = jumpToPaper;

  const SIM_PART_MAP = {};
  let _partProgGen = 0;

  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + _p2(d.getMonth() + 1) + '-' + _p2(d.getDate());
  }
  function parseQidMeta(id) {
    const raw = String(id || '').replace(/^(eb|hr):/, '');
    let m;
    if ((m = raw.match(/^p(\d+)_/))) return { pool: 'cq', ch: +m[1] };
    if ((m = raw.match(/^l(\d+)_/))) return { pool: 'quiz', ch: +m[1] };
    if ((m = raw.match(/^y(\d+)_/))) return { pool: 'paper', paper_id: +m[1] };
    if (/^s\d+/.test(raw)) return { pool: 'sim', ch: 0 };
    return { pool: '', ch: 0 };
  }
  function recStats() {
    let done = 0, ok = 0, no = 0, today = 0, paperDone = 0;
    const todayK = dayKey(Date.now());
    const daySet = new Set();
    for (const k in REC) {
      const r = REC[k];
      if (!r) continue;
      done++;
      if (r.r === 1) ok++;
      else if (r.r === 0) no++;
      if (r.t) {
        const dk = dayKey(r.t);
        daySet.add(dk);
        if (dk === todayK) today++;
      }
      const q = Q_STORE[k];
      const pool = q ? q.pool : parseQidMeta(k).pool;
      if (pool === 'paper') paperDone++;
    }
    const rate = (ok + no) ? Math.round(ok / (ok + no) * 100) : 0;
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    let streak = 0;
    while (daySet.has(dayKey(base.getTime() - streak * 86400000))) streak++;
    const mainDone = done - paperDone;
    const totalMain = (COUNTS.cq || 0) + (COUNTS.sim || 0) + (COUNTS.quiz || 0);
    return { done, ok, no, rate, today, streak, mainDone, paperDone, totalMain };
  }

  function computePartStats() {
    const byPart = (COUNTS && COUNTS.by_part) || {};
    const chToPart = {};
    CATALOG.forEach((c) => { chToPart[c.ch_num] = c.part_id; });
    const stats = {};
    PARTS.forEach((p) => { stats[p.partId] = { t: +byPart[p.partId] || 0, d: 0, ok: 0, no: 0 }; });
    const missingSim = [];
    for (const k in REC) {
      const r = REC[k];
      if (!r) continue;
      const q = Q_STORE[k];
      const meta = parseQidMeta(k);
      const pool = q ? q.pool : meta.pool;
      if (pool === 'paper') continue;
      const pid = (q && q.part_id) || SIM_PART_MAP[k] || (meta.ch ? chToPart[meta.ch] : '');
      if (!pid && pool === 'sim') {
        missingSim.push(k);
        continue;
      }
      if (!pid || !stats[pid]) continue;
      stats[pid].d++;
      if (r.r === 1) stats[pid].ok++;
      else if (r.r === 0) stats[pid].no++;
    }
    return { stats, missingSim };
  }

  function ensureSimPartIds(missingSim, onDone) {
    if (!missingSim || !missingSim.length || !sb) return;
    const gen = ++_partProgGen;
    (async () => {
      let fetched = false;
      for (let i = 0; i < missingSim.length; i += 200) {
        const chunk = missingSim.slice(i, i + 200);
        try {
          const { data } = await sb.from('questions').select('id, part_id').in('id', chunk);
          (data || []).forEach((row) => {
            if (row && row.id) { SIM_PART_MAP[row.id] = row.part_id || ''; fetched = true; }
          });
        } catch (_) {}
      }
      if (fetched && gen === _partProgGen && typeof onDone === 'function') onDone();
    })();
  }

  function renderPartProgress() {
    const box = $('recPartProg');
    if (!box) return;
    if (!PARTS.length) {
      box.innerHTML = '<div class="empty">暂无板块数据</div>';
      return;
    }
    const { stats, missingSim } = computePartStats();
    box.innerHTML = PARTS.map((p) => {
      const o = stats[p.partId] || { t: 0, d: 0, ok: 0, no: 0 };
      const pct = o.t ? Math.min(100, Math.round(o.d / o.t * 100)) : 0;
      const judged = o.ok + o.no;
      const acc = judged ? Math.round(o.ok / judged * 100) : null;
      const accCls = acc === null ? '' : (acc >= 60 ? ' hi' : ' lo');
      return '<div class="prow">' +
        '<span class="pname">' + esc(p.partName) + '</span>' +
        '<span class="pbar"><span style="width:' + pct + '%"></span></span>' +
        '<span class="pval">' + o.d + ' / ' + (o.t || '—') + '（' + pct + '%）</span>' +
        '<span class="pacc' + accCls + '">正确率 ' + (acc !== null ? (acc + '%') : '—') + '</span>' +
      '</div>';
    }).join('');
    ensureSimPartIds(missingSim, () => { if (CURRENT_VIEW === 'record') renderPartProgress(); });
  }

  function renderRecord() {
    const st = recStats();
    const ks = Object.keys(REC);
    $('recStatGrid').innerHTML =
      '<div class="rstat p"><div class="v">' + st.done + '<small>题</small></div><div class="k">累计已完成</div></div>' +
      '<div class="rstat g"><div class="v">' + st.ok + '<small>题</small></div><div class="k">答对</div></div>' +
      '<div class="rstat r"><div class="v">' + st.no + '<small>题</small></div><div class="k">答错</div></div>' +
      '<div class="rstat b"><div class="v">' + st.rate + '<small>%</small></div><div class="k">正确率（不含看答案）</div></div>' +
      '<div class="rstat"><div class="v">' + st.today + '<small>题</small></div><div class="k">今日完成</div></div>' +
      '<div class="rstat"><div class="v">' + st.streak + '<small>天</small></div><div class="k">连续练习</div></div>' +
      '<div class="rstat"><div class="v">' + st.mainDone + '<small>/' + (st.totalMain || '—') + '</small></div><div class="k">题库覆盖（练习+模拟+自测）</div></div>' +
      '<div class="rstat"><div class="v">' + st.paperDone + '<small>题</small></div><div class="k">历年真题卷作答</div></div>';

    // 近 14 天练习量柱状图
    const cnt = {};
    for (const k in REC) {
      const t = REC[k] && REC[k].t;
      if (t) { const dk = dayKey(t); cnt[dk] = (cnt[dk] || 0) + 1; }
    }
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(base.getTime() - i * 86400000);
      const dk = dayKey(d.getTime());
      days.push({ k: dk, lab: _p2(d.getMonth() + 1) + '/' + _p2(d.getDate()), n: cnt[dk] || 0 });
    }
    const mx = Math.max(1, ...days.map((d) => d.n));
    $('recTrend').innerHTML = days.map((d) =>
      '<div class="tb' + (d.n ? '' : ' zero') + '" title="' + d.k + '：' + d.n + ' 题"><em>' + (d.n || '') + '</em><u style="height:' + (d.n ? Math.max(4, Math.round(d.n / mx * 54)) : 2) + 'px"></u><b>' + d.lab + '</b></div>'
    ).join('');

    // 各板块完成进度
    renderPartProgress();

    // 1) 可折叠：测验历史（分数强化 + 红绿区分合格/未合格）
    const revHist = HIST.slice().reverse();
    $('recHistCount').textContent = '（共 ' + revHist.length + ' 条）';
    if (revHist.length) {
      const h0 = revHist[0], p0 = histIsPass(h0);
      $('recHistPreview').innerHTML = '最新：' + esc(h0.title) + ' · <b class="hprev-sc ' + (p0 ? 'pass' : 'fail') + '">' + h0.score + '/' + h0.max + '分（' + (p0 ? '合格' : '未合格') + '）</b>';
    } else {
      $('recHistPreview').textContent = '暂无交卷记录';
    }
    $('recHistToggle').setAttribute('aria-expanded', _histOpen ? 'true' : 'false');
    $('recHistArrow').textContent = _histOpen ? '收起 ▴' : '展开 ▾';
    $('recHistBody').style.display = _histOpen ? 'block' : 'none';
    if (_histOpen) {
      const showH = revHist.slice(0, _histShown);
      $('recHist').innerHTML = showH.length
        ? showH.map((h) => {
          const pass = histIsPass(h);
          const cls = pass ? 'pass' : 'fail';
          const modeLabel = h.m === 'paper' ? '📜 历年真题' : '⏱️ 限时模考';
          const mp = (h.m === 'paper' || !h.m) ? findPaperForHist(h) : null;
          const goBtn = mp ? '<button class="cbtn" data-jumppaper="' + mp.paper_id + '" type="button">↩ 回到原卷</button>' : '';
          return '<div class="hrow ' + cls + '">' +
            '<div class="hsc ' + cls + '"><span class="num">' + h.score + '</span><span class="den">/' + h.max + '</span></div>' +
            '<div class="hmain">' +
              '<div class="htitle"><span class="hmode">' + modeLabel + '</span>' + esc(h.title) + '</div>' +
              '<div class="hsub"><span>答对 ' + h.correct + ' / ' + h.total + ' 题</span>' +
                '<span class="hbadge ' + cls + '">' + (pass ? '✓ 合格' : '✗ 未合格') + '</span>' +
                '<span class="hline">合格线 ' + histPassLine(h) + ' 分</span>' +
              '</div>' +
            '</div>' +
            '<div class="hright"><span class="htime">' + fmtTime(h.t) + '</span>' + goBtn + '</div>' +
          '</div>';
        }).join('')
        : '<div class="empty">暂无交卷历史</div>';
      $('recHistMoreBar').style.display = revHist.length > showH.length ? '' : 'none';
      $('recHistMore').textContent = '加载更多（还有 ' + (revHist.length - showH.length) + ' 条）';
    }

    // 2) 可折叠：已练习题目清单
    const sortedRecIds = ks.sort((a, b) => ((REC[b] && REC[b].t) || 0) - ((REC[a] && REC[a].t) || 0));
    $('recItemsCount').textContent = '（共 ' + sortedRecIds.length + ' 题）';
    $('recItemsPreview').textContent = sortedRecIds.length
      ? ('答对 ' + st.ok + ' · 答错 ' + st.no + ' · 点击展开查看明细')
      : '暂无作答记录';
    $('recItemsToggle').setAttribute('aria-expanded', _recItemsOpen ? 'true' : 'false');
    $('recItemsArrow').textContent = _recItemsOpen ? '收起 ▴' : '展开 ▾';
    $('recItemsBody').style.display = _recItemsOpen ? 'block' : 'none';
    if (_recItemsOpen) {
      renderRecItemsList(sortedRecIds);
    }
  }

  const POOL_LABEL = { cq: '章节练习', sim: '真题模拟', quiz: '章节自测', paper: '历年真题' };

  function flashScrollToQ(qid) {
    setTimeout(() => {
      const el = document.querySelector('.q[data-qid="' + qid + '"]');
      if (el) {
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1800);
      }
    }, 60);
  }

  async function jumpToQ(qid) {
    if (!qid) return;
    await ensureQsLoaded([qid]);
    const q = Q_STORE[qid];
    if (!q) {
      openVipModal('该题目可能属于会员专享内容或已被移除，开通会员后即可查看原题。');
      return;
    }
    if (q.pool === 'paper') {
      const meta = PAPERS.find((p) => p.paper_id === q.paper_id);
      if (!meta) { showToast('未找到对应的历年真题套卷', 'warn'); return; }
      if (!meta.is_free && !hasVip(SUBJ)) {
        openVipModal('「' + meta.title + '」为会员专享试卷，开通会员后可回到原题继续练习。');
        return;
      }
      showView('papers');
      await openPaper(meta);
      if (paperRun && paperRun.qs.length) {
        const idx = paperRun.qs.findIndex((x) => x.id === qid);
        paperRun.idx = idx >= 0 ? idx : 0;
        renderPaperQuestion();
        if (window.scrollTo) window.scrollTo(0, 0);
      }
      return;
    }
    if (q.pool === 'cq') {
      const chMeta = CATALOG.find((c) => c.ch_num === q.ch_num);
      if (chMeta && !chMeta.unlocked) {
        openVipModal('「第 ' + chMeta.ch_num + ' 章 ' + chMeta.title + '」为会员专享章节。');
        return;
      }
      CURRENT_VIEW = 'practice';
      document.querySelectorAll('section.view').forEach((s) => s.classList.toggle('on', s.id === 'practice'));
      document.querySelectorAll('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'practice'));
      document.querySelectorAll('#mobTabbar .mtab').forEach((b) => b.classList.toggle('active', b.dataset.view === 'practice'));
      closeSidebar();
      PRAC_STATUS = 'all';
      document.querySelectorAll('#practiceStatusSeg .seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.st === 'all'));
      if (q.part_id) $('practicePart').value = q.part_id;
      fillPracticeChapters();
      if (q.ch_num) $('practiceCh').value = String(q.ch_num);
      const qs = await fetchChapterCq(q.ch_num);
      const idx = qs.findIndex((x) => x.id === qid);
      PRAC_SHOWN = Math.max(60, idx >= 0 ? idx + 20 : 60);
      await renderPractice();
      flashScrollToQ(qid);
      return;
    }
    if (q.pool === 'sim') {
      CURRENT_VIEW = 'sim';
      document.querySelectorAll('section.view').forEach((s) => s.classList.toggle('on', s.id === 'sim'));
      document.querySelectorAll('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'sim'));
      document.querySelectorAll('#mobTabbar .mtab').forEach((b) => b.classList.toggle('active', b.dataset.view === 'sim'));
      closeSidebar();
      SIM_STATUS = 'all';
      document.querySelectorAll('#simStatusSeg .seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.st === 'all'));
      $('simPart').value = ''; $('simType').value = ''; $('simTech').value = '';
      const all = await fetchSimAll();
      const idx = all.findIndex((x) => x.id === qid);
      SIM_SHOWN = Math.max(60, idx >= 0 ? idx + 20 : 60);
      await renderSim();
      flashScrollToQ(qid);
      return;
    }
    if (q.pool === 'quiz') {
      const chMeta = CATALOG.find((c) => c.ch_num === q.ch_num);
      if (chMeta && !chMeta.unlocked) {
        openVipModal('「第 ' + chMeta.ch_num + ' 章 ' + chMeta.title + '」为会员专享讲义。');
        return;
      }
      CURRENT_VIEW = 'learn';
      document.querySelectorAll('section.view').forEach((s) => s.classList.toggle('on', s.id === 'learn'));
      document.querySelectorAll('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'learn'));
      closeSidebar();
      if (q.part_id) $('learnPart').value = q.part_id;
      renderLearn();
      const chEl = document.querySelector('#learnBody .ch[data-ch="' + q.ch_num + '"]');
      if (chEl && !chEl.classList.contains('open')) {
        await chEl.querySelector('.chh').onclick();
      }
      flashScrollToQ(qid);
    }
  }
  window.jumpToQ = jumpToQ;

  let _recItemsGen = 0;
  async function renderRecItemsList(sortedIds) {
    const gen = ++_recItemsGen;
    const box = $('recItemsList');
    if (!sortedIds.length) {
      box.innerHTML = '<div class="empty">暂无练习记录</div>';
      $('recItemsMoreBar').style.display = 'none';
      return;
    }
    const showIds = sortedIds.slice(0, _recItemsShown);
    box.innerHTML = '<div class="empty">正在加载题目明细…</div>';
    await ensureQsLoaded(showIds);
    if (gen !== _recItemsGen) return;
    const validIds = showIds.filter((id) => !!REC[id]);
    if (!validIds.length) {
      box.innerHTML = '<div class="empty">暂无练习记录</div>';
      $('recItemsMoreBar').style.display = 'none';
      return;
    }
    box.innerHTML = validIds.map((id) => {
      const r = REC[id], q = Q_STORE[id];
      const tagCls = r.r === 1 ? 'ok' : (r.r === 0 ? 'no' : 'rv');
      const mk = r.r === 1 ? '✓' : (r.r === 0 ? '✗' : '👁');
      const title = q ? esc((q.q || '').slice(0, 110)) + ((q.q || '').length > 110 ? '…' : '') : esc(id);
      let locTxt = '';
      if (q) {
        if (q.pool === 'paper') {
          const pm = PAPERS.find((p) => p.paper_id === q.paper_id);
          locTxt = '历年真题' + (pm ? ' · ' + esc(pm.title) : '') + (q.paper_no ? ' · 第' + q.paper_no + '题' : '');
        } else {
          const part = PARTS.find((p) => p.partId === q.part_id);
          locTxt = (POOL_LABEL[q.pool] || '') + (part ? ' · ' + esc(part.partName) : '') + (q.ch_num ? ' · 第' + q.ch_num + '章' : '');
        }
      }
      const yours = isAnswered(r.a) ? ansLetters(r.a) : '—';
      const right = q ? ansLetters(q.answer) : '—';
      const scHtml = (q && typeof r.sc === 'number')
        ? ('<span>得分 <b>' + r.sc + ' / ' + qFullScore(q) + ' 分</b>' + (r.sc > 0 && r.r === 0 ? '（少选）' : '') + '</span>')
        : '';
      return '<div class="recrow ' + tagCls + '">' +
        '<span class="rmk">' + mk + '</span>' +
        '<div class="rmain">' +
          '<div class="rq-stem">' + title + '</div>' +
          '<div class="rmeta">' +
            (locTxt ? '<span>' + locTxt + '</span>' : '') +
            '<span>你的答案 <b class="ansmini' + (r.r === 1 ? '' : ' no') + '">' + yours + '</b></span>' +
            '<span>正确答案 <b class="ansmini">' + right + '</b></span>' +
            scHtml +
            '<span>' + fmtTime(r.t) + '</span>' +
          '</div>' +
        '</div>' +
        '<span class="rgo"><button class="cbtn" data-jumpid="' + esc(id) + '" type="button">↩ 回到原题</button></span>' +
      '</div>';
    }).join('');
    $('recItemsMoreBar').style.display = sortedIds.length > showIds.length ? '' : 'none';
    $('recItemsMore').textContent = '加载更多（还有 ' + (sortedIds.length - showIds.length) + ' 题）';
  }

  function renderScoring() {
    const boxes = [
      '<div class="sr-box"><h3>① 单项选择题（每题 1 分）</h3><p>每题 4 个选项，仅 1 个最符合题意。选对得 1 分，错选或不选得 0 分。</p></div>',
      '<div class="sr-box"><h3>② 多项选择题（每题 2 分）</h3><p>每题 5 个选项，至少 2 个符合题意且至少 1 个错项。全部选对得 2 分；错选/多选得 0 分；少选时所选每个正确项得 <b>0.5 分</b>。</p></div>'
    ];
    if (SUBJ === 'hr') {
      boxes.push('<div class="sr-box" style="grid-column:1/-1"><h3>③ 案例分析题 · 不定项选择题（每题 2 分）</h3><p>仅人力资源科目考查。无论实质为单选还是多选，满分统一为 2 分：实质单选选对得 2 分、错选 0 分；实质多选全对得 2 分、错选/多选 0 分、少选每个正确项得 <b>0.5 分</b>。</p></div>');
    }
    $('scoringGrid').innerHTML = boxes.join('');
  }

  function renderVipPage() {
    $('vipStatusGrid').innerHTML = [
      [ACCESS.email || (SESSION && SESSION.user && SESSION.user.email) || '—', '当前账号'],
      [ACCESS.eb_active ? ('有效至 ' + fmtDate(ACCESS.eb_expires_at)) : '免费试刷版', '📘 经济基础知识'],
      [ACCESS.hr_active ? ('有效至 ' + fmtDate(ACCESS.hr_expires_at)) : '免费试刷版', '📗 人力资源管理'],
      ['最多 ' + (CFG.MAX_DEVICES || 2) + ' 台', '同时在线设备上限']
    ].map((c) => '<div class="rstat"><div class="v" style="font-size:17px">' + esc(c[0]) + '</div><div class="k">' + c[1] + '</div></div>').join('');
    $('vipPurchaseGuide').textContent = CFG.PURCHASE_GUIDE || '';
    $('plansGrid').innerHTML = (CFG.PLANS || []).map((p) =>
      '<div class="plan-card' + (p.highlight ? ' hl' : '') + '"><span class="ptag">' + esc(p.tag || '') + '</span>' +
      '<div style="font-weight:700;font-size:16px">' + esc(p.name) + '</div>' +
      '<div style="font-size:12px;color:var(--muted)">' + esc(p.subject) + '</div>' +
      '<div class="pprice">' + esc(p.price) + '</div>' +
      '<ul>' + (p.perks || []).map((k) => '<li>' + esc(k) + '</li>').join('') + '</ul></div>'
    ).join('');
  }

  async function renderAdmin() {
    if (ACCESS.role !== 'admin') return;
    $('adminStatGrid').innerHTML = '<div class="empty">加载统计中…</div>';
    try {
      const { data, error } = await sb.rpc('admin_stats');
      if (error) throw error;
      $('adminStatGrid').innerHTML = [
        [data.total_users, '注册用户总数'],
        [data.active_subs, '有效付费会员'],
        [data.used_codes + ' / ' + data.total_codes, '已核销 / 总兑换码'],
        [data.eb_questions, '经济基础入库题量'],
        [data.hr_questions, '人力资源入库题量']
      ].map((c) => '<div class="rstat"><div class="v">' + c[0] + '</div><div class="k">' + c[1] + '</div></div>').join('');
    } catch (e) {
      $('adminStatGrid').innerHTML = '<div class="empty">加载失败：' + esc(e.message || e) + '</div>';
    }
  }

  function renderCurrentView() {
    if (CURRENT_VIEW === 'home') renderHome();
    else if (CURRENT_VIEW === 'learn') renderLearn();
    else if (CURRENT_VIEW === 'practice') { fillPracticeChapters(); renderPractice(); }
    else if (CURRENT_VIEW === 'sim') renderSim();
    else if (CURRENT_VIEW === 'papers') renderPapersList();
    else if (CURRENT_VIEW === 'exam') renderExamConfig();
    else if (CURRENT_VIEW === 'wrong') renderCollection('wrong');
    else if (CURRENT_VIEW === 'fav') renderCollection('fav');
    else if (CURRENT_VIEW === 'record') renderRecord();
    else if (CURRENT_VIEW === 'scoring') renderScoring();
    else if (CURRENT_VIEW === 'vip') renderVipPage();
    else if (CURRENT_VIEW === 'admin') renderAdmin();
  }

  function showView(v) {
    if (v !== 'exam' && examState && !examState.submitted) {
      if (!confirm('模考正在进行中，离开将放弃本次模考进度，确定离开吗？')) return;
      if (examState.timer) clearInterval(examState.timer);
      examState = null;
    }
    CURRENT_VIEW = v;
    document.querySelectorAll('section.view').forEach((s) => s.classList.toggle('on', s.id === v));
    document.querySelectorAll('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    document.querySelectorAll('#mobTabbar .mtab').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    closeSidebar();
    renderCurrentView();
  }
  window.showView = showView;

  // ---------------- 认证门禁与启动 ----------------
  function gateMsg(msg, ok) {
    const el = $('gateMsg');
    el.textContent = msg || '';
    el.className = 'gate-msg' + (ok ? ' ok' : '');
  }
  function gateShow(which) {
    ['Login', 'Signup', 'Forgot', 'Recovery'].forEach((n) => {
      $('form' + n).style.display = (n.toLowerCase() === which) ? '' : 'none';
    });
    $('gateTabs').style.display = (which === 'login' || which === 'signup') ? '' : 'none';
    $('tabLogin').classList.toggle('on', which === 'login');
    $('tabSignup').classList.toggle('on', which === 'signup');
    gateMsg('', false);
  }
  function showGate(msg) {
    document.body.classList.add('locked');
    $('authGate').classList.remove('hidden');
    if (msg) gateMsg(msg, false);
  }
  function showApp() {
    document.body.classList.remove('locked');
    $('authGate').classList.add('hidden');
  }

  async function enterSession(session) {
    SESSION = session;
    $('acctMail').textContent = '当前账号：' + ((session.user && session.user.email) || '—');
    loadLocalState();
    showApp();
    // 注册设备（限制最多 MAX_DEVICES 台同时在线）
    try {
      await sb.rpc('register_device', {
        p_device_id: DEVICE_ID,
        p_label: (navigator.userAgent || '').slice(0, 60),
        p_max_devices: CFG.MAX_DEVICES || 2
      });
    } catch (_) {}
    await Promise.all([refreshCatalogAndAccess(), syncPull()]);
    showView('home');
  }

  async function forceSignOut(reason) {
    try { if (sb) await sb.auth.signOut(); } catch (_) {}
    SESSION = null;
    ACCESS = { logged_in: false, role: 'user', eb_active: false, hr_active: false };
    REC = {}; HIST = []; MASTER = {}; WRONG = {}; FAV = {}; DEL = emptyDel();
    showGate(reason || '已退出登录');
  }

  function applySubjectChrome() {
    $('platformTitle').textContent = '中级经济师备考系统 · 《' + SCFG.name + '》';
    $('brandSub').textContent = SCFG.icon + ' ' + SCFG.short + ' · ' + SCFG.partWord + ' ' + SCFG.chapterCount + ' 章';
    $('subjEb').classList.toggle('on', SUBJ === 'eb');
    $('subjHr').classList.toggle('on', SUBJ === 'hr');
  }

  function closeSidebar() {
    $('sidebar').classList.remove('open');
    $('sbOverlay').classList.remove('show');
  }

  function bindEvents() {
    $('hamb').onclick = () => { $('sidebar').classList.add('open'); $('sbOverlay').classList.add('show'); };
    $('sbOverlay').onclick = closeSidebar;
    document.querySelectorAll('.navbtn').forEach((b) => { b.onclick = () => showView(b.dataset.view); });
    document.querySelectorAll('#mobTabbar .mtab').forEach((b) => { b.onclick = () => showView(b.dataset.view); });

    // 深色护眼模式切换
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    $('themeToggle').onclick = () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      showToast(next === 'dark' ? '🌙 已开启夜间护眼模式' : '☀️ 已切换为日间模式', 'ok');
    };

    // 首页倒计时目标弹窗 & 继续上次刷题
    $('heroGoalBtn').onclick = () => {
      const g = loadGoals();
      $('goalExamDate').value = g.examDate;
      $('goalDailyTarget').value = String(g.dailyTarget);
      $('goalModal').classList.remove('hidden');
    };
    $('goalModalClose').onclick = () => $('goalModal').classList.add('hidden');
    $('goalSaveBtn').onclick = () => {
      const dt = ($('goalExamDate').value || '').trim();
      const target = Math.max(5, Math.min(300, Math.round(+$('goalDailyTarget').value || 30)));
      const g = { examDate: /^\d{4}-\d{2}-\d{2}$/.test(dt) ? dt : defaultExamDateStr(), dailyTarget: target };
      saveGoals(g);
      $('goalModal').classList.add('hidden');
      renderHomeHero(recStats());
      showToast('备考目标已保存 ✓', 'ok');
    };
    $('heroResumeBtn').onclick = async () => {
      const ks = Object.keys(REC);
      if (!ks.length) { showView('practice'); return; }
      ks.sort((a, b) => ((REC[b] && REC[b].t) || 0) - ((REC[a] && REC[a].t) || 0));
      await jumpToQ(ks[0]);
    };

    // 章节练习 & 模拟题状态筛选（全部 / 未做 / 做错）
    document.querySelectorAll('#practiceStatusSeg .seg-btn').forEach((b) => {
      b.onclick = () => {
        PRAC_STATUS = b.dataset.st || 'all';
        PRAC_SHOWN = 60;
        document.querySelectorAll('#practiceStatusSeg .seg-btn').forEach((x) => x.classList.toggle('on', x === b));
        renderPractice();
      };
    });
    document.querySelectorAll('#simStatusSeg .seg-btn').forEach((b) => {
      b.onclick = () => {
        SIM_STATUS = b.dataset.st || 'all';
        SIM_SHOWN = 60;
        document.querySelectorAll('#simStatusSeg .seg-btn').forEach((x) => x.classList.toggle('on', x === b));
        renderSim();
      };
    });

    // 手机端答题卡弹出抽屉
    $('paperSheetBtn').onclick = () => $('paperPaletteSheet').classList.toggle('open');
    $('paperSheetClose').onclick = () => $('paperPaletteSheet').classList.remove('open');
    $('examSheetBtn').onclick = () => $('examPaletteSheet').classList.toggle('open');
    $('examSheetClose').onclick = () => $('examPaletteSheet').classList.remove('open');

    // 错题专练按钮
    $('wDrillStart').onclick = startWrongDrill;
    $('wdQuit').onclick = () => renderCollection('wrong');
    $('wdPrev').onclick = () => { if (wrongDrill && wrongDrill.idx > 0) { wrongDrill.idx--; renderWrongDrillQuestion(); } };
    $('wdNext').onclick = () => {
      if (!wrongDrill) return;
      if (wrongDrill.idx < wrongDrill.qs.length - 1) { wrongDrill.idx++; renderWrongDrillQuestion(); }
      else finishWrongDrill();
    };

    // 返回顶部悬浮按钮
    const bt = $('backToTop');
    if (bt) {
      window.addEventListener('scroll', () => {
        const y = window.scrollY || document.documentElement.scrollTop || 0;
        bt.classList.toggle('show', y > 360);
      }, { passive: true });
      bt.onclick = () => { if (window.scrollTo) window.scrollTo({ top: 0, behavior: 'smooth' }); };
    }
    document.querySelectorAll('.subj-btn').forEach((b) => {
      b.onclick = () => {
        const t = b.dataset.subject;
        if (t !== SUBJ) {
          try { localStorage.setItem('eb_subject_v1', t); } catch (_) {}
          location.href = location.pathname + '?subject=' + t;
        }
      };
    });
    $('topVipPill').onclick = () => showView('vip');
    $('vipModalClose').onclick = closeVipModal;
    $('modalGoVipPage').onclick = () => { closeVipModal(); showView('vip'); };
    $('modalRedeemBtn').onclick = () => redeemCode('modalRedeemCode', 'modalRedeemMsg');
    $('vipRedeemBtn').onclick = () => redeemCode('vipRedeemCode', 'vipRedeemMsg');

    $('learnPart').onchange = renderLearn;
    $('practicePart').onchange = () => { PRAC_SHOWN = 60; fillPracticeChapters(); renderPractice(); };
    $('practiceCh').onchange = () => { PRAC_SHOWN = 60; renderPractice(); };
    $('practiceMore').onclick = () => { PRAC_SHOWN += 60; renderPractice(); };

    ['simPart', 'simType', 'simTech'].forEach((id) => { $(id).onchange = () => { SIM_SHOWN = 60; renderSim(); }; });
    $('simReset').onclick = () => {
      $('simPart').value = ''; $('simType').value = ''; $('simTech').value = '';
      SIM_STATUS = 'all';
      document.querySelectorAll('#simStatusSeg .seg-btn').forEach((x) => x.classList.toggle('on', x.dataset.st === 'all'));
      SIM_SHOWN = 60; renderSim();
    };
    $('simMore').onclick = () => { SIM_SHOWN += 60; renderSim(); };

    $('paperPrev').onclick = () => { if (paperRun && paperRun.idx > 0) { paperRun.idx--; renderPaperQuestion(); } };
    $('paperNext').onclick = () => { if (paperRun && paperRun.idx < paperRun.qs.length - 1) { paperRun.idx++; renderPaperQuestion(); } };
    $('paperSubmit').onclick = finalizePaper;
    $('paperQuit').onclick = () => {
      const lastPid = paperRun && paperRun.meta && paperRun.meta.paper_id;
      paperRun = null;
      renderPapersList();
      if (lastPid != null) {
        setTimeout(() => {
          const el = document.querySelector('#papersCards .pcard[data-pid="' + lastPid + '"]');
          if (el) {
            if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.add('flash');
            setTimeout(() => el.classList.remove('flash'), 1800);
          }
        }, 50);
      }
    };

    $('examStart').onclick = startExam;
    $('examPrev').onclick = () => { if (examState && examState.idx > 0) { examState.idx--; renderExamQuestion(); } };
    $('examNext').onclick = () => { if (examState && examState.idx < examState.qs.length - 1) { examState.idx++; renderExamQuestion(); } };
    $('examSubmitBtn').onclick = () => finalizeExam(false);
    $('examQuitBtn').onclick = () => {
      if (!confirm('确定退出本次模考？进度将不保存。')) return;
      if (examState && examState.timer) clearInterval(examState.timer);
      examState = null; renderExamConfig();
    };

    $('wKw').oninput = () => renderCollection('wrong');
    $('fKw').oninput = () => renderCollection('fav');
    $('wClear').onclick = async () => {
      if (!confirm('确定清空错题本？')) return;
      const now = Date.now();
      Object.keys(WRONG).forEach((k) => { DEL.wrong[k] = now; });
      DEL.wrongClearAt = now;
      WRONG = {};
      if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
      saveLocalState(); updateBadgesAndProgress(); renderCollection('wrong');
      await syncPush();
    };
    $('fClear').onclick = async () => {
      if (!confirm('确定清空收藏？')) return;
      const now = Date.now();
      Object.keys(FAV).forEach((k) => { DEL.fav[k] = now; });
      DEL.favClearAt = now;
      FAV = {};
      if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
      saveLocalState(); updateBadgesAndProgress(); renderCollection('fav');
      await syncPush();
    };
    $('recHistToggle').onclick = () => { _histOpen = !_histOpen; _histShown = 20; renderRecord(); };
    $('recHistMore').onclick = () => { _histShown += 20; renderRecord(); };
    $('recItemsToggle').onclick = () => { _recItemsOpen = !_recItemsOpen; _recItemsShown = 20; renderRecord(); };
    $('recItemsMore').onclick = () => { _recItemsShown += 20; renderRecord(); };
    $('recSyncNow').onclick = async () => { await syncPush(); showToast('已同步到云端 ✓', 'ok'); };
    $('recExport').onclick = () => {
      const data = { app: CFG.APP_NAME, subject: SUBJ, exportedAt: new Date().toISOString(), rec: REC, hist: HIST, master: MASTER, wrong: WRONG, fav: FAV };
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = '备考备份_' + SUBJ + '_' + fmtDate(Date.now()) + '.json';
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 100);
      showToast('备份 JSON 已导出 ✓', 'ok');
    };
    $('recImportBtn').onclick = () => $('recImportFile').click();
    $('recImportFile').onchange = () => {
      const f = $('recImportFile').files && $('recImportFile').files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = async () => {
        try {
          const d = JSON.parse(fr.result);
          // 显式导入备份时清除旧的清空水位线与对应条目墓碑，确保用户主动导入的历史能恢复
          DEL.recClearAt = 0; DEL.histClearAt = 0; DEL.wrongClearAt = 0; DEL.favClearAt = 0;
          if (d && d.rec) Object.keys(d.rec).forEach((k) => { delete DEL.rec[k]; });
          if (d && d.wrong) Object.keys(d.wrong).forEach((k) => { delete DEL.wrong[k]; });
          if (d && d.fav) Object.keys(d.fav).forEach((k) => { delete DEL.fav[k]; });
          mergePayload(d);
          saveLocalState(); updateBadgesAndProgress(); renderRecord();
          await syncPush();
          showToast('备份导入并已同步云端 ✓', 'ok');
        } catch (e) { showToast('导入失败：' + e.message, 'err'); }
      };
      fr.readAsText(f);
      $('recImportFile').value = '';
    };
    $('recClear').onclick = async () => {
      if (!confirm('确定清空本科目全部练习记录与交卷历史？（将同时清空云端本科目记录）')) return;
      const btn = $('recClear');
      if (btn) btn.disabled = true;
      try {
        const now = Date.now();
        Object.keys(REC).forEach((k) => { DEL.rec[k] = now; });
        DEL.recClearAt = now;
        DEL.histClearAt = now;
        REC = {}; HIST = [];
        if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
        saveLocalState(); updateBadgesAndProgress(); renderRecord();
        await syncPush();
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    // 认证表单
    $('tabLogin').onclick = () => gateShow('login');
    $('tabSignup').onclick = () => gateShow('signup');
    $('btnGoForgot').onclick = () => gateShow('forgot');
    $('btnBackLogin').onclick = () => gateShow('login');

    $('btnLogin').onclick = async () => {
      if (!sb) return;
      const email = ($('loginEmail').value || '').trim(), password = $('loginPwd').value || '';
      if (!email || !password) { gateMsg('请输入邮箱和密码', false); return; }
      gateMsg('登录中…', true);
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error || !data.session) { gateMsg('账号或密码错误，或邮箱尚未验证', false); return; }
      await enterSession(data.session);
    };
    $('loginPwd').onkeydown = (e) => { if (e.key === 'Enter') $('btnLogin').click(); };

    $('btnSignup').onclick = async () => {
      if (!sb) return;
      const email = ($('suEmail').value || '').trim(), p1 = $('suPwd').value || '', p2 = $('suPwd2').value || '';
      if (!email || p1.length < 6 || p1 !== p2) { gateMsg('请填写有效邮箱，密码至少 6 位且两次一致', false); return; }
      gateMsg('正在注册…', true);
      const { data, error } = await sb.auth.signUp({ email, password: p1, options: { emailRedirectTo: location.origin + location.pathname } });
      if (error) { gateMsg('注册失败：' + error.message, false); return; }
      if (data.session) { await enterSession(data.session); }
      else { gateMsg('注册成功！请前往邮箱查收验证邮件，完成验证后即可登录。', true); }
    };

    $('btnSendReset').onclick = async () => {
      if (!sb) return;
      const email = ($('fpEmail').value || '').trim();
      if (!email) { gateMsg('请输入注册邮箱', false); return; }
      gateMsg('正在发送重置邮件…', true);
      await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      gateMsg('若该邮箱已注册，密码重置链接已发送，请查收邮件。', true);
    };

    $('btnApplyRecovery').onclick = async () => {
      if (!sb) return;
      const p1 = $('recPwd').value || '', p2 = $('recPwd2').value || '';
      if (p1.length < 6 || p1 !== p2) { gateMsg('新密码至少 6 位且两次一致', false); return; }
      const { error } = await sb.auth.updateUser({ password: p1 });
      if (error) { gateMsg('重置失败：' + error.message, false); return; }
      await sb.auth.signOut();
      gateShow('login');
      gateMsg('密码已重置，请用新密码登录', true);
    };

    $('pfPwdBtn').onclick = async () => {
      const p1 = $('pfNew').value || '', p2 = $('pfNew2').value || '', m = $('pfPwdMsg');
      if (p1.length < 6 || p1 !== p2) { m.textContent = '新密码至少 6 位且两次一致'; m.className = 'gate-msg'; return; }
      const { error } = await sb.auth.updateUser({ password: p1 });
      if (error) { m.textContent = '修改失败：' + error.message; m.className = 'gate-msg'; return; }
      $('pfNew').value = ''; $('pfNew2').value = '';
      m.textContent = '密码已更新，下次登录请使用新密码。'; m.className = 'gate-msg ok';
    };

    $('acctLogout').onclick = () => forceSignOut('已退出登录');

    // 运营后台
    $('adminRefreshBtn').onclick = renderAdmin;
    $('admGenBtn').onclick = async () => {
      const msg = $('admMsg'), out = $('admCodeOut'), cp = $('admCopyBtn');
      msg.textContent = '正在生成…'; msg.className = 'gate-msg ok';
      try {
        const { data, error } = await sb.rpc('admin_generate_codes', {
          p_subject: $('admSubj').value,
          p_days: +$('admDays').value,
          p_count: +$('admCount').value,
          p_plan_name: $('admSubj').selectedOptions[0].textContent,
          p_note: $('admNote').value || ''
        });
        if (error) throw error;
        const txt = (data || []).map((r) => r.code).join('\n');
        out.textContent = txt; out.style.display = 'block'; cp.style.display = '';
        msg.textContent = '已成功生成 ' + (data || []).length + ' 个兑换码！';
        renderAdmin();
      } catch (e) {
        msg.textContent = '生成失败：' + (e.message || e); msg.className = 'gate-msg';
      }
    };
    $('admCopyBtn').onclick = () => {
      navigator.clipboard && navigator.clipboard.writeText($('admCodeOut').textContent || '')
        .then(() => { $('admMsg').textContent = '已复制到剪贴板 ✓'; });
    };

    // 键盘快捷键：← / → 翻题、A-E / 1-5 选选项、Enter 提交判分
    document.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = e.key;
      const optIdx = { a: 0, b: 1, c: 2, d: 3, e: 4, '1': 0, '2': 1, '3': 2, '4': 3, '5': 4 }[key.toLowerCase()];

      if (CURRENT_VIEW === 'exam' && examState && !examState.submitted) {
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
          e.preventDefault(); $(key === 'ArrowLeft' ? 'examPrev' : 'examNext').click();
        } else if (optIdx !== undefined) {
          const el = $('examMain').querySelector('.eopt[data-i="' + optIdx + '"]');
          if (el) { e.preventDefault(); el.click(); }
        }
      } else if (CURRENT_VIEW === 'papers' && paperRun && !paperRun.submitted) {
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
          e.preventDefault(); $(key === 'ArrowLeft' ? 'paperPrev' : 'paperNext').click();
        } else if (optIdx !== undefined && !paperRun.done[paperRun.idx]) {
          const el = $('papersMain').querySelector('.eopt[data-i="' + optIdx + '"]');
          if (el) { e.preventDefault(); el.click(); }
        } else if (key === 'Enter' && !paperRun.done[paperRun.idx]) {
          const jb = $('pJudgeBtn');
          if (jb && !jb.disabled) { e.preventDefault(); jb.click(); }
        }
      } else if (CURRENT_VIEW === 'wrong' && wrongDrill) {
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
          e.preventDefault(); $(key === 'ArrowLeft' ? 'wdPrev' : 'wdNext').click();
        } else if (optIdx !== undefined && !wrongDrill.done[wrongDrill.idx]) {
          const el = $('wdMain').querySelector('.eopt[data-i="' + optIdx + '"]');
          if (el) { e.preventDefault(); el.click(); }
        } else if (key === 'Enter' && !wrongDrill.done[wrongDrill.idx]) {
          const jb = $('wdJudgeBtn');
          if (jb && !jb.disabled) { e.preventDefault(); jb.click(); }
        }
      }
    });

    // 切后台 / 关页前立即补传未同步进度；回前台复核设备、校准模考倒计时并自动拉取跨端新进度
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushSyncNow();
        return;
      }
      if (document.visibilityState !== 'visible') return;
      if (examState && !examState.submitted) tickExamTimer();
      if (sb && SESSION) {
        sb.rpc('check_device', { p_device_id: DEVICE_ID }).then(({ data }) => {
          if (data === false) forceSignOut('账号已在其他设备登录（超出同时在线上限），本设备已安全退出。');
        }).catch(() => {});
        if (!_syncDirty && Date.now() - _lastPullAt > 5000) {
          syncPull().then(() => {
            if (['home', 'record', 'wrong', 'fav'].includes(CURRENT_VIEW)) renderCurrentView();
          }).catch(() => {});
        }
      }
    });
    window.addEventListener('pagehide', flushSyncNow);
    window.addEventListener('beforeunload', flushSyncNow);
  }

  async function boot() {
    applySubjectChrome();
    bindEvents();

    const unconfigured = !CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes('YOUR_PROJECT_REF') || !CFG.SUPABASE_ANON_KEY || CFG.SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');
    if (unconfigured || !window.supabase) {
      $('configWarn').style.display = 'block';
      $('configWarn').textContent = !window.supabase
        ? 'Supabase SDK 未加载，请检查网络连接。'
        : '尚未配置 Supabase：请编辑 public/config.js 填入 SUPABASE_URL 与 SUPABASE_ANON_KEY。';
      showGate();
      return;
    }

    sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    sb.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') { showGate(); gateShow('recovery'); }
      else if (event === 'SIGNED_OUT' && SESSION) { forceSignOut('登录状态已退出'); }
    });

    const { data } = await sb.auth.getSession();
    if (data && data.session) {
      await enterSession(data.session);
    } else {
      showGate();
    }

    // 注册 PWA Service Worker
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(() => {});
    }
  }

  // 暴露少量纯函数用于自动化测试校验
  window.__APP_TEST__ = { qScoreDetail, qFullScore, fmtExplain, mergePayload };
  boot();
})();
