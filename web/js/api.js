/* 亚空间Library · 统一数据层
 *
 * 电脑浏览器：走 HTTP API（服务端在 8899），本身就是"服务端"
 * APK：数据在 IndexedDB，靠 sync 和电脑交换批注/进度
 */

const API = (function () {
  'use strict';

  // APK 里页面由内嵌的本地服务提供，端口固定 8898；
  // 电脑浏览器访问的是 8899，所以用端口区分。
  const LOCAL = location.protocol === 'file:' || location.port === '8898';

  function getServer() {
    return (localStorage.getItem('warp.server') || '').replace(/\/+$/, '');
  }
  function setServer(u) {
    localStorage.setItem('warp.server', (u || '').trim().replace(/\/+$/, ''));
  }

  async function httpJson(url, opts) {
    const r = await fetch(url, opts);
    if (!r.ok) {
      let msg = String(r.status);
      try {
        const j = await r.json();
        msg = j.error || msg;
      } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    return r.json();
  }

  /* ---------------- 书 ---------------- */
  async function listBooks() {
    if (LOCAL) return { books: await LocalDB.listBooks() };
    return httpJson('/api/books');
  }

  async function getPackage(id) {
    if (LOCAL) return LocalDB.getPackage(id);
    return httpJson('/api/books/' + id + '/package');
  }

  async function deleteBook(id) {
    if (LOCAL) return LocalDB.deleteBook(id);
    return httpJson('/api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id }),
    });
  }

  /* ---------------- 书库（仅电脑端） ---------------- */
  async function listShelves() {
    if (LOCAL) return { shelves: [] };
    return httpJson('/api/shelves');
  }

  async function addShelf(name) {
    if (LOCAL) throw new Error('手机端不支持书库');
    return httpJson('/api/shelves', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name }),
    });
  }

  async function renameShelf(id, name) {
    if (LOCAL) throw new Error('手机端不支持书库');
    return httpJson('/api/shelves/' + id, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name }),
    });
  }

  async function deleteShelf(id) {
    if (LOCAL) throw new Error('手机端不支持书库');
    return httpJson('/api/shelves/' + id, { method: 'DELETE' });
  }

  async function setBookShelf(bookId, shelfId) {
    if (LOCAL) throw new Error('手机端不支持书库');
    return httpJson('/api/book/shelf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: bookId, shelf_id: shelfId }),
    });
  }

  /* ---------------- 标注 ---------------- */
  async function getAnnotations(bookId, chapter) {
    if (LOCAL) {
      return { annotations: await LocalDB.listAnnotations(bookId, chapter) };
    }
    let url = '/api/books/' + bookId + '/annotations';
    if (chapter != null) url += '?chapter=' + chapter;
    return httpJson(url);
  }

  async function addAnnotation(a) {
    if (LOCAL) {
      return { id: await LocalDB.addAnnotation(a) };
    }
    return httpJson('/api/books/' + a.book_id + '/annotations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(a),
    });
  }

  async function updateNote(bookId, annId, note) {
    if (LOCAL) return LocalDB.updateAnnotationNote(annId, note);
    return httpJson('/api/books/' + bookId + '/annotations/' + annId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: note }),
    });
  }

  async function deleteAnnotation(bookId, annId) {
    if (LOCAL) return LocalDB.deleteAnnotation(annId);
    return httpJson('/api/annotations/' + annId, { method: 'DELETE' });
  }

  async function clearRange(bookId, chapter, para, start, end) {
    if (LOCAL) return LocalDB.clearRange(bookId, chapter, para, start, end);
    return httpJson('/api/books/' + bookId + '/annotations/clear', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chapter: chapter, para: para, start: start, end: end,
      }),
    });
  }

  async function clearChapter(bookId, chapter) {
    if (LOCAL) return LocalDB.clearChapter(bookId, chapter);
    return httpJson('/api/books/' + bookId + '/annotations/clear-chapter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapter: chapter }),
    });
  }

  /* ---------------- 随笔（侧栏长批注） ---------------- */
  async function getNotes(bookId, chapter) {
    if (LOCAL) return { notes: await LocalDB.listNotes(bookId, chapter) };
    return httpJson('/api/books/' + bookId + '/notes?chapter=' + chapter);
  }

  async function saveNote(bookId, chapter, content) {
    if (LOCAL) return LocalDB.saveChapterNote(bookId, chapter, content);
    return httpJson('/api/books/' + bookId + '/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapter: chapter, content: content }),
    });
  }

  /* ---------------- 书签（段落级） ---------------- */
  async function getBookmarks(bookId) {
    if (LOCAL) return { bookmarks: await LocalDB.listBookmarks(bookId) };
    return httpJson('/api/books/' + bookId + '/bookmarks');
  }

  async function addBookmark(b) {
    if (LOCAL) return { id: await LocalDB.addBookmark(b) };
    return httpJson('/api/books/' + b.book_id + '/bookmarks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(b),
    });
  }

  async function deleteBookmark(id) {
    if (LOCAL) return LocalDB.deleteBookmark(id);
    return httpJson('/api/bookmarks/' + id, { method: 'DELETE' });
  }

  async function status() {
    return httpJson('/api/status');
  }

  /* ---------------- 进度 ---------------- */
  async function getProgress(bookId) {
    if (LOCAL) return (await LocalDB.getProgress(bookId)) || {};
    try {
      return await httpJson('/api/books/' + bookId + '/progress');
    } catch (e) {
      return {};
    }
  }

  async function setProgress(bookId, chapter, para, sentence) {
    if (LOCAL) return LocalDB.setProgress(bookId, chapter, para, sentence);
    return httpJson('/api/books/' + bookId + '/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chapter: chapter, para: para, sentence: sentence }),
    });
  }

  /* ---------------- 封面 ---------------- */
  const coverUrls = new Map();
  async function coverUrl(book) {
    if (!LOCAL) return book.cover ? '/api/books/' + book.id + '/cover' : '';
    if (coverUrls.has(book.id)) return coverUrls.get(book.id);
    if (book.coverBlob) {
      const url = URL.createObjectURL(book.coverBlob);
      coverUrls.set(book.id, url);
      return url;
    }
    return '';
  }

  /* ---------------- 从电脑同步 ----------------
   * 手机端专用：拉服务端书列表 / 下载单本
   */
  async function listServerBooks(server) {
    const s = (server || getServer()).replace(/\/+$/, '');
    return httpJson(s + '/api/books');
  }

  async function importFromServer(server, serverBookId, onProgress) {
    const s = (server || getServer()).replace(/\/+$/, '');
    const pkg = await httpJson(s + '/api/books/' + serverBookId + '/package');
    if (onProgress) onProgress('写入本地库…');

    // 如果本地已有同指纹的书，直接覆盖（保留本地 id）
    let localId = serverBookId;
    if (pkg.book.book_uid) {
      const books = await LocalDB.listBooks();
      const hit = books.find(function (x) { return x.uid === pkg.book.book_uid; });
      if (hit) localId = hit.id;
    }

    const bookId = await LocalDB.addBook({
      title: pkg.book.title,
      creator: pkg.book.creator,
      sourceId: localId,
      uid: pkg.book.book_uid,
    }, pkg.chapters);
    if (pkg.book.cover) {
      try {
        const r = await fetch(s + '/api/books/' + serverBookId + '/cover');
        if (r.ok) await LocalDB.setCover(bookId, await r.blob());
      } catch (e) { /* ignore */ }
    }
    return bookId;
  }

  /* ---------------- 双向同步（手机端） ---------------- */
  async function syncNow() {
    if (!LOCAL) throw new Error('电脑端本身就是数据源，不需要同步');
    const srv = getServer();
    if (!srv) throw new Error('还没有设置电脑地址');

    const since = Number(localStorage.getItem('warp.lastSync') || 0);
    const localAnns = await LocalDB.changesSince(since);
    const localProgs = await LocalDB.progressChangesSince(since);
    const localNotes = await LocalDB.notesChangesSince(since);
    const localBms = await LocalDB.bookmarkChangesSince(since);

    const r = await fetch(srv + '/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        since: since,
        annotations: localAnns,
        progress: localProgs,
        notes: localNotes,
        bookmarks: localBms,
      }),
    });
    if (!r.ok) throw new Error('同步失败（' + r.status + '）');
    const data = await r.json();

    for (const a of data.annotations || []) {
      await LocalDB.upsertAnnotation(a);
    }
    for (const pr of data.progress || []) {
      await LocalDB.upsertProgress(pr);
    }
    for (const n of data.notes || []) {
      await LocalDB.upsertNote(n);
    }
    for (const bm of data.bookmarks || []) {
      await LocalDB.upsertBookmark(bm);
    }
    localStorage.setItem('warp.lastSync', String(data.serverTime || Date.now() / 1000));

    return {
      pushed: localAnns.length + localProgs.length + localNotes.length
        + localBms.length,
      pulled: (data.annotations || []).length + (data.progress || []).length
        + (data.notes || []).length + (data.bookmarks || []).length,
    };
  }

  return {
    LOCAL: LOCAL,
    getServer: getServer,
    setServer: setServer,
    listBooks: listBooks,
    getPackage: getPackage,
    deleteBook: deleteBook,
    listShelves: listShelves,
    addShelf: addShelf,
    renameShelf: renameShelf,
    deleteShelf: deleteShelf,
    setBookShelf: setBookShelf,
    getAnnotations: getAnnotations,
    addAnnotation: addAnnotation,
    updateNote: updateNote,
    deleteAnnotation: deleteAnnotation,
    clearRange: clearRange,
    clearChapter: clearChapter,
    getNotes: getNotes,
    saveNote: saveNote,
    getBookmarks: getBookmarks,
    addBookmark: addBookmark,
    deleteBookmark: deleteBookmark,
    status: status,
    getProgress: getProgress,
    setProgress: setProgress,
    coverUrl: coverUrl,
    listServerBooks: listServerBooks,
    importFromServer: importFromServer,
    syncNow: syncNow,
  };
})();
