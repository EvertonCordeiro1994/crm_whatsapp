(() => {
  if (window.__crmKanban) return;
  window.__crmKanban = true;

  const LEADS_ID = 'leads';
  const SCHEMA = 2;           // versão do formato dos dados salvos (base para migrações futuras)

  // Seletores do WhatsApp Web centralizados: se o WhatsApp mudar o HTML, ajuste só aqui.
  // Cada lista é testada em ordem; o primeiro seletor que achar o elemento vale.
  const SEL = {
    pane: ['#pane-side', '[data-testid="chat-list"]'],
    row: '[role="listitem"], [role="row"]',
    title: 'span[title]',
    groupIcon: '[data-icon*="group"]',
    header: ['[data-testid="conversation-info-header-chat-title"]', '#main header span[title]'],   // linha do nome/número do chat aberto
    search: ['#side [contenteditable="true"]'],
  };
  const pick = list => { for (const sel of list) { const el = document.querySelector(sel); if (el) return el; } return null; };
  const DEFAULT_COLS = ['1ª tentativa', '2ª tentativa', '3ª tentativa', 'Acompanhar', 'Proposta enviada', 'Fechado'];
  let state = {
    cols: [{ id: LEADS_ID, name: 'Leads a tratar', fixed: true }, ...DEFAULT_COLS.map((name, i) => ({ id: 'c' + i, name }))],
    cards: [],
    showArchived: false,
  };
  let known = new Set();      // conversas já vistas (não viram lead de novo)
  let baselineScans = 0;      // varreduras feitas durante a leitura inicial
  let baselineDone = false;   // primeira leitura só "memoriza" as conversas existentes
  let search = '';
  let editing = null;

  const uid = () => Math.random().toString(36).slice(2, 9);
  const save = () => chrome.storage.local.set({ crm: state });
  const saveKnown = () => chrome.storage.local.set({ crmKnown: { list: [...known].slice(-5000), done: baselineDone } });
  const esc = (s = '') => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = n => (n ? Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '');
  const isPhoneTitle = t => /^[+\d\s()-]{8,}$/.test(t);

  function ensureLeads() {
    const i = state.cols.findIndex(c => c.id === LEADS_ID);
    if (i === -1) state.cols.unshift({ id: LEADS_ID, name: 'Leads a tratar', fixed: true });
    else { const [l] = state.cols.splice(i, 1); l.fixed = true; state.cols.unshift(l); }
  }

  // Garante a estrutura dos dados (ao carregar e ao importar backup) e resgata cards sem coluna.
  function normalizeState() {
    if (!Array.isArray(state.cols)) state.cols = [];
    if (!Array.isArray(state.cards)) state.cards = [];
    ensureLeads();
    const colIds = new Set(state.cols.map(c => c.id));
    for (const c of state.cards) {
      if (!c.id) c.id = uid();
      if (!colIds.has(c.col)) c.col = LEADS_ID;      // card órfão volta para "Leads a tratar"
      if (!Array.isArray(c.aliases)) c.aliases = [];
      c.archived = !!c.archived;
    }
    state.showArchived = !!state.showArchived;
    state.v = SCHEMA;
  }

  // ---------- WhatsApp Web: chat aberto / abrir conversas ----------
  function currentChat() {
    const el = pick(SEL.header);
    if (!el) return null;
    // O span do título do cabeçalho não tem atributo title: o nome/número é o texto dele.
    const name = (el.getAttribute('title') || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!name) return null;
    return { name, phone: isPhoneTitle(name) ? name.replace(/\D/g, '') : '' };
  }

  function openChatByPhone(phone) {
    const a = document.createElement('a');
    a.href = 'https://wa.me/' + phone;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function openChatByTitle(title) {
    const p = pick(SEL.pane);
    const span = p && [...p.querySelectorAll(SEL.title)].find(s => s.getAttribute('title') === title);
    const row = span && (span.closest(SEL.row) || span);
    if (!row) return false;
    ['mousedown', 'mouseup', 'click'].forEach(t => row.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })));
    return true;
  }

  // Procura o card de uma conversa pelo título atual, por títulos antigos (aliases) ou pelo telefone.
  function findCard(name) {
    const digits = isPhoneTitle(name) ? name.replace(/\D/g, '') : '';
    return state.cards.find(c =>
      c.key === name || c.name === name || (c.aliases || []).includes(name) || (digits && c.phone === digits));
  }

  // Depois de abrir um chat pelo telefone, lê o título que o WhatsApp passou a mostrar (ex.: o número
  // virou contato salvo) e guarda o título antigo como alias, para não gerar lead duplicado.
  function adoptOpenChatTitle(card) {
    const before = currentChat()?.name;
    let tries = 0;
    const t = setInterval(() => {
      const chat = currentChat();
      if (chat && chat.name !== before) {
        clearInterval(t);
        const other = findCard(chat.name);
        if (chat.name !== card.key && (!other || other === card) && (!chat.phone || chat.phone === card.phone)) {
          const aliases = (card.aliases ||= []);
          if (card.key && !aliases.includes(card.key)) aliases.push(card.key);
          card.key = chat.name;
          known.add(chat.name);
          saveKnown(); save();
        }
      } else if (++tries > 16) clearInterval(t);
    }, 500);
  }

  // ---------- Detecção automática de novas conversas ----------
  const TIME_RE = /^\d{1,2}:\d{2}(\s?[AaPp][Mm])?$/;

  function readRows() {
    const p = pick(SEL.pane);
    if (!p) return [];
    const pRect = p.getBoundingClientRect();
    return [...p.querySelectorAll(SEL.row)].map(r => {
      const titles = [...r.querySelectorAll(SEL.title)].map(s => s.getAttribute('title')).filter(Boolean);
      if (!titles[0]) return null;
      return {
        name: titles[0],
        last: titles[1] || '',
        group: !!r.querySelector(SEL.groupIcon),
        today: [...r.querySelectorAll('span,div')].some(e => e.children.length === 0 && TIME_RE.test(e.textContent.trim())),
        atTop: p.scrollTop < 200 && r.getBoundingClientRect().top - pRect.top < 650,
      };
    }).filter(Boolean);
  }

  function searchIsEmpty() {
    const s = pick(SEL.search);
    return !s || !s.textContent.trim();
  }

  function scan() {
    // Com texto na busca do WhatsApp a lista mostra resultados filtrados: não dá para confiar nela.
    if (!searchIsEmpty()) return;
    const rows = readRows();
    if (!rows.length) return;
    let cardsChanged = false, knownChanged = false, added = 0;

    for (const r of rows) {
      const card = findCard(r.name);
      if (card) {
        if (r.last && card.last !== r.last) { card.last = r.last; cardsChanged = true; }
        if (!known.has(r.name)) { known.add(r.name); knownChanged = true; }
        continue;
      }
      if (known.has(r.name)) continue;
      if (baselineDone && r.today && r.atTop && !r.group) {
        state.cards.push({
          id: uid(), col: LEADS_ID, key: r.name, name: r.name, aliases: [],
          phone: isPhoneTitle(r.name) ? r.name.replace(/\D/g, '') : '',
          value: '', note: '', last: r.last, auto: true, archived: false, created: Date.now(),
        });
        cardsChanged = true;
      }
      known.add(r.name);
      knownChanged = true;
      added++;
    }

    if (!baselineDone) {
      // A lista do WhatsApp carrega aos poucos: a leitura inicial só termina quando uma
      // varredura não encontra nenhuma conversa nova (lista estável).
      baselineScans++;
      if (added === 0 && baselineScans >= 2) { baselineDone = true; knownChanged = true; }
      else scheduleScan();
    }
    if (knownChanged) saveKnown();
    if (cardsChanged) { save(); render(); }
  }

  let scanTimer, observer, observed;
  const scheduleScan = () => { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 1200); };
  function startWatching() {
    setInterval(() => {
      const p = pick(SEL.pane);
      if (!p || p === observed) return;
      observed = p;
      observer?.disconnect();
      observer = new MutationObserver(scheduleScan);
      observer.observe(p, { childList: true, subtree: true, characterData: true });
      scheduleScan();
    }, 2000);
  }

  // ---------- UI (Shadow DOM) ----------
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;width:0;height:0';
  const root = host.attachShadow({ mode: 'open' });
  document.documentElement.appendChild(host);

  root.innerHTML = `
  <style>
    *{box-sizing:border-box;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif}
    button{cursor:pointer;border:0;border-radius:8px;background:#2a3547;color:#e6edf6;padding:7px 12px;font-size:13px}
    button:hover{background:#34425a}
    button:disabled{opacity:.35;cursor:default}
    button.primary{background:#1fa971;color:#fff}
    button.primary:hover{background:#198f60}
    button.danger{background:#5a2a30;color:#ffd7da}
    button.danger:hover{background:#74333b}
    #fab{position:fixed;right:18px;bottom:90px;width:48px;height:48px;border-radius:50%;background:#1fa971;color:#fff;font-size:22px;box-shadow:0 4px 14px #0006;display:flex;align-items:center;justify-content:center;padding:0}
    #fab:hover{background:#198f60}
    #badge{position:absolute;top:-4px;right:-4px;min-width:20px;height:20px;border-radius:10px;background:#e5484d;color:#fff;font-size:11px;display:none;align-items:center;justify-content:center;padding:0 5px}
    #panel{position:fixed;inset:0;background:#141b27;color:#e6edf6;display:none;flex-direction:column}
    #panel.open{display:flex}
    #bar{display:flex;align-items:center;gap:14px;padding:14px 20px;border-bottom:1px solid #26324a}
    #bar h1{font-size:20px;margin:0 8px 0 0}
    #bar input[type=text]{background:#1d2738;border:1px solid #2c3a52;color:#e6edf6;border-radius:8px;padding:7px 10px;width:240px}
    #bar label{font-size:13px;display:flex;gap:6px;align-items:center;cursor:pointer}
    .sp{flex:1}
    #board{flex:1;display:flex;gap:14px;padding:16px 20px;overflow-x:auto;align-items:flex-start}
    .col{flex:0 0 290px;max-height:100%;display:flex;flex-direction:column;background:#1a2333;border-radius:10px;border-top:3px solid #1fa971}
    .col:nth-child(2n){border-color:#b8b02c}.col:nth-child(3n){border-color:#2f8fe0}.col:nth-child(4n){border-color:#a58df0}.col:nth-child(5n){border-color:#e0782f}
    .col.fixed{border-color:#f2b84b;background:#1d2636}
    .col.over{outline:2px dashed #1fa971}
    .ch{padding:10px 12px;display:flex;align-items:center;gap:4px}
    .ch b{flex:1;font-size:14px}
    .ch b[data-act=rename]{cursor:text}
    .ch small{display:block;color:#8a97ad;font-size:11px;font-weight:400}
    .ch button{padding:3px 8px}
    .cards{overflow-y:auto;padding:0 10px 10px;display:flex;flex-direction:column;gap:8px;min-height:40px}
    .card{background:#232f44;border-radius:8px;padding:10px;cursor:grab}
    .card.arch{opacity:.5}
    .card.dragging{opacity:.35}
    .card.drop-top{box-shadow:0 -3px 0 #1fa971}
    .card.drop-bottom{box-shadow:0 3px 0 #1fa971}
    .card .n{font-weight:600;font-size:14px}
    .card .p,.card .v,.card .t,.card .l{font-size:12px;color:#9fb0c8;margin-top:3px}
    .card .t{white-space:pre-wrap}
    .card .l{color:#8a97ad;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .card .v{color:#5fd6a0}
    .acts{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
    .acts button{padding:3px 8px;font-size:12px}
    #modal{position:fixed;inset:0;background:#000a;display:none;align-items:center;justify-content:center}
    #modal.open{display:flex}
    #form{background:#1a2333;color:#e6edf6;border-radius:12px;padding:20px;width:380px;display:flex;flex-direction:column;gap:10px}
    #form h2{margin:0 0 4px;font-size:16px}
    #form label{font-size:12px;color:#9fb0c8;display:flex;flex-direction:column;gap:4px}
    #form input,#form textarea,#form select{background:#141b27;border:1px solid #2c3a52;color:#e6edf6;border-radius:8px;padding:8px;font-size:14px;width:100%}
    #form textarea{min-height:80px;resize:vertical}
    .row{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}
  </style>
  <button id="fab" title="Abrir CRM">▦<span id="badge"></span></button>
  <div id="panel">
    <div id="bar">
      <h1>CRM Kanban</h1>
      <button id="addChat" class="primary" title="Adiciona a conversa aberta no WhatsApp">+ Conversa atual</button>
      <button id="addCol">+ Coluna</button>
      <input id="q" type="text" placeholder="Pesquisar...">
      <label><input id="arch" type="checkbox"> Exibir arquivados</label>
      <button id="exportBtn" title="Baixar um backup (.json) dos seus dados">Exportar</button>
      <button id="importBtn" title="Restaurar dados de um backup (.json)">Importar</button>
      <input id="importFile" type="file" accept="application/json,.json" hidden>
      <div class="sp"></div>
      <button id="close">Fechar</button>
    </div>
    <div id="board"></div>
  </div>
  <div id="modal"><div id="form"></div></div>`;

  const $ = s => root.querySelector(s);
  const panel = $('#panel'), board = $('#board'), modal = $('#modal'), form = $('#form'), badge = $('#badge');

  function updateBadge() {
    const n = state.cards.filter(c => c.col === LEADS_ID && !c.archived).length;
    badge.textContent = n > 99 ? '99+' : n;
    badge.style.display = n ? 'flex' : 'none';
  }

  function render() {
    const q = search.toLowerCase();
    board.innerHTML = state.cols.map((col, idx) => {
      const all = state.cards.filter(c => c.col === col.id && (state.showArchived || !c.archived));
      const cards = all.filter(c => !q || [c.name, c.phone, c.note, c.last].join(' ').toLowerCase().includes(q));
      const total = all.reduce((s, c) => s + (Number(c.value) || 0), 0);
      const mover = col.fixed ? '' : `
        <button data-act="left" title="Mover para a esquerda" ${idx <= 1 ? 'disabled' : ''}>‹</button>
        <button data-act="right" title="Mover para a direita" ${idx === state.cols.length - 1 ? 'disabled' : ''}>›</button>`;
      return `<div class="col ${col.fixed ? 'fixed' : ''}" data-col="${esc(col.id)}">
        <div class="ch"><b ${col.fixed ? '' : 'data-act="rename" title="Clique duas vezes para renomear"'}>${esc(col.name)}
          <small>${all.length} itens · ${total ? money(total) : 'Nenhum valor negociado'}</small></b>
          ${mover}
          <button data-act="new" title="Novo contato">+</button>
          ${!col.fixed && !state.cards.some(c => c.col === col.id) ? '<button data-act="delcol" title="Excluir coluna">✕</button>' : ''}
        </div>
        <div class="cards">${cards.map(c => `
          <div class="card ${c.archived ? 'arch' : ''}" draggable="true" data-id="${esc(c.id)}">
            <div class="n">${esc(c.name || 'Sem nome')}</div>
            ${c.phone ? `<div class="p">+${esc(c.phone)}</div>` : ''}
            ${c.last ? `<div class="l">${esc(c.last)}</div>` : ''}
            ${c.value ? `<div class="v">${money(c.value)}</div>` : ''}
            ${c.note ? `<div class="t">${esc(c.note)}</div>` : ''}
            <div class="acts">
              <button data-act="chat">Abrir chat</button>
              <button data-act="edit">Editar</button>
              <button data-act="archive">${c.archived ? 'Restaurar' : 'Arquivar'}</button>
              ${c.archived ? '<button data-act="delcard" class="danger" title="Excluir definitivamente">Excluir</button>' : ''}
            </div>
          </div>`).join('')}</div></div>`;
    }).join('');
    updateBadge();
  }

  function openForm(card) {
    editing = card;
    form.innerHTML = `
      <h2>${card.id ? 'Editar contato' : 'Novo contato'}</h2>
      <input id="fName" placeholder="Nome" value="${esc(card.name)}">
      <input id="fPhone" placeholder="Telefone com DDI+DDD (ex: 5551999998888)" value="${esc(card.phone)}">
      <input id="fValue" type="number" step="0.01" placeholder="Valor negociado (R$)" value="${esc(card.value)}">
      <textarea id="fNote" placeholder="Anotações">${esc(card.note)}</textarea>
      <div class="row"><button id="fCancel">Cancelar</button><button id="fSave" class="primary">Salvar</button></div>`;
    modal.classList.add('open');
    root.querySelector('#fName').focus();
  }

  function saveForm() {
    const data = {
      name: root.querySelector('#fName').value.trim(),
      phone: root.querySelector('#fPhone').value.replace(/\D/g, ''),
      value: root.querySelector('#fValue').value,
      note: root.querySelector('#fNote').value,
    };
    if (!data.name && !data.phone) { root.querySelector('#fName').focus(); return; }
    if (editing.id) { const target = state.cards.find(c => c.id === editing.id); if (target) Object.assign(target, data); }
    else {
      const key = editing.key || data.name;
      state.cards.push({ id: uid(), col: editing.col, key, aliases: [], archived: false, created: Date.now(), ...data });
      if (key) { known.add(key); saveKnown(); }
    }
    modal.classList.remove('open');
    save(); render();
  }

  function openColForm() {
    form.innerHTML = `
      <h2>Nova coluna</h2>
      <input id="fColName" placeholder="Nome da coluna">
      <label>Posição
        <select id="fColPos">${state.cols.map((c, i) => `<option value="${i + 1}">Depois de “${esc(c.name)}”</option>`).join('')}</select>
      </label>
      <div class="row"><button id="fCancel">Cancelar</button><button id="fColSave" class="primary">Criar coluna</button></div>`;
    root.querySelector('#fColPos').selectedIndex = state.cols.length - 1;
    modal.classList.add('open');
    root.querySelector('#fColName').focus();
  }

  function saveColForm() {
    const name = root.querySelector('#fColName').value.trim();
    if (!name) return;
    const pos = Math.max(1, parseInt(root.querySelector('#fColPos').value, 10));
    state.cols.splice(pos, 0, { id: 'c' + uid(), name });
    modal.classList.remove('open');
    save(); render();
  }

  function moveCol(id, dir) {
    const i = state.cols.findIndex(c => c.id === id), j = i + dir;
    if (j < 1 || j >= state.cols.length) return; // a coluna Leads fica sempre em 1º
    [state.cols[i], state.cols[j]] = [state.cols[j], state.cols[i]];
    save(); render();
  }

  // ---------- Backup ----------
  function exportData() {
    const data = { app: 'crm-kanban-whatsapp', v: SCHEMA, exportedAt: new Date().toISOString(), crm: state, known: [...known] };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'crm-whatsapp-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function importData(file) {
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); } catch { return alert('Arquivo inválido: não é um JSON.'); }
      if (!data || data.app !== 'crm-kanban-whatsapp' || !data.crm || !Array.isArray(data.crm.cols) || !Array.isArray(data.crm.cards)) {
        return alert('Este arquivo não parece ser um backup do CRM Kanban.');
      }
      if (!confirm('Importar ' + data.crm.cards.length + ' contatos e ' + data.crm.cols.length + ' colunas? Isso SUBSTITUI os dados atuais.')) return;
      state = { ...state, ...data.crm };
      for (const n of data.known || []) known.add(n);
      normalizeState();
      save(); saveKnown(); render();
    };
    reader.readAsText(file);
  }

  // ---------- Eventos ----------
  $('#fab').onclick = () => { panel.classList.add('open'); render(); };
  $('#close').onclick = () => panel.classList.remove('open');
  $('#q').oninput = e => { search = e.target.value; render(); };
  $('#arch').onchange = e => { state.showArchived = e.target.checked; save(); render(); };
  $('#addCol').onclick = openColForm;
  $('#exportBtn').onclick = exportData;
  $('#importBtn').onclick = () => $('#importFile').click();
  $('#importFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importData(f); };
  $('#addChat').onclick = () => {
    const chat = currentChat();
    if (!chat) return alert('Abra uma conversa no WhatsApp primeiro e clique de novo.');
    openForm({ col: LEADS_ID, key: chat.name, name: chat.name, phone: chat.phone, value: '', note: '' });
  };

  modal.addEventListener('click', e => {
    if (e.target.id === 'fSave') saveForm();
    if (e.target.id === 'fColSave') saveColForm();
    if (e.target.id === 'fCancel' || e.target === modal) modal.classList.remove('open');
  });
  root.addEventListener('keydown', e => { if (e.key === 'Escape') modal.classList.remove('open'); });

  board.addEventListener('click', e => {
    const act = e.target.dataset.act;
    if (!act) return;
    const colEl = e.target.closest('.col');
    const cardEl = e.target.closest('.card');
    const card = cardEl && state.cards.find(c => c.id === cardEl.dataset.id);
    if (act === 'new') openForm({ col: colEl.dataset.col, name: '', phone: '', value: '', note: '' });
    if (act === 'edit') openForm(card);
    if (act === 'archive') { card.archived = !card.archived; save(); render(); }
    if (act === 'left') moveCol(colEl.dataset.col, -1);
    if (act === 'right') moveCol(colEl.dataset.col, 1);
    if (act === 'chat') {
      // 1º tenta achar a conversa na lista (não recarrega a página); 2º usa o link do telefone.
      const titles = [card.key, card.name, ...(card.aliases || [])].filter(Boolean);
      if (titles.some(t => openChatByTitle(t))) panel.classList.remove('open');
      else if (card.phone) { panel.classList.remove('open'); adoptOpenChatTitle(card); openChatByPhone(card.phone); }
      else alert('Não encontrei essa conversa na lista do WhatsApp. Role a lista ou procure pelo nome.');
    }
    if (act === 'delcard' && card && confirm('Excluir "' + (card.name || 'este contato') + '" definitivamente? Não dá para desfazer.')) {
      state.cards = state.cards.filter(c => c.id !== card.id);
      save(); render();
    }
    if (act === 'delcol') {
      const id = colEl.dataset.col;
      if (state.cards.some(c => c.col === id)) return alert('Esta coluna ainda tem cards (inclusive arquivados). Mova ou exclua os cards antes.');
      state.cols = state.cols.filter(c => c.id !== id);
      save(); render();
    }
  });
  board.addEventListener('dblclick', e => {
    if (e.target.closest('[data-act="rename"]')) {
      const col = state.cols.find(c => c.id === e.target.closest('.col').dataset.col);
      const name = prompt('Renomear coluna:', col.name);
      if (name?.trim()) { col.name = name.trim(); save(); render(); }
    }
  });

  // Arrastar e soltar: muda de coluna e também reordena dentro da coluna
  let dragId = null;
  const clearMarks = () => board.querySelectorAll('.over,.drop-top,.drop-bottom').forEach(el => el.classList.remove('over', 'drop-top', 'drop-bottom'));
  const clearAll = () => { clearMarks(); board.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging')); dragId = null; };
  const afterMiddle = (el, e) => { const r = el.getBoundingClientRect(); return e.clientY >= r.top + r.height / 2; };

  board.addEventListener('dragstart', e => {
    const c = e.target.closest('.card');
    if (!c) return;
    dragId = c.dataset.id;
    c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  });
  board.addEventListener('dragover', e => {
    const col = e.target.closest('.col');
    if (!dragId || !col) return;
    e.preventDefault();
    clearMarks();
    col.classList.add('over');
    const card = e.target.closest('.card');
    if (card && card.dataset.id !== dragId) card.classList.add(afterMiddle(card, e) ? 'drop-bottom' : 'drop-top');
  });
  // só limpa o destaque quando o cursor sai do quadro (evita piscar ao passar por elementos filhos)
  board.addEventListener('dragleave', e => { if (!e.relatedTarget || !board.contains(e.relatedTarget)) clearMarks(); });
  board.addEventListener('dragend', clearAll);
  board.addEventListener('drop', e => {
    const colEl = e.target.closest('.col');
    if (!colEl || !dragId) return;
    e.preventDefault();
    const card = state.cards.find(c => c.id === dragId);
    const targetEl = e.target.closest('.card');
    if (!card || (targetEl && targetEl.dataset.id === dragId)) return clearAll();   // soltou em si mesmo
    const after = targetEl ? afterMiddle(targetEl, e) : false;
    const targetId = targetEl ? targetEl.dataset.id : null;
    clearAll();
    card.col = colEl.dataset.col;
    state.cards = state.cards.filter(c => c !== card);
    const ti = targetId ? state.cards.findIndex(c => c.id === targetId) : -1;
    if (ti === -1) state.cards.push(card);                 // solto na coluna (fora de um card): vai para o fim
    else state.cards.splice(after ? ti + 1 : ti, 0, card);
    save(); render();
  });

  // ---------- Carregar dados salvos ----------
  chrome.storage.local.get(['crm', 'crmKnown'], r => {
    if (r.crm) state = { ...state, ...r.crm };
    normalizeState();
    if (r.crm && r.crm.v !== SCHEMA) save();   // grava os dados antigos já migrados
    if (r.crmKnown) { known = new Set(r.crmKnown.list || []); baselineDone = !!r.crmKnown.done; }
    render();
    startWatching();
  });
})();
