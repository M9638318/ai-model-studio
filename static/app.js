/* ============================================================
   AI 模型控制台 · 前端逻辑
   ============================================================ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const DEFAULT_PARAMS = {
  temperature: 0.7, top_p: 0.9, max_tokens: 2048,
  frequency_penalty: 0, presence_penalty: 0, seed: 0,
  stop: '', context_turns: 12, reasoning_effort: 'medium',
  system_prompt: '你是一个专业、严谨、乐于助人的 AI 助手。回答请使用与用户相同的语言，条理清晰，善用 Markdown。',
  stream: true
};

const FALLBACK_MODELS = [
  {id:'openai/gpt-4o',name:'OpenAI: GPT-4o',vendor:'openai',vendor_cn:'OpenAI',params:'未公开',params_value:null,context:128000,context_label:'125K',reasoning:false,reasoning_levels:[],vision:true,audio:true,video:false,file:false,tools:true,open:false,price_in:2.5,price_out:10,price_label:'$2.50 / $10.00',release:'2024-05',desc:'离线参考条目：原生多模态模型。联网后可同步全网实时模型库。',features:['工具调用'],source:'curated',local:false,endpoint:'',quant:'',size:''},
  {id:'deepseek/deepseek-r1',name:'DeepSeek: R1',vendor:'deepseek',vendor_cn:'深度求索 DeepSeek',params:'671B 总参 / 37B 激活',params_value:671,context:131072,context_label:'128K',reasoning:true,reasoning_levels:[],vision:false,audio:false,video:false,file:false,tools:false,open:true,price_in:0.5,price_out:2.2,price_label:'$0.50 / $2.20',release:'2025-01',desc:'离线参考条目：开源推理模型。',features:['思维链输出'],source:'curated',local:false,endpoint:'',quant:'',size:''},
  {id:'qwen/qwen3-8b',name:'Qwen3 8B',vendor:'qwen',vendor_cn:'阿里 · 通义千问',params:'8B 总参',params_value:8,context:131072,context_label:'128K',reasoning:true,reasoning_levels:[],vision:false,audio:false,video:false,file:false,tools:true,open:true,price_in:0.05,price_out:0.2,price_label:'$0.05 / $0.20',release:'2025-04',desc:'离线参考条目：适合本地部署的轻量模型。',features:['工具调用'],source:'curated',local:false,endpoint:'',quant:'',size:''}
];

const state = {
  view: 'chat', theme: 'dark', settings: null, models: [], modelMeta: {},
  favorites: [], conversations: [], currentId: null, messages: [],
  filters: { caps: new Set(), params: '', context: 0, vendor: '', q: '', sort: 'default', layout: 'cards' },
  compare: [], local: { endpoints: [], pull: {} }, images: [], reasoning: false,
  streaming: false, controller: null, streamCtx: null, backendOk: true,
  saveTimer: null, pullTimer: null
};

/* ---------------- 通用工具 ---------------- */
async function api(path, options = {}) {
  const opt = Object.assign({ headers: { 'Content-Type': 'application/json' } }, options);
  if (opt.body && typeof opt.body !== 'string') opt.body = JSON.stringify(opt.body);
  const res = await fetch(path, opt);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch (e) {}
    throw new Error(msg);
  }
  return res.json();
}
function toast(msg, type = 'info', ms = 3200) {
  const icons = { info: 'i-info', ok: 'i-check', err: 'i-alert', warn: 'i-alert' };
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<svg><use href="#${icons[type] || 'i-info'}"/></svg><span>${esc(msg)}</span>`;
  $('#toastStack').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(20px)'; el.style.transition = '.25s'; setTimeout(() => el.remove(), 260); }, ms);
}
function fmtTime(ts) {
  const d = new Date((ts || Date.now() / 1000) * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function fmtCtx(n) {
  if (!n) return '—';
  if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  return Math.round(n / 1024) + 'K';
}
function initialOf(m) {
  const n = (m && (m.name || m.id)) || '?';
  return (n.replace(/^[^:]+:\s*/, '').trim()[0] || '?').toUpperCase();
}
function modelById(id) { return state.models.find(m => m.id === id); }

/* ---------------- 弹层 ---------------- */
function openModal(title, bodyHtml, footHtml, onOpen) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalFoot').innerHTML = footHtml || '<button class="btn ghost" data-close>关闭</button>';
  $('#overlay').classList.add('show');
  $('#modal').classList.add('show');
  $$('[data-close]', $('#modalFoot')).forEach(b => b.onclick = closeLayers);
  if (onOpen) onOpen();
}
function closeLayers() {
  $('#overlay').classList.remove('show');
  $('#modal').classList.remove('show');
  $('#drawer').classList.remove('show');
  $('#modelPopover').classList.remove('show');
}
function confirmModal(title, text, onYes) {
  openModal(title, `<div style="color:var(--text2);line-height:1.7">${esc(text)}</div>`,
    '<button class="btn ghost" data-close>取消</button><button class="btn primary" id="confirmYes">确认</button>');
  $('#confirmYes').onclick = () => { closeLayers(); onYes(); };
}
function openDrawer() { $('#overlay').classList.add('show'); $('#drawer').classList.add('show'); renderCompare(); }

/* ---------------- Markdown 渲染（零依赖） ---------------- */
function inline(s) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (m, c) => { codes.push(c); return `\u0001C${codes.length - 1}\u0001`; });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/\u0001C(\d+)\u0001/g, (m, i) => `<code>${codes[+i]}</code>`);
  return s;
}
function md2html(src) {
  let text = String(src || '');
  // 流式过程中代码块可能尚未闭合，先补一个临时闭合标记
  if ((text.match(/```/g) || []).length % 2 === 1) text += '\n```';
  const blocks = [];
  text = text.replace(/```([\w+#.-]*)\n([\s\S]*?)```/g, (m, lang, code) => {
    blocks.push({ lang: lang || 'code', code });
    return `\u0000B${blocks.length - 1}\u0000`;
  });
  const lines = esc(text).split('\n');
  let html = '', para = [], listType = null;
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join('<br>'))}</p>`; para = []; } };
  const closeList = () => { if (listType) { html += `</${listType}>`; listType = null; } };
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i], line = raw.trim();
    if (/^\u0000B\d+\u0000$/.test(line)) { flushPara(); closeList(); html += line; i++; continue; }
    if (!line) { flushPara(); closeList(); i++; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flushPara(); closeList(); const n = h[1].length; html += `<h${n}>${inline(h[2])}</h${n}>`; i++; continue; }
    if (/^(---+|___+|\*\*\*+)$/.test(line)) { flushPara(); closeList(); html += '<hr>'; i++; continue; }
    if (/^&gt;\s?/.test(line)) { flushPara(); closeList(); html += `<blockquote>${inline(line.replace(/^&gt;\s?/, ''))}</blockquote>`; i++; continue; }
    if (line.startsWith('|') && line.endsWith('|')) {
      flushPara(); closeList();
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        rows.push(lines[i].trim().slice(1, -1).split('|').map(c => c.trim())); i++;
      }
      if (rows.length > 1 && /^:?-{2,}:?$/.test((rows[1][0] || '').replace(/\s/g, ''))) {
        let t = '<table><thead><tr>' + rows[0].map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
        for (let r = 2; r < rows.length; r++) t += '<tr>' + rows[r].map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
        html += t + '</tbody></table>';
      } else {
        rows.forEach(r => { html += `<p>${inline(r.join(' · '))}</p>`; });
      }
      continue;
    }
    const ul = line.match(/^[-*+]\s+(.*)$/), ol = line.match(/^\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const want = ul ? 'ul' : 'ol';
      if (listType !== want) { closeList(); html += `<${want}>`; listType = want; }
      html += `<li>${inline((ul || ol)[1])}</li>`; i++; continue;
    }
    closeList(); para.push(line); i++;
  }
  flushPara(); closeList();
  html = html.replace(/\u0000B(\d+)\u0000/g, (m, k) => {
    const b = blocks[+k];
    return `<pre><div class="code-head"><span>${esc(b.lang)}</span></div><code>${esc(b.code)}</code></pre>`;
  });
  return html;
}
function enhanceCodeBlocks(root) {
  $$('pre', root).forEach(pre => {
    if (pre.querySelector('.code-copy')) return;
    const head = $('.code-head', pre);
    const btn = document.createElement('button');
    btn.className = 'code-copy'; btn.textContent = '复制';
    btn.onclick = () => { navigator.clipboard.writeText($('code', pre).textContent).then(() => { btn.textContent = '已复制'; setTimeout(() => btn.textContent = '复制', 1500); }); };
    (head || pre).appendChild(btn);
  });
}

/* ---------------- 主题 / 视图 ---------------- */
function applyTheme(t) {
  state.theme = t || 'dark';
  document.documentElement.setAttribute('data-theme', state.theme);
  $$('#themeSeg button').forEach(b => b.classList.toggle('active', b.dataset.theme === state.theme));
  $('#themeToggle').innerHTML = `<svg><use href="#i-${state.theme === 'dark' ? 'sun' : 'moon'}"/></svg>`;
}
function switchView(v) {
  state.view = v;
  $$('.rail-btn[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $$('.side-panel').forEach(p => p.classList.remove('active'));
  $('#side-' + v).classList.add('active');
  $$('.view').forEach(s => s.classList.remove('active'));
  $('#view-' + v).classList.add('active');
  const titles = { chat: '对话', models: '全网模型广场', local: '本地模型管理', settings: '设置' };
  const label = v === 'chat'
    ? ((state.conversations.find(c => c.id === state.currentId) || {}).title || '新对话')
    : titles[v];
  // 保留 #convTitle 节点，updateTopBar 会继续更新它
  $('#crumb').innerHTML = `工作台 / <span id="convTitle">${esc(label)}</span>`;
  if (v === 'models') renderModels();
  if (v === 'local') loadLocal();
  if (v === 'settings') renderSettings();
  if (v === 'chat') { renderConversations(); refreshContextStats(); }
  closeLayers();
}

/* ---------------- 顶栏 / 状态 ---------------- */
function currentModelLabel() {
  const s = state.settings || {};
  const id = s.chat_model || '—';
  if (s.chat_source === 'local') return `${id} · 本地`;
  const m = modelById(id);
  return m ? m.name : id;
}
function updateTopBar() {
  const s = state.settings || {};
  $('#currentModelName').textContent = currentModelLabel();
  const conv = state.conversations.find(c => c.id === state.currentId);
  $('#convTitle').textContent = conv && conv.title ? conv.title : '新对话';
  const real = !!s.has_api_key;
  const pill = $('#modePill');
  pill.classList.toggle('real', real);
  pill.innerHTML = `<span class="dot"></span><span>${real ? '真实接口' : '演示模式'}</span>`;
  const provName = ((s.providers || []).find(p => p.id === s.active_provider) || {}).name || s.active_provider || '';
  $('#composerHint').textContent = real
    ? `已连接 ${provName} · 回复由真实模型生成`
    : '演示模式：回复由本地规则生成，用于体验界面与上下文机制；到「设置」填入密钥即可接入真实模型';
  $('#topSub').textContent = state.modelMeta.online_ok
    ? `模型库 ${state.modelMeta.total || 0} 个 · 在线同步 ${state.modelMeta.online_count || 0} 个 · ${real ? '真实接口已连接' : '演示模式'}`
    : '离线模式 · 使用内置参考模型库';
  $('#connTag').textContent = real ? '已配置密钥' : '未配置密钥';
  $('#connTag').classList.toggle('ok', real);
  $('#miniParam').textContent = `T ${(s.params || {}).temperature ?? 0.7} · top_p ${(s.params || {}).top_p ?? 0.9} · ${(s.params || {}).context_turns ?? 12} 轮上下文`;
  const notice = $('#keyNotice');
  notice.classList.toggle('ok', real);
  $('span', notice).textContent = real
    ? '已检测到密钥，对话将调用真实模型接口。切换到本地模型可在「本地模型」页一键选择。'
    : '未配置密钥时自动进入演示模式：界面、上下文、图片与语音功能均可体验，但回复由本地规则生成。填入密钥并保存后即切换为真实模型调用。';
  $('#welcomeNotice').innerHTML = real
    ? '当前已连接真实模型接口，发送消息即可获得模型回复。'
    : '当前为 <b>演示模式</b>：未配置 API 密钥，回复由本地规则生成，用于体验界面、上下文与检索功能。';
}

/* ---------------- 会话管理 ---------------- */
function renderConversations() {
  const q = ($('#convSearch').value || '').toLowerCase();
  const list = state.conversations.filter(c => (c.title || '新对话').toLowerCase().includes(q));
  $('#convCount').textContent = `${state.conversations.length} 个会话`;
  const box = $('#convList'); box.innerHTML = '';
  if (!list.length) {
    box.innerHTML = '<div style="padding:18px 10px;color:var(--faint);font-size:12px;text-align:center">暂无会话，点击右上角 + 新建</div>';
    return;
  }
  list.forEach(c => {
    const el = document.createElement('div');
    el.className = 'conv-item' + (c.id === state.currentId ? ' active' : '');
    const n = (c.messages || []).length;
    el.innerHTML = `<svg class="ci-icon"><use href="#i-chat"/></svg><div class="conv-main"><div class="conv-name">${esc(c.title || '新对话')}</div><div class="conv-meta">${fmtTime(c.updated)} · ${n} 条消息</div></div><button class="conv-del" title="删除"><svg><use href="#i-trash"/></svg></button>`;
    el.onclick = () => switchConversation(c.id);
    $('.conv-del', el).onclick = (e) => {
      e.stopPropagation();
      confirmModal('删除会话', `确定删除「${c.title || '新对话'}」吗？该操作不可撤销。`, async () => {
        try { await api('/api/conversations/' + encodeURIComponent(c.id), { method: 'DELETE' }); } catch (err) { toast(err.message, 'err'); }
        state.conversations = state.conversations.filter(x => x.id !== c.id);
        if (state.currentId === c.id) newConversation(false);
        renderConversations(); toast('会话已删除', 'ok');
      });
    };
    box.appendChild(el);
  });
}
function newConversation(save = true) {
  const c = { id: 'c-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), title: '新对话', messages: [], model: (state.settings || {}).chat_model || '', created: Date.now() / 1000, updated: Date.now() / 1000 };
  state.conversations.unshift(c);
  state.currentId = c.id;
  state.messages = [];
  $('#convSearch').value = '';
  renderMessages();
  renderConversations();
  updateTopBar();
  refreshContextStats();
  if (save) saveConversation();
  $('#inputBox').focus();
}
function switchConversation(id) {
  const c = state.conversations.find(x => x.id === id);
  if (!c) return;
  state.currentId = id;
  state.messages = Array.isArray(c.messages) ? c.messages.slice() : [];
  renderMessages(); renderConversations(); updateTopBar(); refreshContextStats();
  setTimeout(() => { $('#chatScroll').scrollTop = $('#chatScroll').scrollHeight; }, 30);
}
function saveConversation(immediate = false) {
  clearTimeout(state.saveTimer);
  const doSave = async () => {
    const c = state.conversations.find(x => x.id === state.currentId);
    if (!c) return;
    c.messages = state.messages.slice();
    c.model = (state.settings || {}).chat_model || '';
    c.updated = Date.now() / 1000;
    try { await api('/api/conversations', { method: 'POST', body: { id: c.id, title: c.title, messages: c.messages, model: c.model } }); }
    catch (e) { console.warn('会话保存失败', e); }
    renderConversations();
  };
  if (immediate) return doSave();
  state.saveTimer = setTimeout(doSave, 350);
}
function estimateTokens(msgs, turns) {
  const keep = msgs.slice(-(turns * 2 + 1));
  let n = 0;
  keep.forEach(m => {
    const c = m.content;
    const t = typeof c === 'string' ? c : (Array.isArray(c) ? c.map(x => x.text || (x.image_url ? '[图片]' : '')).join('') : '');
    const zh = (t.match(/[\u4e00-\u9fa5]/g) || []).length;
    const ratio = zh / Math.max(1, t.length);
    n += Math.ceil(t.length / (ratio > 0.3 ? 1.3 : 3.2)) + 4;
  });
  return n;
}
function refreshContextStats() {
  const s = state.settings || {}, p = s.params || DEFAULT_PARAMS;
  const turns = Math.min((state.messages.filter(m => m.role === 'user').length), p.context_turns || 12);
  const tokens = estimateTokens(state.messages, p.context_turns || 12);
  const m = modelById(s.chat_model);
  const limit = s.chat_source === 'local' ? 0 : (m ? m.context : 0);
  $('#ctxTurns').textContent = `${turns} 轮`;
  $('#ctxTokens').textContent = tokens.toLocaleString();
  $('#ctxLimit').textContent = limit ? fmtCtx(limit) : '本地/未知';
  $('#ctxBar').style.width = (limit ? Math.min(100, tokens / limit * 100) : Math.min(100, tokens / 32000 * 100)).toFixed(1) + '%';
}

/* ---------------- 消息渲染 ---------------- */
function contentToParts(content) {
  if (typeof content === 'string') return { text: content, imgs: [] };
  if (Array.isArray(content)) {
    let text = '', imgs = [];
    content.forEach(p => {
      if (p.type === 'text') text += p.text || '';
      else if (p.type === 'image_url') imgs.push((p.image_url || {}).url || '');
    });
    return { text, imgs };
  }
  return { text: String(content || ''), imgs: [] };
}
function buildMsgEl(m, streaming) {
  const el = document.createElement('div');
  el.className = 'msg ' + (m.role === 'user' ? 'user' : 'assistant');
  const parts = contentToParts(m.content);
  const av = m.role === 'user' ? '我' : '<svg><use href="#i-spark"/></svg>';
  const tag = m.role === 'assistant' && m.model ? `<span class="model-tag">${esc(m.model)}</span>` : '';
  let attach = '';
  if (parts.imgs.length) attach = `<div class="attach-row">${parts.imgs.map(u => `<img src="${esc(u)}" alt="附件">`).join('')}</div>`;
  const thinkHtml = m.role === 'assistant' ? `<div class="think-box hidden" data-think><div class="think-head"><svg><use href="#i-brain"/></svg><span>思考过程</span><svg class="chev"><use href="#i-chevron"/></svg></div><div class="think-text"></div></div>` : '';
  el.innerHTML = `<div class="msg-avatar">${av}</div><div class="msg-body">
    <div class="msg-name"><b>${m.role === 'user' ? '你' : 'AI 助手'}</b>${tag}<span>${m.ts ? fmtTime(m.ts) : ''}</span></div>
    ${attach}${thinkHtml}
    <div class="msg-content">${md2html(parts.text)}</div>
    <div class="msg-actions">
      <button data-act="copy"><svg><use href="#i-copy"/></svg>复制</button>
      ${m.role === 'assistant' ? '<button data-act="speak"><svg><use href="#i-volume"/></svg>朗读</button>' : ''}
      <button data-act="del"><svg><use href="#i-trash"/></svg>删除</button>
    </div></div>`;
  const contentEl = $('.msg-content', el);
  enhanceCodeBlocks(contentEl);
  $$('.msg-actions button', el).forEach(b => b.onclick = () => {
    const act = b.dataset.act;
    if (act === 'copy') navigator.clipboard.writeText(contentEl.innerText).then(() => toast('已复制到剪贴板', 'ok', 1600));
    if (act === 'speak') speak(contentEl.innerText.slice(0, 900));
    if (act === 'del') { state.messages = state.messages.filter(x => x !== m); renderMessages(); saveConversation(); }
  });
  const th = $('[data-think]', el);
  if (th) $('.think-head', th).onclick = () => th.classList.toggle('open');
  return { el, contentEl, thinkBox: th };
}
function renderMessages() {
  const box = $('#messages'); box.innerHTML = '';
  $('#welcome').classList.toggle('hidden', state.messages.length > 0);
  state.messages.forEach(m => box.appendChild(buildMsgEl(m).el));
  scrollBottom();
}
function scrollBottom() {
  const s = $('#chatScroll');
  requestAnimationFrame(() => { s.scrollTop = s.scrollHeight; });
}
function renderStream() {
  const c = state.streamCtx; if (!c) return;
  c.contentEl.innerHTML = md2html(c.raw) + (state.streaming ? '<span class="cursor-blink"></span>' : '');
  enhanceCodeBlocks(c.contentEl);
  if (c.thinkRaw) {
    c.thinkBox.classList.remove('hidden');
    $('.think-text', c.thinkBox).textContent = c.thinkRaw.slice(0, 4000);
  }
  scrollBottom();
}

/* ---------------- 发送 / 流式对话 ---------------- */
async function sendMessage() {
  if (state.streaming) {
    const hasNew = $('#inputBox').value.trim() || state.images.length;
    if (!hasNew) { stopStream(); return; }
    // 生成过程中又输入了新消息：先中止当前输出，再接着发下一条
    stopStream();
    for (let i = 0; i < 40 && state.streaming; i++) await new Promise(r => setTimeout(r, 50));
  }
  const text = $('#inputBox').value.trim();
  if (!text && !state.images.length) return;
  if (!state.currentId) newConversation(false);
  const content = state.images.length
    ? [{ type: 'text', text: text || '请分析这张图片' }, ...state.images.map(u => ({ type: 'image_url', image_url: { url: u } }))]
    : text;
  const conv = state.conversations.find(c => c.id === state.currentId);
  if (conv && conv.title === '新对话' && text) conv.title = text.slice(0, 22) + (text.length > 22 ? '…' : '');
  state.messages.push({ role: 'user', content, ts: Date.now() / 1000 });
  const s = state.settings || {};
  state.messages.push({ role: 'assistant', content: '', ts: Date.now() / 1000, model: s.chat_model || '演示' });
  $('#inputBox').value = ''; $('#inputBox').style.height = 'auto';
  state.images = []; renderImageTray();
  renderMessages(); refreshContextStats();

  const assistant = state.messages[state.messages.length - 1];
  const el = $('#messages').lastElementChild;
  const built = buildMsgEl(assistant);
  el.replaceWith(built.el);
  state.streamCtx = { el: built.el, contentEl: built.contentEl, thinkBox: built.thinkBox, raw: '', thinkRaw: '' };
  built.contentEl.innerHTML = '<span class="cursor-blink"></span>';

  const payload = {
    messages: state.messages.slice(0, -1).map(m => ({ role: m.role, content: m.content })),
    model: s.chat_model || 'openai/gpt-4o',
    chat_source: s.chat_source || 'online',
    endpoint_id: s.local_endpoint_id || '',
    provider: s.active_provider,
    reasoning: state.reasoning
  };
  state.streaming = true;
  state.controller = new AbortController();
  $('#sendBtn').classList.add('stopping');
  $('#sendBtn').innerHTML = '<svg><use href="#i-stop"/></svg>';
  try {
    const res = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: state.controller.signal
    });
    if (!res.ok) throw new Error('服务返回 ' + res.status);
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          const o = JSON.parse(line.slice(5).trim());
          if (o.delta) state.streamCtx.raw += o.delta;
          else if (o.reasoning) state.streamCtx.thinkRaw += o.reasoning;
          else if (o.error) { state.streamCtx.raw += `\n\n> ⚠️ ${o.error}`; toast(o.error, 'err', 5000); }
          if (o.delta || o.reasoning || o.error) renderStream();
          if (o.done && o.mode === 'demo') state.streamCtx.raw += '\n\n---\n*〔演示模式回复 · 接入密钥后由真实模型生成〕*';
        } catch (e) { /* 忽略非 JSON 分片 */ }
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      state.streamCtx.raw += `\n\n> ⚠️ 请求失败：${e.message}`;
      toast('请求失败：' + e.message, 'err');
    }
  } finally {
    state.streaming = false; state.controller = null;
    $('#sendBtn').classList.remove('stopping');
    $('#sendBtn').innerHTML = '<svg><use href="#i-send"/></svg>';
    assistant.content = state.streamCtx.raw;
    assistant.ts = Date.now() / 1000;
    renderStream();
    state.streamCtx = null;
    saveConversation(true); refreshContextStats();
  }
}
function stopStream() {
  if (state.controller) state.controller.abort();
  toast('已停止生成', 'warn', 1800);
}
function speak(text) {
  if (!('speechSynthesis' in window)) return toast('当前浏览器不支持语音播报', 'warn');
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN'; u.rate = 1.05;
  window.speechSynthesis.speak(u);
  toast('正在朗读…', 'info', 1800);
}

/* ---------------- 上下文操作 ---------------- */
function compressContext() {
  if (state.messages.length < 6) return toast('当前对话较短，无需压缩', 'warn');
  const keep = state.messages.slice(-4);
  const early = state.messages.slice(0, -4).filter(m => m.role === 'user');
  const topics = early.map(m => contentToParts(m.content).text.slice(0, 40)).filter(Boolean);
  const summary = `〔早期对话摘要〕本会话此前共 ${early.length} 轮用户输入，涉及：${topics.slice(0, 6).join('；') || '（无明确文本）'}。以上为压缩后的上下文摘要，后续对话请以此为背景。`;
  state.messages = [{ role: 'system', content: summary, ts: Date.now() / 1000 }, ...keep];
  renderMessages(); saveConversation(); refreshContextStats(); closeLayers();
  toast(`已把 ${early.length} 轮早期对话压缩为 1 条摘要，后续发送将显著减少 token 消耗`, 'ok');
}
function openContextModal() {
  const p = (state.settings || {}).params || DEFAULT_PARAMS;
  const tokens = estimateTokens(state.messages, p.context_turns || 12);
  openModal('上下文管理',
    `<div class="detail-grid">
      <div class="detail-cell"><div class="k">会话消息</div><div class="v">${state.messages.length} 条</div></div>
      <div class="detail-cell"><div class="k">携带轮数上限</div><div class="v">${p.context_turns} 轮</div></div>
      <div class="detail-cell"><div class="k">估算 tokens</div><div class="v">${tokens.toLocaleString()}</div></div>
    </div>
    <div class="detail-sec-title">机制说明</div>
    <div class="detail-desc">每次发送时，前端保留最近 ${p.context_turns} 轮历史与当前输入，服务端再注入系统提示词后一并发送给模型。会话独立持久化，切换会话不会串上下文。压缩早期对话可显著降低长会话的 token 消耗。</div>
    <div class="detail-sec-title">系统提示词（当前）</div>
    <div class="detail-desc">${esc(p.system_prompt || '（空）')}</div>`,
    `<button class="btn ghost" data-close>关闭</button><button class="btn primary" id="doCompress"><svg><use href="#i-layers"/></svg>压缩早期对话</button>`);
  $('#doCompress').onclick = compressContext;
}
function exportConversation() {
  const conv = state.conversations.find(c => c.id === state.currentId);
  const lines = [`# ${conv ? conv.title : '对话'}\n`, `> 导出时间：${new Date().toLocaleString('zh-CN')}  \n> 模型：${(state.settings || {}).chat_model || '—'}\n`];
  state.messages.forEach(m => {
    const parts = contentToParts(m.content);
    lines.push(`## ${m.role === 'user' ? '你' : 'AI 助手'}\n\n${parts.text}\n`);
  });
  downloadFile((conv ? conv.title : '对话').replace(/[\\/:*?"<>|]/g, '_') + '.md', lines.join('\n'), 'text/markdown');
  toast('会话已导出', 'ok');
}
function downloadFile(name, content, type = 'application/json') {
  const blob = new Blob([content], { type: type + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------- 模型广场 ---------------- */
async function loadModels(force = false) {
  try {
    const d = await api('/api/models' + (force ? '?refresh=1' : ''));
    state.models = d.models || [];
    state.modelMeta = d;
    state.backendOk = true;
    $('#modelSyncNote').innerHTML = d.online_ok
      ? `已同步 <b>${d.online_count}</b> 个在线模型（${d.origin === 'live' ? '实时拉取' : '本地缓存'}），共 ${d.total} 个可检索。`
      : '当前离线，展示内置参考模型库。联网后点击「同步全网」即可更新。';
    buildVendorFilter();
    renderStatStrip();
    renderModels();
    renderPopover();
    updateTopBar(); refreshContextStats();
    if (force) toast(`模型库已同步：在线 ${d.online_count} 个，合计 ${d.total} 个`, 'ok');
  } catch (e) {
    state.backendOk = false;
    state.models = FALLBACK_MODELS.slice();
    state.modelMeta = { total: 3, online_count: 0, online_ok: false, origin: 'offline' };
    $('#modelSyncNote').textContent = '本地服务未连接，展示内置参考数据。请运行 start.bat / start.sh。';
    renderStatStrip(); renderModels(); renderPopover(); updateTopBar();
  }
}
function buildVendorFilter() {
  const sel = $('#filterVendor');
  const cur = sel.value;
  const counts = {};
  state.models.forEach(m => { const v = m.vendor_cn || m.vendor; counts[v] = (counts[v] || 0) + 1; });
  const items = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  sel.innerHTML = '<option value="">全部厂商 (' + state.models.length + ')</option>' +
    items.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} · ${n}</option>`).join('');
  sel.value = cur;
}
function renderStatStrip() {
  const ms = state.models;
  const n = (k) => ms.filter(m => m[k]).length;
  const data = [
    ['可检索模型', ms.length, '全网 + 内置参考'],
    ['深度思考', n('reasoning'), '支持推理 / 思维链'],
    ['图像理解', n('vision'), 'image 输入'],
    ['语音理解', n('audio'), 'audio 输入'],
    ['开放权重', n('open'), '可私有化部署']
  ];
  $('#statStrip').innerHTML = data.map(([k, v, s]) => `<div class="stat-card"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('');
}
function capChips(m, limit) {
  const caps = [];
  if (m.reasoning) caps.push(['reasoning', '深度思考']);
  if (m.vision) caps.push(['vision', '图像理解']);
  if (m.audio) caps.push(['audio', '语音理解']);
  if (m.video) caps.push(['video', '视频理解']);
  if (m.tools) caps.push(['tools', '工具调用']);
  if (m.file) caps.push(['file', '文件输入']);
  if (m.open) caps.push(['open', '开放权重']);
  const arr = limit ? caps.slice(0, limit) : caps;
  return arr.map(([c, t]) => `<span class="cap ${c}">${t}</span>`).join('') || '<span class="cap file">纯文本</span>';
}
function filteredModels() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  let list = state.models.filter(m => {
    for (const c of f.caps) if (!m[c]) return false;
    if (f.vendor && (m.vendor_cn || m.vendor) !== f.vendor) return false;
    if (f.context && (m.context || 0) < f.context) return false;
    const pv = m.params_value;
    if (f.params === 'unknown' && pv != null) return false;
    if (f.params === 'small' && !(pv != null && pv <= 10)) return false;
    if (f.params === 'mid' && !(pv != null && pv > 10 && pv <= 100)) return false;
    if (f.params === 'large' && !(pv != null && pv > 100 && pv <= 500)) return false;
    if (f.params === 'huge' && !(pv != null && pv > 500)) return false;
    if (q) {
      const hay = [m.name, m.id, m.vendor, m.vendor_cn, m.params, m.context_label, m.desc,
        m.reasoning ? '推理 思考 reasoning think' : '', m.vision ? '图像 视觉 vision image' : '',
        m.audio ? '语音 audio voice' : '', m.video ? '视频 video' : '', m.open ? '开源 开放权重' : ''].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sort = f.sort;
  if (sort === 'new') list.sort((a, b) => (b.release || '').localeCompare(a.release || ''));
  else if (sort === 'ctx') list.sort((a, b) => (b.context || 0) - (a.context || 0));
  else if (sort === 'params') list.sort((a, b) => (b.params_value || 0) - (a.params_value || 0));
  else if (sort === 'cheap') list.sort((a, b) => (a.price_out ?? 999) - (b.price_out ?? 999));
  else if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  return list;
}
function renderActiveFilters() {
  const f = state.filters, chips = [];
  const labels = { reasoning: '深度思考', vision: '图像理解', audio: '语音理解', video: '视频理解', tools: '工具调用', open: '开放权重' };
  f.caps.forEach(c => chips.push(`<span class="filter-chip">${labels[c]}<svg data-rm="cap" data-v="${c}"><use href="#i-x"/></svg></span>`));
  if (f.params) chips.push(`<span class="filter-chip">参数：${$('#filterParams').selectedOptions[0].text}<svg data-rm="params"><use href="#i-x"/></svg></span>`);
  if (f.context) chips.push(`<span class="filter-chip">上下文 ≥ ${fmtCtx(f.context)}<svg data-rm="context"><use href="#i-x"/></svg></span>`);
  if (f.vendor) chips.push(`<span class="filter-chip">${esc(f.vendor)}<svg data-rm="vendor"><use href="#i-x"/></svg></span>`);
  if (f.q) chips.push(`<span class="filter-chip">搜索：${esc(f.q)}<svg data-rm="q"><use href="#i-x"/></svg></span>`);
  $('#activeFilters').innerHTML = chips.join('');
  $$('#activeFilters svg[data-rm]').forEach(s => s.onclick = () => {
    const k = s.dataset.rm;
    if (k === 'cap') { state.filters.caps.delete(s.dataset.v); const cb = $(`[data-cap="${s.dataset.v}"]`); if (cb) cb.checked = false; }
    if (k === 'params') { state.filters.params = ''; $('#filterParams').value = ''; }
    if (k === 'context') { state.filters.context = 0; $('#filterContext').value = '0'; }
    if (k === 'vendor') { state.filters.vendor = ''; $('#filterVendor').value = ''; }
    if (k === 'q') { state.filters.q = ''; $('#modelSearch').value = ''; }
    renderModels();
  });
}
function renderModels() {
  const MAX = 120;
  const list = filteredModels();
  renderActiveFilters();
  $('#resultCount').innerHTML = `匹配 <b>${list.length}</b> 个模型${list.length > MAX ? ` · 当前显示前 ${MAX} 个，可继续搜索或筛选` : ''}${state.modelMeta.origin === 'offline' ? ' · 离线参考库' : ''}`;
  $('#compareCount').textContent = state.compare.length;
  const box = $('#modelResults');
  box.className = state.filters.layout === 'table' ? 'model-grid table-mode' : 'model-grid';
  $('#modelEmpty').classList.toggle('hidden', list.length > 0);
  const shown = list.slice(0, MAX);
  if (state.filters.layout === 'table') {
    box.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr>
      <th>模型</th><th>厂商</th><th>参数量</th><th>上下文</th><th>思考</th><th>图像</th><th>语音</th><th>开放</th><th>输出价/1M</th><th class="right">操作</th></tr></thead><tbody>
      ${shown.map(m => `<tr><td class="tname" title="${esc(m.id)}">${esc(m.name)}</td><td>${esc(m.vendor_cn || m.vendor)}</td><td class="tmono">${esc(m.params)}</td><td class="tmono">${esc(m.context_label || fmtCtx(m.context))}</td>
        <td class="tick ${m.reasoning ? '' : 'no'}">${m.reasoning ? '✓' : '—'}</td><td class="tick ${m.vision ? '' : 'no'}">${m.vision ? '✓' : '—'}</td>
        <td class="tick ${m.audio ? '' : 'no'}">${m.audio ? '✓' : '—'}</td><td class="tick ${m.open ? '' : 'no'}">${m.open ? '✓' : '—'}</td>
        <td class="tmono">${esc(m.price_label || '—')}</td><td class="right"><button class="mini-btn" data-act="detail" data-id="${esc(m.id)}">详情</button> <button class="mini-btn solid" data-act="use" data-id="${esc(m.id)}">用于对话</button></td></tr>`).join('')}
      </tbody></table></div>` + (list.length > MAX ? `<div class="empty-state" style="padding:16px"><p>仅显示前 ${MAX} 条，共 ${list.length} 条，请使用搜索或筛选缩小范围</p></div>` : '');
  } else {
    box.innerHTML = shown.map(m => {
      const fav = state.favorites.includes(m.id);
      const cmp = state.compare.includes(m.id);
      return `<div class="mcard ${cmp ? 'picked' : ''}">
        <div class="mc-head"><div class="mc-logo">${esc(initialOf(m))}</div><div class="mc-title"><div class="mc-name" title="${esc(m.name)}">${esc(m.name)}</div><div class="mc-vendor">${esc(m.vendor_cn || m.vendor)}${m.release ? ' · ' + esc(m.release) : ''}</div></div>
          <button class="mc-fav ${fav ? 'on' : ''}" data-act="fav" data-id="${esc(m.id)}" title="收藏"><svg><use href="#i-star"/></svg></button></div>
        <div class="mc-specs"><div class="spec"><div class="k">参数量</div><div class="v" title="${esc(m.params)}">${esc(m.params)}</div></div>
          <div class="spec"><div class="k">上下文窗口</div><div class="v">${esc(m.context_label || fmtCtx(m.context))}</div></div></div>
        <div class="caps">${capChips(m, 5)}</div>
        <div class="mc-foot"><span class="mc-price">${esc(m.price_label || '—')}${m.source === 'curated' ? ' · 内置参考' : ''}</span>
          <button class="mini-btn icon" data-act="detail" data-id="${esc(m.id)}" title="详情"><svg><use href="#i-info"/></svg></button>
          <button class="mini-btn icon ${cmp ? 'on' : ''}" data-act="compare" data-id="${esc(m.id)}" title="加入对比"><svg><use href="#i-compare"/></svg></button>
          <button class="mini-btn solid" data-act="use" data-id="${esc(m.id)}">用于对话</button></div></div>`;
    }).join('') + (list.length > MAX ? `<div class="empty-state" style="grid-column:1/-1;padding:20px"><p>仅显示前 ${MAX} 条，共 ${list.length} 条，请使用搜索或筛选缩小范围</p></div>` : '');
  }
  $$('#modelResults [data-act]').forEach(b => b.onclick = () => modelAction(b.dataset.act, b.dataset.id));
}
function modelAction(act, id) {
  const m = modelById(id); if (!m) return;
  if (act === 'fav') toggleFavorite(id);
  if (act === 'detail') showModelDetail(m);
  if (act === 'compare') toggleCompare(id);
  if (act === 'use') useModel(m);
}
function toggleFavorite(id) {
  const had = state.favorites.includes(id);
  state.favorites = had ? state.favorites.filter(x => x !== id) : [...state.favorites, id];
  api('/api/favorites', { method: 'POST', body: { id, remove: had } }).catch(() => {});
  renderModels(); renderPopover();
  toast(had ? '已取消收藏' : '已加入收藏', 'ok', 1600);
}
function toggleCompare(id) {
  const i = state.compare.indexOf(id);
  if (i >= 0) state.compare.splice(i, 1);
  else {
    if (state.compare.length >= 4) return toast('最多对比 4 个模型', 'warn');
    state.compare.push(id);
  }
  $('#compareCount').textContent = state.compare.length;
  renderModels();
  if ($('#drawer').classList.contains('show')) renderCompare();
}
function renderCompare() {
  const ms = state.compare.map(modelById).filter(Boolean);
  if (!ms.length) {
    $('#drawerBody').innerHTML = '<div class="empty-state"><svg><use href="#i-compare"/></svg><h3>还没有选择模型</h3><p>在模型卡片上点击对比图标，最多选择 4 个模型。</p></div>';
    return;
  }
  const rows = [
    ['厂商', m => esc(m.vendor_cn || m.vendor)],
    ['参数量', m => esc(m.params || '—')],
    ['上下文窗口', m => esc(m.context_label || fmtCtx(m.context))],
    ['深度思考', m => yesno(m.reasoning)],
    ['图像理解', m => yesno(m.vision)],
    ['语音理解', m => yesno(m.audio)],
    ['视频理解', m => yesno(m.video)],
    ['工具调用', m => yesno(m.tools)],
    ['开放权重', m => yesno(m.open)],
    ['输出价 / 1M token', m => `<span class="tmono">${esc(m.price_label || '—')}</span>`],
    ['发布时间', m => esc(m.release || '—')],
    ['模型 ID', m => `<code style="font-size:10px">${esc(m.id)}</code>`]
  ];
  let html = '<table class="cmp-table"><thead><tr><th>特征</th>' + ms.map(m => `<th>${esc(m.name)}<br><span style="font-weight:400;color:var(--faint);font-size:10px">${esc(m.vendor_cn || '')}</span></th>`).join('') + '</tr></thead><tbody>';
  rows.forEach(([label, fn]) => { html += `<tr><td>${label}</td>${ms.map(m => `<td>${fn(m)}</td>`).join('')}</tr>`; });
  html += `<tr><td>操作</td>${ms.map(m => `<td><button class="mini-btn solid" data-use="${esc(m.id)}">用于对话</button> <button class="mini-btn" data-rm="${esc(m.id)}">移除</button></td>`).join('')}</tr></tbody></table>`;
  $('#drawerBody').innerHTML = html;
  $$('#drawerBody [data-use]').forEach(b => b.onclick = () => { useModel(modelById(b.dataset.use)); closeLayers(); });
  $$('#drawerBody [data-rm]').forEach(b => b.onclick = () => toggleCompare(b.dataset.rm));
}
const yesno = (v) => v ? '<span class="yes">✓ 支持</span>' : '<span class="no">— 不支持</span>';
function showModelDetail(m) {
  openModal('模型详情',
    `<div class="detail-hero"><div class="mc-logo">${esc(initialOf(m))}</div><div><div style="font-size:15px;font-weight:650">${esc(m.name)}</div><div style="font-size:11.5px;color:var(--muted);font-family:var(--mono)">${esc(m.id)}</div></div></div>
    <div class="detail-grid">
      <div class="detail-cell"><div class="k">厂商</div><div class="v" style="font-family:inherit;font-size:12px">${esc(m.vendor_cn || m.vendor)}</div></div>
      <div class="detail-cell"><div class="k">参数量</div><div class="v" style="font-size:11.5px">${esc(m.params)}</div></div>
      <div class="detail-cell"><div class="k">上下文窗口</div><div class="v">${esc(m.context_label || fmtCtx(m.context))}</div></div>
      <div class="detail-cell"><div class="k">输入价 / 1M</div><div class="v">$${m.price_in ?? '—'}</div></div>
      <div class="detail-cell"><div class="k">输出价 / 1M</div><div class="v">$${m.price_out ?? '—'}</div></div>
      <div class="detail-cell"><div class="k">发布时间</div><div class="v" style="font-size:12px">${esc(m.release || '—')}</div></div>
    </div>
    <div class="detail-sec-title">能力特征</div><div class="caps">${capChips(m)}</div>
    ${(m.features || []).length ? `<div class="detail-sec-title">支持的参数 / 特性</div><div class="caps">${m.features.map(f => `<span class="cap file">${esc(f)}</span>`).join('')}</div>` : ''}
    <div class="detail-sec-title">模型说明</div><div class="detail-desc">${esc(m.desc || '暂无说明')}</div>
    <div style="margin-top:12px;font-size:11px;color:var(--faint)">数据来源：${m.source === 'curated' ? '内置离线参考库（联网后以实时数据为准）' : 'OpenRouter 公共模型目录实时同步'}。参数量未公开的模型统一标注「未公开」。</div>`,
    `<button class="btn ghost" data-close>关闭</button><button class="btn ghost" id="detailCompare"><svg><use href="#i-compare"/></svg>加入对比</button><button class="btn primary" id="detailUse"><svg><use href="#i-chat"/></svg>用于对话</button>`);
  $('#detailUse').onclick = () => { closeLayers(); useModel(m); };
  $('#detailCompare').onclick = () => { toggleCompare(m.id); toast('已加入对比', 'ok'); };
}
function useModel(m) {
  const s = state.settings;
  const isLocal = m.source === 'local' || m.local;
  s.chat_model = m.id;
  s.chat_source = isLocal ? 'local' : 'online';
  if (isLocal) s.local_endpoint_id = m.endpoint_id || (state.local.endpoints[0] || {}).endpoint_id || '';
  const patch = { chat_model: s.chat_model, chat_source: s.chat_source, active_provider: s.active_provider };
  if (isLocal) patch.local_endpoint_id = s.local_endpoint_id || '';
  if (!isLocal && s.active_provider !== 'openrouter') {
    patch.active_provider = 'openrouter';
    s.active_provider = 'openrouter';
    toast('已切换到 OpenRouter 以匹配该模型 ID', 'info');
  }
  api('/api/settings', { method: 'POST', body: patch }).then(() => {
    updateTopBar(); refreshContextStats(); renderPopover(); renderSettings();
    switchView('chat');
    toast(isLocal ? `已切换为本地模型 ${m.id}` : `已切换为 ${m.name}`, 'ok');
  }).catch(e => toast('保存失败：' + e.message, 'err'));
}

/* ---------------- 模型快速切换 ---------------- */
function renderPopover() {
  const q = ($('#popoverSearch').value || '').toLowerCase();
  const favs = state.favorites.map(modelById).filter(Boolean);
  const locals = [];
  (state.local.endpoints || []).forEach(ep => (ep.models || []).forEach(m => locals.push({
    id: m.id, name: m.name + ' · 本地', vendor_cn: ep.endpoint_name, context_label: m.params,
    source: 'local', endpoint_id: ep.endpoint_id
  })));
  let pool = [...favs, ...locals, ...state.models.filter(m => m.reasoning || m.open).slice(0, 60)];
  const seen = new Set();
  pool = pool.filter(m => { if (seen.has(m.id)) return false; seen.add(m.id); return true; });
  if (q) pool = state.models.filter(m => (m.name + m.id + (m.vendor_cn || '')).toLowerCase().includes(q)).slice(0, 40);
  $('#popoverList').innerHTML = pool.slice(0, 40).map(m => `<div class="pop-item" data-id="${esc(m.id)}" data-local="${m.source === 'local' ? m.endpoint_id : ''}">
    <svg><use href="#i-${m.source === 'local' ? 'cpu' : 'spark'}"/></svg><div class="pi-main"><div class="pi-name">${esc(m.name)}</div><div class="pi-meta">${esc(m.vendor_cn || m.vendor || '')} · ${esc(m.context_label || m.params || '')}</div></div>${state.settings && state.settings.chat_model === m.id ? '<svg style="color:var(--green)"><use href="#i-check"/></svg>' : ''}</div>`).join('')
    || '<div style="padding:16px;text-align:center;color:var(--faint);font-size:12px">无匹配模型</div>';
  $$('#popoverList .pop-item').forEach(el => el.onclick = () => {
    const local = el.dataset.local;
    let m = modelById(el.dataset.id);
    if (!m && local) m = { id: el.dataset.id, name: el.dataset.id, source: 'local', endpoint_id: local };
    if (m) useModel(m);
    $('#modelPopover').classList.remove('show');
  });
}

/* ---------------- 本地模型 ---------------- */
async function loadLocal() {
  try {
    const d = await api('/api/local/models');
    state.local = d;
    renderLocal();
  } catch (e) { toast('探测本地模型失败：' + e.message, 'err'); }
}
function renderLocal() {
  const eps = state.local.endpoints || [];
  $('#localEndpointCards').innerHTML = eps.map(ep => `<div class="local-ep ${ep.online ? 'online' : ''}">
    <div class="le-top"><div class="le-icon"><svg><use href="#i-${ep.type === 'ollama' ? 'cpu' : 'wifi'}"/></svg></div><div class="le-name">${esc(ep.endpoint_name)}</div><span class="ep-state ${ep.online ? '' : 'off'}">${ep.online ? '在线' : '离线'}</span></div>
    <div class="le-url">${esc(ep.base_url)}</div>
    <div class="le-stat"><div><b>${(ep.models || []).length}</b>已安装模型</div><div><b>${ep.type === 'ollama' ? 'Ollama' : 'OpenAI 兼容'}</b>接口类型</div></div>
    ${ep.error ? `<div class="le-err" title="${esc(ep.error)}">${esc(ep.error.slice(0, 110))}</div>` : ''}</div>`).join('') || '<div class="empty-state"><p>还没有配置推理端点</p></div>';
  $('#endpointList').innerHTML = eps.map(ep => `<div class="ep-card"><div class="ep-head"><span class="ep-name">${esc(ep.endpoint_name)}</span><span class="ep-state ${ep.online ? '' : 'off'}">${ep.online ? '在线' : '离线'}</span><button class="ep-del" data-del="${esc(ep.endpoint_id)}" title="移除"><svg><use href="#i-x"/></svg></button></div><div class="ep-url">${esc(ep.base_url)}</div><div class="ep-meta">${(ep.models || []).length} 个模型 · ${ep.type}</div></div>`).join('');
  $$('#endpointList [data-del]').forEach(b => b.onclick = () => confirmModal('移除端点', `确定移除端点「${b.dataset.del}」吗？`, async () => {
    await api('/api/local/endpoints/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' });
    loadLocal(); toast('端点已移除', 'ok');
  }));
  const all = [];
  eps.forEach(ep => (ep.models || []).forEach(m => all.push({ ...m, ep })));
  $('#localModelCount').textContent = `${all.length} 个模型 / ${eps.length} 个端点`;
  $('#localEmpty').classList.toggle('hidden', all.length > 0);
  $('#localTable').classList.toggle('hidden', all.length === 0);
  $('#localTable tbody').innerHTML = all.map(x => `<tr>
    <td class="tname" title="${esc(x.id)}">${esc(x.name)}</td><td class="tmono">${esc(x.params || '—')}</td><td class="tmono">${esc(x.quant || '—')}</td>
    <td class="tmono">${esc(x.size || '—')}</td><td class="tmono">${esc(x.family || '—')}</td><td>${esc(x.ep.endpoint_name)}</td>
    <td class="right"><button class="mini-btn solid" data-use="${esc(x.id)}" data-ep="${esc(x.ep.endpoint_id)}">用于对话</button> <button class="mini-btn" data-copy="${esc(x.id)}">复制名称</button>${x.ep.type === 'ollama' ? ` <button class="mini-btn" data-rm="${esc(x.id)}" data-ep2="${esc(x.ep.endpoint_id)}">卸载</button>` : ''}</td></tr>`).join('');
  $$('#localTable [data-use]').forEach(b => b.onclick = () => useModel({ id: b.dataset.use, name: b.dataset.use, source: 'local', endpoint_id: b.dataset.ep }));
  $$('#localTable [data-copy]').forEach(b => b.onclick = () => { navigator.clipboard.writeText(b.dataset.copy); toast('已复制模型名称', 'ok', 1500); });
  $$('#localTable [data-rm]').forEach(b => b.onclick = () => confirmModal('卸载本地模型', `确定卸载 ${b.dataset.rm} 吗？这会删除本机权重文件。`, async () => {
    try { const r = await api('/api/local/delete', { method: 'POST', body: { endpoint_id: b.dataset.ep2, name: b.dataset.rm } }); if (r.error) throw new Error(r.error); toast('已卸载模型', 'ok'); loadLocal(); }
    catch (e) { toast('卸载失败：' + e.message, 'err'); }
  }));
  const ollamaEps = eps.filter(e => e.type === 'ollama');
  $('#pullEndpoint').innerHTML = ollamaEps.map(e => `<option value="${esc(e.endpoint_id)}">${esc(e.endpoint_name)}</option>`).join('') || '<option value="">（无 Ollama 端点）</option>';
  updatePullState(state.local.pull || {});
}
function updatePullState(p) {
  const box = $('#pullProgress');
  if (!p || (!p.running && !p.done && !p.status)) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  $('#pullStatus').textContent = p.error ? `失败：${p.error}` : (p.status || '处理中');
  $('#pullPct').textContent = (p.progress || 0) + '%';
  $('#pullBar').style.width = (p.progress || 0) + '%';
  if (p.running && !state.pullTimer) {
    state.pullTimer = setInterval(async () => {
      try {
        const d = await api('/api/local/models');
        state.local = d; updatePullState(d.pull || {});
        if (!d.pull || !d.pull.running) {
          clearInterval(state.pullTimer); state.pullTimer = null; renderLocal();
          toast(d.pull && d.pull.error ? '拉取失败：' + d.pull.error : '模型拉取完成', d.pull && d.pull.error ? 'err' : 'ok');
        }
      } catch (e) { clearInterval(state.pullTimer); state.pullTimer = null; }
    }, 1200);
  }
}
function openEndpointModal() {
  openModal('添加推理端点',
    `<div class="form-line"><label>名称</label><input class="field" id="epName" placeholder="例如：LM Studio / vLLM / 另一台 Ollama"></div>
     <div class="form-line"><label>类型</label><select class="field" id="epType"><option value="openai">OpenAI 兼容（/v1/models）</option><option value="ollama">Ollama（/api/tags）</option></select></div>
     <div class="form-line"><label>地址 Base URL</label><input class="field" id="epUrl" placeholder="http://127.0.0.1:1234/v1"></div>
     <div class="form-line"><label>API 密钥（本地服务可留空）</label><input class="field" id="epKey" placeholder="可选"></div>
     <div class="notice"><svg><use href="#i-info"/></svg><span>端口需能被本机访问。Ollama 若从浏览器直连需设置 OLLAMA_ORIGINS；本应用由后端代理请求，通常无需额外配置。</span></div>`,
    '<button class="btn ghost" data-close>取消</button><button class="btn primary" id="epSave">添加并探测</button>');
  $('#epSave').onclick = async () => {
    const body = { name: $('#epName').value.trim() || '本地端点', type: $('#epType').value, base_url: $('#epUrl').value.trim(), api_key: $('#epKey').value.trim() };
    if (!body.base_url) return toast('请填写地址', 'warn');
    try { await api('/api/local/endpoints', { method: 'POST', body }); closeLayers(); toast('端点已添加', 'ok'); loadLocal(); }
    catch (e) { toast('添加失败：' + e.message, 'err'); }
  };
}

/* ---------------- 设置 ---------------- */
const PARAM_DEFS = [
  { key: 'temperature', label: '温度 temperature', min: 0, max: 2, step: 0.05, desc: '值越高越发散有创意，越低越确定严谨。代码 / 事实问答建议 0.1~0.3。' },
  { key: 'top_p', label: '核采样 top_p', min: 0, max: 1, step: 0.05, desc: '只从累计概率达到该阈值的词元中采样，通常与温度二选一调整。' },
  { key: 'max_tokens', label: '最大输出 tokens', min: 256, max: 32768, step: 256, desc: '单次回复的最大长度上限，超过会被截断。' },
  { key: 'frequency_penalty', label: '频率惩罚', min: -2, max: 2, step: 0.1, desc: '正值降低重复用词的概率，可缓解答案啰嗦、循环。' },
  { key: 'presence_penalty', label: '存在惩罚', min: -2, max: 2, step: 0.1, desc: '正值鼓励引入新话题，适合头脑风暴。' },
  { key: 'seed', label: '随机种子 seed', min: 0, max: 100000, step: 1, desc: '设为 0 表示不固定；相同种子与参数可尽量复现结果。' }
];
function renderSettings() {
  const s = state.settings || {};
  if (!s.params) return;
  applyTheme(s.theme || state.theme);
  $('#providerChips').innerHTML = (s.providers || []).map(p => `<button class="pchip ${p.id === s.active_provider ? 'active' : ''}" data-p="${esc(p.id)}"><span class="dot ${p.api_key_masked ? 'ok' : ''}"></span>${esc(p.name)}</button>`).join('');
  $$('#providerChips .pchip').forEach(b => b.onclick = () => {
    s.active_provider = b.dataset.p;
    $$('#providerChips .pchip').forEach(x => x.classList.toggle('active', x === b));
    fillProviderForm();
  });
  fillProviderForm();
  $('#setModelId').value = s.chat_model || '';
  $('#paramGrid').innerHTML = PARAM_DEFS.map(d => {
    const v = s.params[d.key] ?? DEFAULT_PARAMS[d.key];
    return `<div class="pitem"><div class="pitem-head"><b>${d.label}</b><input type="number" id="num_${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" value="${v}"></div>
      <input type="range" id="rng_${d.key}" min="${d.min}" max="${d.max}" step="${d.step}" value="${v}"><div class="pdesc">${d.desc}</div></div>`;
  }).join('');
  PARAM_DEFS.forEach(d => {
    const rng = $('#rng_' + d.key), num = $('#num_' + d.key);
    rng.oninput = () => { num.value = rng.value; s.params[d.key] = Number(rng.value); };
    num.onchange = () => { let v = Number(num.value); v = Math.max(d.min, Math.min(d.max, v)); num.value = v; rng.value = v; s.params[d.key] = v; };
  });
  $('#setCtxTurns').value = s.params.context_turns ?? 12;
  $('#setEffort').value = s.params.reasoning_effort || 'medium';
  $('#setSystem').value = s.params.system_prompt || '';
  updateTopBar();
}
function fillProviderForm() {
  const s = state.settings;
  const p = (s.providers || []).find(x => x.id === s.active_provider) || {};
  $('#setBaseUrl').value = p.base_url || '';
  $('#setApiKey').value = '';
  $('#setApiKey').placeholder = p.api_key_masked ? `已保存：${p.api_key_masked}（留空保持不变）` : '留空则保持原密钥；填写后覆盖';
}
async function saveSettings() {
  const s = state.settings;
  const p = (s.providers || []).find(x => x.id === s.active_provider) || {};
  const params = Object.assign({}, s.params, {
    context_turns: Math.max(0, Math.min(60, Number($('#setCtxTurns').value) || 0)),
    reasoning_effort: $('#setEffort').value,
    system_prompt: $('#setSystem').value,
    stop: s.params.stop || ''
  });
  const body = {
    active_provider: s.active_provider, chat_model: $('#setModelId').value.trim() || s.chat_model,
    chat_source: s.chat_source || 'online', theme: s.theme, demo_mode: s.demo_mode,
    params,
    provider: { id: p.id, name: p.name, base_url: $('#setBaseUrl').value.trim(), api_key: $('#setApiKey').value.trim() }
  };
  try {
    await api('/api/settings', { method: 'POST', body });
    const d = await api('/api/settings'); state.settings = d;
    renderSettings(); updateTopBar(); refreshContextStats();
    $('#setApiKey').value = '';
    toast('设置已保存到本机', 'ok');
  } catch (e) { toast('保存失败：' + e.message, 'err'); }
}
function exportAll() {
  const data = { exported_at: new Date().toISOString(), conversations: state.conversations, favorites: state.favorites, params: (state.settings || {}).params || {} };
  downloadFile('ai-model-studio-backup.json', JSON.stringify(data, null, 2));
  toast('数据已导出（不含 API 密钥）', 'ok');
}
function importAll(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const d = JSON.parse(reader.result);
      let n = 0;
      for (const c of (d.conversations || [])) { await api('/api/conversations', { method: 'POST', body: c }); n++; }
      for (const f of (d.favorites || [])) await api('/api/favorites', { method: 'POST', body: { id: f } });
      await loadConversations(); await loadFavorites();
      toast(`已导入 ${n} 个会话`, 'ok');
    } catch (e) { toast('导入失败：文件格式不正确', 'err'); }
  };
  reader.readAsText(file);
}

/* ---------------- 数据加载 ---------------- */
async function loadSettings() { try { state.settings = await api('/api/settings'); applyTheme(state.settings.theme || 'dark'); } catch (e) { state.settings = { providers: [], params: DEFAULT_PARAMS, active_provider: 'openrouter', chat_model: 'openai/gpt-4o', chat_source: 'online', theme: 'dark' }; } }
async function loadConversations() {
  try { const d = await api('/api/conversations'); state.conversations = d.conversations || []; }
  catch (e) { state.conversations = []; }
  if (!state.conversations.length) newConversation(false);
  else switchConversation(state.conversations[0].id);
  renderConversations();
}
async function loadFavorites() { try { state.favorites = (await api('/api/favorites')).favorites || []; } catch (e) { state.favorites = []; } }

/* ---------------- 图片 / 语音输入 ---------------- */
function renderImageTray() {
  $('#imageTray').innerHTML = state.images.map((u, i) => `<div class="img-chip"><img src="${esc(u)}" alt="图片 ${i + 1}"><button data-i="${i}"><svg><use href="#i-x"/></svg></button></div>`).join('');
  $$('#imageTray button').forEach(b => b.onclick = () => { state.images.splice(+b.dataset.i, 1); renderImageTray(); });
}
function handleImages(files) {
  Array.from(files).slice(0, 4).forEach(f => {
    if (!f.type.startsWith('image/')) return;
    const r = new FileReader();
    r.onload = () => { state.images.push(r.result); renderImageTray(); toast('图片已加入，将随消息发送（需模型支持图像理解）', 'info', 2600); };
    r.readAsDataURL(f);
  });
  $('#imageInput').value = '';
}
function startVoice() {
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R) return toast('当前浏览器不支持语音识别，请使用 Chrome / Edge', 'warn');
  const rec = new R();
  rec.lang = 'zh-CN'; rec.interimResults = false; rec.continuous = false;
  $('#micBtn').classList.add('on');
  toast('正在聆听，请说话…', 'info', 2000);
  rec.onresult = (e) => {
    const t = e.results[0][0].transcript;
    $('#inputBox').value = ($('#inputBox').value ? $('#inputBox').value + ' ' : '') + t;
    $('#inputBox').focus(); autoGrow();
  };
  rec.onerror = (e) => toast('语音识别失败：' + e.error, 'err');
  rec.onend = () => $('#micBtn').classList.remove('on');
  rec.start();
}
function autoGrow() {
  const t = $('#inputBox'); t.style.height = 'auto'; t.style.height = Math.min(180, t.scrollHeight) + 'px';
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  $$('.rail-btn[data-view]').forEach(b => b.onclick = () => switchView(b.dataset.view));
  $('#themeToggle').onclick = () => { applyTheme(state.theme === 'dark' ? 'light' : 'dark'); if (state.settings) { state.settings.theme = state.theme; api('/api/settings', { method: 'POST', body: { theme: state.theme } }).catch(() => {}); } };
  $('#syncBtn').onclick = () => { switchView('models'); loadModels(true); };
  $('#overlay').onclick = closeLayers;
  $('#modalClose').onclick = closeLayers;
  $('#drawerClose').onclick = closeLayers;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLayers(); });

  // 会话
  $('#newConvBtn').onclick = () => newConversation();
  $('#convSearch').oninput = renderConversations;

  // 模型快速切换
  $('#modelSelectBtn').onclick = (e) => { e.stopPropagation(); $('#modelPopover').classList.toggle('show'); renderPopover(); $('#popoverSearch').focus(); };
  $('#popoverSearch').oninput = renderPopover;
  $('#popoverAll').onclick = () => { closeLayers(); switchView('models'); };
  document.addEventListener('click', e => { if (!e.target.closest('#modelPopover') && !e.target.closest('#modelSelectBtn')) $('#modelPopover').classList.remove('show'); });

  // 输入区
  $('#inputBox').oninput = autoGrow;
  $('#inputBox').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); } };
  $('#sendBtn').onclick = sendMessage;
  $('.welcome').addEventListener('click', e => { const b = e.target.closest('.wcard'); if (b) { $('#inputBox').value = b.dataset.prompt; autoGrow(); $('#inputBox').focus(); } });
  $('#imageBtn').onclick = () => $('#imageInput').click();
  $('#imageInput').onchange = e => handleImages(e.target.files);
  $('#micBtn').onclick = startVoice;
  $('#thinkBtn').onclick = () => {
    state.reasoning = !state.reasoning;
    $('#thinkBtn').classList.toggle('on', state.reasoning);
    toast(state.reasoning ? '已开启深度思考（模型支持时返回思维链）' : '已关闭深度思考', 'info', 2200);
  };
  $('#ctxBtn').onclick = openContextModal;
  $('#clearBtn').onclick = () => confirmModal('清空会话', '确定清空当前会话的所有消息吗？', () => { state.messages = []; renderMessages(); saveConversation(); refreshContextStats(); toast('会话已清空', 'ok'); });
  $('#exportBtn').onclick = exportConversation;
  $('#miniParam').onclick = () => switchView('settings');
  // 粘贴图片
  $('#inputBox').addEventListener('paste', e => { const fs = Array.from((e.clipboardData || {}).files || []).filter(f => f.type.startsWith('image/')); if (fs.length) { e.preventDefault(); handleImages(fs); } });

  // 模型广场
  $('#refreshModelsBtn').onclick = () => loadModels(true);
  $('#compareBtn').onclick = openDrawer;
  let searchTimer;
  $('#modelSearch').oninput = e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.filters.q = e.target.value; renderModels(); }, 160); };
  $('#clearSearch').onclick = () => { $('#modelSearch').value = ''; state.filters.q = ''; renderModels(); };
  $('#sortBy').onchange = e => { state.filters.sort = e.target.value; renderModels(); };
  $$('#layoutSeg button').forEach(b => b.onclick = () => { $$('#layoutSeg button').forEach(x => x.classList.remove('active')); b.classList.add('active'); state.filters.layout = b.dataset.layout; renderModels(); });
  $$('[data-cap]').forEach(cb => cb.onchange = () => { cb.checked ? state.filters.caps.add(cb.dataset.cap) : state.filters.caps.delete(cb.dataset.cap); renderModels(); });
  $('#filterParams').onchange = e => { state.filters.params = e.target.value; renderModels(); };
  $('#filterContext').onchange = e => { state.filters.context = Number(e.target.value); renderModels(); };
  $('#filterVendor').onchange = e => { state.filters.vendor = e.target.value; renderModels(); };
  $('#resetFilterBtn').onclick = () => {
    state.filters = { caps: new Set(), params: '', context: 0, vendor: '', q: '', sort: 'default', layout: state.filters.layout };
    $$('[data-cap]').forEach(c => c.checked = false);
    $('#filterParams').value = ''; $('#filterContext').value = '0'; $('#filterVendor').value = ''; $('#modelSearch').value = ''; $('#sortBy').value = 'default';
    renderModels(); toast('筛选条件已重置', 'ok', 1600);
  };

  // 本地模型
  $('#refreshLocalBtn').onclick = loadLocal;
  $('#addEndpointBtn').onclick = openEndpointModal;
  $('#addEndpointBtn2').onclick = openEndpointModal;
  $('#pullName').oninput = e => { $('#pullCmd').textContent = `ollama pull ${e.target.value || 'qwen3:8b'}`; };
  $('#copyCmd').onclick = () => { navigator.clipboard.writeText($('#pullCmd').textContent); toast('命令已复制', 'ok', 1500); };
  $('#quickModels').innerHTML = ['qwen3:8b', 'qwen3:4b', 'llama3.2:3b', 'gemma3:4b', 'deepseek-r1:7b', 'phi4:14b', 'mistral:7b', 'nomic-embed-text']
    .map(n => `<button class="qm">${n}</button>`).join('');
  $$('#quickModels .qm').forEach(b => b.onclick = () => { $('#pullName').value = b.textContent; $('#pullCmd').textContent = 'ollama pull ' + b.textContent; });
  $('#pullBtn').onclick = async () => {
    const name = $('#pullName').value.trim(), ep = $('#pullEndpoint').value;
    if (!name) return toast('请填写模型名称', 'warn');
    try {
      const r = await api('/api/local/pull', { method: 'POST', body: { name, endpoint_id: ep } });
      if (r.error) return toast(r.error, 'err');
      toast('开始拉取模型，进度见下方', 'ok');
      const d = await api('/api/local/models'); state.local = d; updatePullState(d.pull || {});
    } catch (e) { toast('拉取失败：' + e.message, 'err'); }
  };

  // 设置
  $('#saveSettingsBtn').onclick = saveSettings;
  $('#toggleKey').onclick = () => { const i = $('#setApiKey'); i.type = i.type === 'password' ? 'text' : 'password'; $('#toggleKey').innerHTML = `<svg><use href="#i-${i.type === 'password' ? 'eye' : 'eyeoff'}"/></svg>`; };
  $('#resetParamsBtn').onclick = () => { Object.assign(state.settings.params, DEFAULT_PARAMS); renderSettings(); toast('参数已恢复默认，记得保存', 'info'); };
  $$('#themeSeg button').forEach(b => b.onclick = () => { applyTheme(b.dataset.theme); state.settings.theme = b.dataset.theme; });
  $$('.side-nav-btn').forEach(b => b.onclick = () => {
    $$('.side-nav-btn').forEach(x => x.classList.remove('active')); b.classList.add('active');
    const t = $('#' + b.dataset.anchor); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#exportDataBtn').onclick = exportAll;
  $('#importDataBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = e => { if (e.target.files[0]) importAll(e.target.files[0]); e.target.value = ''; };
  $('#clearAllBtn').onclick = () => confirmModal('清空全部会话', '将删除本机保存的所有会话记录（配置与密钥保留），确定继续吗？', async () => {
    for (const c of state.conversations.slice()) { try { await api('/api/conversations/' + encodeURIComponent(c.id), { method: 'DELETE' }); } catch (e) {} }
    state.conversations = []; newConversation(false); toast('全部会话已清空', 'ok');
  });
  // 关闭 / 刷新页面前兜底保存，避免防抖窗口内丢失最后一轮对话
  window.addEventListener('beforeunload', () => {
    const c = state.conversations.find(x => x.id === state.currentId);
    if (!c || !state.messages.length) return;
    c.messages = state.messages.slice();
    c.updated = Date.now() / 1000;
    try {
      navigator.sendBeacon('/api/conversations', new Blob(
        [JSON.stringify({ id: c.id, title: c.title, messages: c.messages, model: c.model || '' })],
        { type: 'application/json' }));
    } catch (e) { /* 忽略 */ }
  });
}

/* ---------------- 启动 ---------------- */
(async function init() {
  bindEvents();
  applyTheme('dark');
  await Promise.all([loadSettings(), loadModels(), loadFavorites(), loadConversations()]);
  renderSettings();
  updateTopBar();
  refreshContextStats();
  const urlView = new URLSearchParams(location.search).get('view');
  switchView(['chat', 'models', 'local', 'settings'].includes(urlView) ? urlView : 'chat');
  // 后台探测本地端点（不阻塞界面）
  api('/api/local/models').then(d => { state.local = d; }).catch(() => {});
  api('/api/health').then(() => { $('#railStatus').title = '本地服务运行正常'; }).catch(() => {
    $('#railStatus').innerHTML = '<span class="dot warn"></span>';
    $('#railStatus').title = '本地服务未连接';
  });
})().catch(e => {
  console.error('[初始化失败]', e);
  document.title = 'INIT_ERROR: ' + e.message;
  toast('界面初始化失败：' + e.message, 'err', 10000);
});
