const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  books: [],
  shelves: [],
  filter: 'all',
  query: '',
  editing: false,
  selected: new Set(),
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function toast(msg, ms) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove('show'), ms || 2400);
}

/* ------------------------------------------------ 加载 */
async function loadAll() {
  const [b, s] = await Promise.all([
    API.listBooks(),
    API.listShelves().catch(() => ({ shelves: [] })),
  ]);
  state.books = b.books || [];
  state.shelves = s.shelves || [];
  renderFilter();
  renderShelf();
}

function renderFilter() {
  const sel = $('#shelfFilter');
  if (!sel) return;
  sel.innerHTML = '';
  sel.appendChild(new Option('全部书库', 'all'));
  sel.appendChild(new Option('未分类', 'none'));
  state.shelves.forEach((s) => {
    sel.appendChild(new Option(s.name + '（' + (s.count || 0) + '）', 'shelf:' + s.id));
  });
  sel.value = state.filter;
}

/* ------------------------------------------------ 渲染 */
function lastReadOf(b) {
  return b.last_read || b.lastRead || 0;
}

function ago(ts) {
  if (!ts) return '';
  const s = Date.now() / 1000 - ts;
  if (s < 60) return '刚刚';
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
  if (s < 86400 * 30) return Math.floor(s / 86400) + ' 天前';
  return Math.floor(s / 86400 / 30) + ' 个月前';
}

function currentList() {
  let list = state.books.slice();
  if (state.filter === 'none') {
    list = list.filter((b) => !b.shelf_id);
  } else if (state.filter.indexOf('shelf:') === 0) {
    const sid = Number(state.filter.slice(6));
    list = list.filter((b) => b.shelf_id === sid);
  }
  const q = state.query.trim().toLowerCase();
  if (q) {
    list = list.filter((b) => (b.title || '').toLowerCase().indexOf(q) >= 0
      || (b.creator || '').toLowerCase().indexOf(q) >= 0);
  }
  // 最近阅读排前面；没读过的按导入顺序（id 大的新）
  return list.sort((a, b) => {
    const la = lastReadOf(a);
    const lb = lastReadOf(b);
    if (la !== lb) return lb - la;
    return (b.id || 0) - (a.id || 0);
  });
}

async function renderShelf() {
  const shelf = $('#shelf');
  shelf.innerHTML = '';
  const list = currentList();
  $('#empty').style.display = list.length ? 'none' : 'block';

  for (const b of list) {
    const total = b.chapters || 1;
    const pct = b.chapter == null ? 0
      : Math.min(100, Math.round((b.chapter / total) * 100));
    const cover = await API.coverUrl(b);

    const last = lastReadOf(b);
    const parts = [];
    if (b.chapter != null) {
      parts.push('读到 ' + ((b.chapter || 0) + 1) + '/' + total + ' 章');
    }
    if (last) parts.push(ago(last));
    const lastLine = parts.join(' · ');

    const el = document.createElement(state.editing ? 'div' : 'a');
    el.className = 'book' + (state.selected.has(b.id) ? ' selected' : '');
    if (!state.editing) el.href = 'reader.html?book=' + b.id;
    el.innerHTML =
      '<div class="cover">' +
        (cover
          ? '<img src="' + cover + '" alt="" loading="lazy">'
          : '<span class="fallback">' + esc((b.title || '?').slice(0, 1)) + '</span>') +
        (state.editing ? '<span class="pick">' + (state.selected.has(b.id) ? '✓' : '') + '</span>' : '') +
      '</div>' +
      '<div class="progress"><i style="width:' + pct + '%"></i></div>' +
      '<h2>' + esc(b.title) + '</h2>' +
      '<div class="author">' + esc(b.creator || '') + '</div>' +
      (lastLine ? '<div class="last-read">' + esc(lastLine) + '</div>' : '');

    if (state.editing) {
      el.addEventListener('click', () => {
        if (state.selected.has(b.id)) state.selected.delete(b.id);
        else state.selected.add(b.id);
        renderShelf();
        updateEditBar();
      });
    }
    shelf.appendChild(el);
  }
}

/* ------------------------------------------------ 编辑模式 */
function updateEditBar() {
  $('#selCount').textContent = '已选 ' + state.selected.size + ' 本';
  $('#moveBtn').disabled = state.selected.size === 0;
  $('#delBtn').disabled = state.selected.size === 0;
}

function enterEdit() {
  state.editing = true;
  state.selected.clear();
  $('#editBar').hidden = false;
  $('#editBtn').textContent = '完成';
  renderShelf();
  updateEditBar();
}

function exitEdit() {
  state.editing = false;
  state.selected.clear();
  $('#editBar').hidden = true;
  $('#editBtn').textContent = '编辑';
  renderShelf();
}

/* ------------------------------------------------ 导入 */
async function uploadFile(file) {
  const btn = $('#importBtn');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '解析中…';
  try {
    const r = await fetch('/api/import?filename=' + encodeURIComponent(file.name), {
      method: 'POST',
      headers: { 'Content-Type': 'application/epub+zip' },
      body: file,
    });
    if (!r.ok) {
      let msg = String(r.status);
      try {
        const j = await r.json();
        msg = j.error || msg;
      } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const info = await r.json();
    toast('已导入《' + info.title + '》，' + info.chapters + ' 章');
    await loadAll();
  } catch (err) {
    toast('导入失败：' + err.message, 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

/* ------------------------------------------------ 手机端同步 */
async function syncFromPC() {
  const saved = API.getServer();
  const input = prompt(
    '电脑的地址（手机和电脑要连同一个 WiFi）\n例如：192.168.1.23:8899',
    saved || '192.168.1.100:8899'
  );
  if (!input) return;

  let srv = input.trim();
  if (!/^https?:\/\//.test(srv)) srv = 'http://' + srv;
  API.setServer(srv);

  try {
    toast('连接电脑…', 20000);

    // 先拉电脑书单：既用来选书，也用来判断哪些书在电脑上已经没了
    const { books } = await API.listServerBooks(srv);

    // 镜像：电脑删掉的书，手机端同步后也删掉
    const localAll = await API.listBooks();
    const mirror = WarpMirror.plan(localAll.books || [], books);
    let removed = 0;
    if (mirror.emptyServer) {
      toast('电脑书库是空的，手机端先不动', 4000);
      return;
    }
    if (mirror.orphans.length) {
      const names = mirror.orphans.map((b) => '《' + b.title + '》').join('、');
      const yes = confirm(
        '这些书在电脑上已经删掉了：\n\n' + names +
        '\n\n从手机上也删掉？（它们的批注、随笔、进度会一起删）'
      );
      if (yes) {
        for (const b of mirror.orphans) {
          try {
            await API.deleteBook(b.id);
            removed += 1;
          } catch (e) { /* 单本失败不影响其它 */ }
        }
      }
    }

    // 交换批注 / 随笔 / 进度（放在删书之后，免得把已删书的批注又推回电脑）
    let syncNote = '';
    try {
      const r = await API.syncNow();
      syncNote = ' 笔记↑' + r.pushed + ' ↓' + r.pulled;
    } catch (e) {
      syncNote = ' 笔记同步失败';
    }

    if (!books.length) {
      toast('电脑书库是空的，先去电脑上导入 epub');
      return;
    }
    const lines = books.map((b, i) =>
      (i + 1) + '. ' + b.title + '（' + (b.chapters || 0) + ' 章）').join('\n');
    const pick = prompt(
      '电脑上有这些书：\n\n' + lines + '\n\n输入序号下载，或输入 all 全部下载',
      'all'
    );
    if (!pick) {
      toast('已清理 ' + removed + ' 本电脑上删掉的书' + syncNote, 4000);
      await loadAll();
      return;
    }

    const p = pick.trim().toLowerCase();
    const targets = p === 'all'
      ? books
      : [books[parseInt(p, 10) - 1]].filter(Boolean);
    if (!targets.length) {
      toast('没选到书');
      return;
    }

    for (const b of targets) {
      toast('正在下载《' + b.title + '》…', 120000);
      await API.importFromServer(srv, b.id, (m) => toast('《' + b.title + '》' + m, 120000));
    }
    toast('下载完成，共 ' + targets.length + ' 本'
      + (removed ? '，清掉 ' + removed + ' 本电脑已删的' : '') + syncNote, 4000);
    await loadAll();
  } catch (err) {
    toast('同步失败：' + err.message, 5000);
  }
}

/* ------------------------------------------------ 地址条 */
async function showAddr() {
  if (API.LOCAL) return;
  try {
    const s = await API.status();
    if (!s.lanIp) return;
    const url = 'http://' + s.lanIp + ':' + s.port;
    const bar = $('#addrBar');
    bar.hidden = false;
    bar.innerHTML = '手机连接地址：<code></code>'
      + ' <button class="btn" id="copyAddr" style="padding:3px 10px;font-size:12px">复制</button>'
      + ' · APK 下载：<a id="apkLink" href="' + url + '/apk"></a>';
    bar.querySelector('code').textContent = url;
    bar.querySelector('#apkLink').textContent = url + '/apk';
    $('#copyAddr').onclick = () => {
      const done = () => toast('已复制：' + url);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(done);
      } else {
        done();
      }
    };
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------ 事件 */
$('#search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderShelf();
});

$('#shelfFilter').addEventListener('change', (e) => {
  state.filter = e.target.value;
  renderShelf();
});

$('#editBtn').addEventListener('click', () => {
  if (state.editing) exitEdit();
  else enterEdit();
});

$('#cancelEdit').addEventListener('click', exitEdit);

$('#delBtn').addEventListener('click', async () => {
  if (!state.selected.size) return;
  if (!confirm('删除选中的 ' + state.selected.size + ' 本书？')) return;
  for (const id of state.selected) {
    await API.deleteBook(id).catch(() => {});
  }
  exitEdit();
  await loadAll();
  toast('已删除');
});

$('#moveBtn').addEventListener('click', async () => {
  if (!state.selected.size) return;
  const lines = state.shelves.map((s, i) => (i + 1) + '. ' + s.name).join('\n');
  const input = prompt('移动到哪个书库？\n\n0. 未分类\n' + lines, '0');
  if (input === null) return;
  const n = parseInt(input, 10) || 0;
  let sid = 0;
  if (n > 0 && n <= state.shelves.length) sid = state.shelves[n - 1].id;
  for (const id of state.selected) {
    await API.setBookShelf(id, sid).catch(() => {});
  }
  exitEdit();
  await loadAll();
  toast('已移动');
});

$('#newShelfBtn').addEventListener('click', async () => {
  const name = prompt('新书库的名字');
  if (!name) return;
  try {
    await API.addShelf(name);
    await loadAll();
    toast('已创建「' + name + '」');
  } catch (e) {
    toast('创建失败：' + e.message);
  }
});

/* ------------------------------------------------ 模式初始化 */
if (API.LOCAL) {
  $('#importBtn').hidden = true;
  $('#editBtn').hidden = true;
  $('#newShelfBtn').hidden = true;
  $('#shelfFilter').hidden = true;
  $('#syncBtn').hidden = false;
  $('#syncBtn').addEventListener('click', syncFromPC);
} else {
  $('#syncBtn').hidden = true;
  $('#importBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) uploadFile(f);
  });
  ['dragover', 'drop'].forEach((ev) =>
    document.addEventListener(ev, (e) => e.preventDefault()));
  document.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) uploadFile(f);
  });
}

loadAll().catch((e) => toast('加载书架失败：' + e.message, 4000));
showAddr();
