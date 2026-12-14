/* 亚空间Library 阅读器（三栏：目录 / 正文 / 随笔） */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const params = new URLSearchParams(location.search);
  const bookId = Number(params.get('book')) || 0;

  const state = {
    book: null,
    chapters: [],
    chapterIdx: 0,
    anns: [],
    paras: [],
    para: 0,        // 当前可见段落（0 起）
    cursor: 0,      // 已保存的章节位置，用于判断是否需要落盘
    noteId: null,
    bookmarks: [],
  };

  /* ------------------------------------------------ 工具 */
  function toast(msg, ms) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => t.classList.remove('show'), ms || 2400);
  }

  function meta(msg) {
    const el = $('#meta');
    if (el) el.textContent = msg;
  }

  /* ------------------------------------------------ 渲染 */
  /* 标注类别：带批注文字的一律按「批注」显示
   * （兼容旧数据里批注被误存成 style=underline 的记录） */
  function markKind(a) {
    if (!a) return 'highlight';
    if (a.note) return 'note';
    return a.style || 'highlight';
  }

  function renderParagraph(p, text, pi) {
    const marks = (state.anns || []).filter((a) => a.para === pi && !a.deleted);
    if (!marks.length) {
      p.textContent = text;
      return;
    }

    const bounds = new Set([0, text.length]);
    marks.forEach((m) => {
      bounds.add(Math.max(0, Math.min(text.length, m.start)));
      bounds.add(Math.max(0, Math.min(text.length, m.end)));
    });
    const pts = Array.from(bounds).sort((a, b) => a - b);
    const pinned = new Set();

    for (let i = 0; i < pts.length - 1; i++) {
      const s = pts[i];
      const e = pts[i + 1];
      if (e <= s) continue;
      const covering = marks.filter((m) => m.start <= s && m.end >= e);
      const seg = document.createElement('span');
      seg.className = 'seg';
      let pin = null;
      if (covering.length) {
        covering.forEach((m) => seg.classList.add('ann-' + markKind(m)));
        seg.dataset.anns = covering.map((m) => m.id).join(',');
        seg.dataset.para = pi;
        // 有批注文字的，在它覆盖的第一个分段末尾挂一支小笔
        // 笔形由 CSS 伪元素画，不塞文本节点，免得扰乱正文偏移计算
        const withNote = covering.find((m) => m.note && !pinned.has(m.id));
        if (withNote) {
          pinned.add(withNote.id);
          pin = document.createElement('span');
          pin.className = 'ann-mark';
          pin.dataset.ann = withNote.id;
        }
      }
      seg.textContent = text.slice(s, e);
      if (pin) seg.appendChild(pin);
      p.appendChild(seg);
    }
  }

  function renderChapter(ch) {
    const page = $('#page');
    page.innerHTML = '';
    state.paras = [];

    const paras = ch.paragraphs || [];
    const first = paras[0];
    const titleDup = first && first.heading && ch.title
      && first.text.trim() === ch.title.trim();
    if (!titleDup) {
      const h1 = document.createElement('h1');
      h1.className = 'chapter-title';
      h1.textContent = ch.title || ('第 ' + (state.chapterIdx + 1) + ' 章');
      page.appendChild(h1);
    }

    paras.forEach((para, pi) => {
      state.paras.push(para.text);
      const p = document.createElement('p');
      p.className = 'para' + (para.heading ? ' heading' : '');
      p.dataset.p = pi;
      p.textContent = '';
      renderParagraph(p, para.text, pi);
      page.appendChild(p);
    });
  }

  function renderToc() {
    const list = $('#tocList');
    list.innerHTML = '';
    state.chapters.forEach((c, i) => {
      const d = document.createElement('div');
      d.className = 'toc-item' + (i === state.chapterIdx ? ' active' : '');
      d.textContent = c.title || ('第 ' + (i + 1) + ' 章');
      d.addEventListener('click', () => openChapter(i));
      list.appendChild(d);
    });
  }

  function updateProgress() {
    const total = state.chapters.length || 1;
    const pct = Math.round(((state.chapterIdx + 1) / total) * 100);
    meta((state.chapterIdx + 1) + '/' + total + ' · ' + pct + '%');
  }

  /* ------------------------------------------------ 章节 */
  async function openChapter(idx, para) {
    if (idx < 0 || idx >= state.chapters.length) return;
    state.chapterIdx = idx;
    const stage = $('#stage');

    const res = await API.getAnnotations(bookId, idx);
    state.anns = res.annotations || [];

    renderChapter(state.chapters[idx]);
    renderToc();
    if (typeof para === 'number' && para > 0) {
      scrollToPara(para);
      state.para = para;
    } else {
      stage.scrollTop = 0;
      state.para = 0;
    }
    updateProgress();
    loadChapterNote();
    renderBookmarks();
    saveProgress();
  }

  /* 把第 pi 段顶到可视区上方 */
  function scrollToPara(pi) {
    const el = document.querySelector('#page .para[data-p="' + pi + '"]');
    if (!el) return;
    const stage = $('#stage');
    const st = stage.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    stage.scrollTop += (r.top - st.top) - 8;
  }

  /* 当前看得见的第一段 */
  function currentParaIndex() {
    const paras = $$('#page .para');
    if (!paras.length) return 0;
    const top = $('#stage').getBoundingClientRect().top + 8;
    for (let i = 0; i < paras.length; i++) {
      const r = paras[i].getBoundingClientRect();
      if (r.bottom > top) return i;
    }
    return paras.length - 1;
  }

  function prevChapter() {
    if (state.chapterIdx > 0) openChapter(state.chapterIdx - 1);
    else toast('已经是第一章');
  }

  function nextChapter() {
    if (state.chapterIdx < state.chapters.length - 1) openChapter(state.chapterIdx + 1);
    else toast('已经是最后一章');
  }

  /* ------------------------------------------------ 进度 */
  let progTimer = null;
  function saveProgress() {
    clearTimeout(progTimer);
    progTimer = setTimeout(() => {
      API.setProgress(bookId, state.chapterIdx, state.para, 0).catch(() => {});
    }, 600);
  }

  /* ------------------------------------------------ 书签（段落级） */
  async function loadBookmarks() {
    try {
      const r = await API.getBookmarks(bookId);
      state.bookmarks = (r.bookmarks || []).filter((b) => !b.deleted);
    } catch (e) {
      state.bookmarks = [];
    }
    renderBookmarks();
  }

  function renderBookmarks() {
    const list = $('#bmList');
    if (!list) return;
    list.innerHTML = '';
    if (!state.bookmarks.length) {
      list.innerHTML = '<div class="bm-empty">还没有书签</div>';
      return;
    }
    state.bookmarks.forEach((bm) => {
      const row = document.createElement('div');
      row.className = 'bm-item';
      const ch = document.createElement('span');
      ch.className = 'bm-ch';
      ch.textContent = String((bm.chapter || 0) + 1);
      const tx = document.createElement('span');
      tx.className = 'bm-txt';
      tx.textContent = bm.excerpt || ('第 ' + ((bm.para || 0) + 1) + ' 段');
      const del = document.createElement('button');
      del.className = 'bm-del';
      del.title = '删除';
      del.textContent = '×';
      row.appendChild(ch);
      row.appendChild(tx);
      row.appendChild(del);
      row.addEventListener('click', (e) => {
        if (e.target === del) return;
        goBookmark(bm);
      });
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await API.deleteBookmark(bm.id);
          await loadBookmarks();
          toast('书签已删除');
        } catch (err) {
          toast('删除失败：' + err.message);
        }
      });
      list.appendChild(row);
    });
  }

  function goBookmark(bm) {
    if (bm.chapter === state.chapterIdx) {
      scrollToPara(bm.para);
      state.para = bm.para;
      saveProgress();
    } else {
      openChapter(bm.chapter, bm.para);
    }
    if (isMobile()) setToc(false);
  }

  async function addBookmarkHere() {
    const pi = state.para;
    const text = (state.paras[pi] || '').slice(0, 60);
    if (!text.trim()) {
      toast('这一页没有可标记的段落');
      return;
    }
    try {
      await API.addBookmark({
        book_id: bookId,
        chapter: state.chapterIdx,
        para: pi,
        excerpt: text,
      });
      await loadBookmarks();
      toast('已加书签：' + text.slice(0, 12) + '…');
    } catch (e) {
      toast('加书签失败：' + e.message);
    }
  }

  /* ------------------------------------------------ 随笔 */
  const EPIGRAPHS = [
    '你的力比多带我驶向陌生的海岛…',
    '试试把枪交给我，把绝望交给安徒生…',
    '人类 不会飞翔…Ç†',
    '多年以后，面对行刑队……',
    'O captain, my captain…',
    '对于不可言说之物，应该保持缄默…',
    '人，是会思考的芦苇…',
    '你们怎么办？只有天知道…',
    '我咽下一枚铁做的月亮…',
    '你的恶毒与善良都不够纯粹，所以你痛苦…',
    '电视台的飞艇，白昼的月亮，为少女提供多余的爱…',
    '我饿了——马太福音21：18',
    '看看演员王公游民盗贼的心电图…',
    '虚志歌咏，实词生硬…',
    '等待，并心怀希望吧！',
    '血液的作用之一：为信仰付出代价…',
    '全世界无产者，联合起来！',
  ];

  function setEpigraph() {
    const ta = $('#chapterNote');
    if (!ta) return;
    ta.placeholder = EPIGRAPHS[Math.floor(Math.random() * EPIGRAPHS.length)];
  }

  let noteTimer = null;
  function loadChapterNote() {
    const ta = $('#chapterNote');
    ta.value = '';
    state.noteId = null;
    $('#noteHint').textContent = '';
    API.getNotes(bookId, state.chapterIdx).then((res) => {
      const list = (res && res.notes) || [];
      const one = list.find((n) => n.chapter === state.chapterIdx) || list[0];
      if (one) {
        ta.value = one.content || '';
        state.noteId = one.id;
        $('#noteHint').textContent = '已保存';
      } else {
        $('#noteHint').textContent = '本章还没有随笔';
      }
    }).catch(() => {
      $('#noteHint').textContent = '随笔加载失败';
    });
  }

  function bindNote() {
    const ta = $('#chapterNote');
    ta.addEventListener('input', () => {
      $('#noteHint').textContent = '未保存…';
      clearTimeout(noteTimer);
      noteTimer = setTimeout(saveChapterNote, 800);
    });
    ta.addEventListener('blur', () => {
      clearTimeout(noteTimer);
      saveChapterNote();
    });
  }

  async function saveChapterNote() {
    const content = $('#chapterNote').value;
    try {
      await API.saveNote(bookId, state.chapterIdx, content);
      $('#noteHint').textContent = '已保存';
    } catch (e) {
      $('#noteHint').textContent = '保存失败：' + e.message;
    }
  }

  /* ------------------------------------------------ 选择与标注 */
  let pendingSel = null;

  function closestPara(node) {
    let n = node;
    while (n && n !== document) {
      if (n.nodeType === 1 && n.classList && n.classList.contains('para')) return n;
      n = n.parentNode;
    }
    return null;
  }

  function offsetInPara(paraEl, node, offset) {
    if (node.nodeType === 3) {
      let pos = 0;
      const walker = document.createTreeWalker(paraEl, NodeFilter.SHOW_TEXT, null);
      let n;
      while ((n = walker.nextNode())) {
        if (n === node) return pos + offset;
        pos += n.nodeValue.length;
      }
      return pos;
    }
    // 元素节点：用 range 定位
    const r = document.createRange();
    r.setStart(paraEl, 0);
    r.setEnd(node, offset);
    return r.toString().length;
  }

  function hideSelbar() {
    $('#selbar').classList.remove('show');
  }

  function onSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      hideSelbar();
      return;
    }
    const range = sel.getRangeAt(0);
    const startPara = closestPara(range.startContainer);
    const endPara = closestPara(range.endContainer);
    if (!startPara || !endPara || startPara !== endPara) {
      hideSelbar();
      return;
    }
    const pi = Number(startPara.dataset.p);
    let s = offsetInPara(startPara, range.startContainer, range.startOffset);
    let e = offsetInPara(startPara, range.endContainer, range.endOffset);
    if (s > e) { const t = s; s = e; e = t; }
    const text = (state.paras[pi] || '').slice(s, e);
    if (!text.trim()) { hideSelbar(); return; }

    pendingSel = { para: pi, start: s, end: e, text };

    // 标出该范围已经有的样式（被同样式完整覆盖即视为已标）
    $$('#selbar button[data-style]').forEach((b) => {
      const st = b.dataset.style;
      const has = (state.anns || []).some((a) => a.para === pi
        && markKind(a) === st && !a.deleted
        && a.start <= s && a.end >= e);
      b.classList.toggle('is-on', has);
    });

    const rect = range.getBoundingClientRect();
    const bar = $('#selbar');
    bar.classList.add('show');
    const w = bar.offsetWidth || 300;
    let left = rect.left + rect.width / 2 - w / 2;
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    let top = rect.top - 52;
    if (top < 8) top = rect.bottom + 10;
    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
  }

  async function reloadAnnotations() {
    const stage = $('#stage');
    const st = stage.scrollTop;
    const res = await API.getAnnotations(bookId, state.chapterIdx);
    state.anns = res.annotations || [];
    renderChapter(state.chapters[state.chapterIdx]);
    stage.scrollTop = st;
  }

  /* ------------------------------------------------ 已有标注的菜单 */
  function showAnnMenu(seg) {
    const ids = (seg.dataset.anns || '').split(',').filter(Boolean).map(Number);
    if (!ids.length) return;
    const menu = $('#annMenu');
    menu.innerHTML = '';
    ids.forEach((id) => {
      const a = state.anns.find((x) => x.id === id);
      if (!a) return;
      const row = document.createElement('div');
      row.className = 'ann-row';
      const kind = markKind(a);
      row.innerHTML = '<span class="dot ' + kind + '"></span>'
        + '<span class="lbl">' + styleName(kind) + '</span>'
        + (a.note ? '<button class="see" data-id="' + id + '">看</button>' : '')
        + '<button class="del" data-id="' + id + '">移除</button>';
      menu.appendChild(row);
    });
    const rect = seg.getBoundingClientRect();
    menu.classList.add('show');
    let left = Math.min(rect.left, window.innerWidth - 220);
    let top = rect.bottom + 6;
    if (top + 160 > window.innerHeight) top = rect.top - 160;
    menu.style.left = Math.max(8, left) + 'px';
    menu.style.top = Math.max(8, top) + 'px';
  }

  function styleName(s) {
    if (s === 'note') return '批注';
    if (s === 'underline') return '下划线';
    if (s === 'wavy') return '波浪线';
    return '高亮';
  }

  function hideAnnMenu() {
    $('#annMenu').classList.remove('show');
  }

  /* ------------------------------------------------ 批注编辑器 */
  let noteTarget = null;

  function openNoteEditor() {
    if (!pendingSel) return;
    $('#noteQuote').textContent = '「' + pendingSel.text.slice(0, 70) + '」';
    $('#noteText').value = '';
    noteTarget = 'new';
    $('#noteEditor').classList.add('show');
    hideSelbar();
  }

  async function saveNote() {
    const note = $('#noteText').value.trim();
    if (pendingSel && noteTarget === 'new' && note) {
      await API.addAnnotation({
        book_id: bookId,
        chapter: state.chapterIdx,
        para: pendingSel.para,
        start: pendingSel.start,
        end: pendingSel.end,
        style: 'note',
        quote: pendingSel.text,
        note: note,
      });
      await reloadAnnotations();
    }
    noteTarget = null;
    $('#noteEditor').classList.remove('show');
    window.getSelection().removeAllRanges();
  }

  function showNotePop(id, anchor) {
    const a = state.anns.find((x) => x.id === id);
    if (!a) return;
    const pop = $('#notePop');
    pop.textContent = a.note || '（这条只有标记，没有文字）';
    pop.classList.add('show');
    const r = anchor.getBoundingClientRect();
    let left = r.left;
    let top = r.bottom + 8;
    if (left + 270 > window.innerWidth - 8) left = window.innerWidth - 278;
    if (top + 140 > window.innerHeight) top = r.top - 140;
    pop.style.left = Math.max(8, left) + 'px';
    pop.style.top = Math.max(8, top) + 'px';
  }

  /* ------------------------------------------------ 滚动到底切章 */
  let overscroll = 0;
  let overscrollDir = 0;
  const OVERSCROLL_LIMIT = 220;

  function resetOverscroll() {
    overscroll = 0;
    overscrollDir = 0;
    const stage = $('#stage');
    stage.style.transform = '';
  }

  function nudgeOverscroll(dir, amount) {
    if (overscrollDir !== dir) {
      overscroll = 0;
      overscrollDir = dir;
    }
    overscroll = Math.max(0, Math.min(OVERSCROLL_LIMIT * 1.6, overscroll + amount));
    const stage = $('#stage');
    stage.style.transform = 'translateY(' + (dir > 0 ? 1 : -1) * overscroll * 0.08 + 'px)';
    if (overscroll >= OVERSCROLL_LIMIT) {
      const go = dir > 0 ? nextChapter : prevChapter;
      resetOverscroll();
      go();
    }
  }

  function onWheel(e) {
    const stage = $('#stage');
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
    const atTop = stage.scrollTop <= 0;
    if (atBottom && e.deltaY > 0) {
      nudgeOverscroll(1, e.deltaY);
    } else if (atTop && e.deltaY < 0) {
      nudgeOverscroll(-1, -e.deltaY);
    } else {
      resetOverscroll();
    }
  }

  let touchStartY = null;
  function onTouchStart(e) {
    touchStartY = e.touches[0].clientY;
    resetOverscroll();
  }

  function onTouchMove(e) {
    if (touchStartY == null) return;
    const stage = $('#stage');
    const y = e.touches[0].clientY;
    const dy = y - touchStartY;
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
    const atTop = stage.scrollTop <= 0;
    if (atBottom && dy < 0) {
      nudgeOverscroll(1, -dy * 0.6);
    } else if (atTop && dy > 0) {
      nudgeOverscroll(-1, dy * 0.6);
    } else {
      resetOverscroll();
    }
  }

  function onTouchEnd() {
    touchStartY = null;
    resetOverscroll();
  }

  /* ------------------------------------------------ 启动 */
  async function boot() {
    if (!bookId) { meta('缺少 book 参数'); return; }
    const pkg = await API.getPackage(bookId);
    state.book = pkg.book;
    state.chapters = pkg.chapters || [];
    $('#bookTitle').textContent = pkg.book.title;

    let ch = 0;
    let pa = 0;
    try {
      const prog = await API.getProgress(bookId);
      if (prog) {
        if (typeof prog.chapter === 'number') ch = prog.chapter;
        if (typeof prog.para === 'number') pa = prog.para;
      }
    } catch (e) { /* ignore */ }

    bindNote();
    setEpigraph();
    await openChapter(Math.max(0, ch), pa);
    await loadBookmarks();
  }

  /* ------------------------------------------------ 事件 */
  $('#backBtn').addEventListener('click', () => { location.href = 'index.html'; });
  $('#prevCh').addEventListener('click', prevChapter);
  $('#nextCh').addEventListener('click', nextChapter);
  $('#bmAdd').addEventListener('click', addBookmarkHere);
  $('#bmHere').addEventListener('click', addBookmarkHere);

  /* 侧栏开关：桌面切宽度，手机切抽屉 */
  function isMobile() {
    return window.innerWidth <= 860;
  }

  function setToc(open) {
    const b = document.body;
    if (isMobile()) b.classList.toggle('toc-open', open);
    else b.classList.toggle('toc-closed', !open);
  }

  function setNotes(open) {
    const b = document.body;
    if (isMobile()) b.classList.toggle('notes-open', open);
    else b.classList.toggle('notes-closed', !open);
  }

  $('#collapseLeft').addEventListener('click', () => setToc(false));
  $('#collapseRight').addEventListener('click', () => setNotes(false));

  $('#toggleToc').addEventListener('click', () => {
    setToc(isMobile()
      ? !document.body.classList.contains('toc-open')
      : document.body.classList.contains('toc-closed'));
  });

  $('#toggleNotes').addEventListener('click', () => {
    setNotes(isMobile()
      ? !document.body.classList.contains('notes-open')
      : document.body.classList.contains('notes-closed'));
  });

  /* 手机端：侧栏开着时往屏幕外甩一下收起 */
  function bindSwipeClose(el, dir, closeFn) {
    let sx = null;
    let sy = null;
    el.addEventListener('touchstart', (e) => {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      if (sx == null) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      sx = null;
      sy = null;
      if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      if (dir === 'left' && dx < 0) closeFn();
      if (dir === 'right' && dx > 0) closeFn();
    }, { passive: true });
  }

  bindSwipeClose($('#leftSide'), 'left', () => setToc(false));
  bindSwipeClose($('#rightSide'), 'right', () => setNotes(false));

  // 禁用右键默认菜单
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  document.addEventListener('selectionchange', () => {
    clearTimeout(onSelection._t);
    onSelection._t = setTimeout(onSelection, 160);
  });

  $('#selbar').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn || !pendingSel) return;

    if (btn.dataset.act === 'note') {
      openNoteEditor();
      return;
    }

    if (btn.dataset.act === 'clear') {
      try {
        await API.clearRange(bookId, state.chapterIdx, pendingSel.para,
          pendingSel.start, pendingSel.end);
        await reloadAnnotations();
        toast('已移除该范围的标记');
      } catch (err) {
        toast('移除失败：' + err.message);
      }
      hideSelbar();
      window.getSelection().removeAllRanges();
      return;
    }

    const style = btn.dataset.style;
    try {
      if (btn.classList.contains('is-on')) {
        const hit = state.anns.find((a) => a.para === pendingSel.para
          && a.style === style && !a.deleted
          && a.start <= pendingSel.start && a.end >= pendingSel.end);
        if (hit) await API.deleteAnnotation(bookId, hit.id);
      } else {
        await API.addAnnotation({
          book_id: bookId,
          chapter: state.chapterIdx,
          para: pendingSel.para,
          start: pendingSel.start,
          end: pendingSel.end,
          style: style,
          quote: pendingSel.text,
        });
      }
      await reloadAnnotations();
    } catch (err) {
      toast('操作失败：' + err.message);
    }
    hideSelbar();
    window.getSelection().removeAllRanges();
  });

  // 点已有标记 → 菜单
  document.addEventListener('click', (e) => {
    // 小笔优先：它嵌在分段里面，不先拦下来会被下面的分段菜单吞掉
    const mk = e.target.closest('.ann-mark');
    if (mk) {
      hideAnnMenu();
      showNotePop(Number(mk.dataset.ann), mk);
      return;
    }
    const seg = e.target.closest('.seg[data-anns]');
    if (seg && !window.getSelection().toString()) {
      showAnnMenu(seg);
      return;
    }
    if (!e.target.closest('#annMenu')) {
      hideAnnMenu();
      $('#notePop').classList.remove('show');
    }
  });

  $('#annMenu').addEventListener('click', async (e) => {
    const see = e.target.closest('button.see');
    if (see) {
      showNotePop(Number(see.dataset.id), see);
      return;
    }
    const b = e.target.closest('button.del');
    if (!b) return;
    const id = Number(b.dataset.id);
    try {
      await API.deleteAnnotation(bookId, id);
      await reloadAnnotations();
      hideAnnMenu();
    } catch (err) {
      toast('移除失败：' + err.message);
    }
  });

  $('#noteCancel').addEventListener('click', () => {
    $('#noteEditor').classList.remove('show');
    noteTarget = null;
  });

  $('#clearChapter').addEventListener('click', async () => {
    if (!confirm('清空本章所有标记？')) return;
    try {
      const r = await API.clearChapter(bookId, state.chapterIdx);
      await reloadAnnotations();
      toast('已清空 ' + (r.removed || 0) + ' 条');
    } catch (err) {
      toast('清空失败：' + err.message);
    }
  });
  $('#noteSave').addEventListener('click', () => {
    saveNote().catch((e) => toast('保存失败：' + e.message));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideSelbar();
      hideAnnMenu();
      $('#noteEditor').classList.remove('show');
      $('#notePop').classList.remove('show');
    }
    if (e.target.matches('input,textarea')) return;
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') prevChapter();
    if (e.key === 'ArrowRight' || e.key === 'PageDown') nextChapter();
  });

  const stage = $('#stage');
  stage.addEventListener('wheel', onWheel, { passive: true });
  stage.addEventListener('touchstart', onTouchStart, { passive: true });
  stage.addEventListener('touchmove', onTouchMove, { passive: true });
  stage.addEventListener('touchend', onTouchEnd);
  stage.addEventListener('scroll', () => {
    const pi = currentParaIndex();
    if (pi !== state.para) {
      state.para = pi;
      state.cursor = state.chapterIdx;
      saveProgress();
    }
  });

  boot().catch((e) => meta('加载失败：' + e.message));
})();
