/* 亚空间Library · IndexedDB 本地书库（APK 离线模式）
 *
 * 电脑浏览器版走 HTTP API；APK 里没有服务端，数据全落在这里。
 * 书 id 直接沿用电脑端的 book id，这样两端的批注能对上号。
 */

const LocalDB = (function () {
  'use strict';

  // 注意：库名不能跟项目改名一起改，否则手机上已有的书和笔记全部读不到
  const DB_NAME = 'warp-library';
  const DB_VER = 3;

  function open() {
    return new Promise(function (resolve, reject) {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('chapters')) {
          db.createObjectStore('chapters', { keyPath: ['bookId', 'idx'] });
        }
        if (!db.objectStoreNames.contains('annotations')) {
          db.createObjectStore('annotations', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('progress')) {
          db.createObjectStore('progress', { keyPath: 'bookId' });
        }
        if (!db.objectStoreNames.contains('notes')) {
          db.createObjectStore('notes', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('bookmarks')) {
          db.createObjectStore('bookmarks', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function p(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function uid() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /* ---------------- 书 ---------------- */
  async function listBooks() {
    const db = await open();
    const books = await p(db.transaction('books', 'readonly').objectStore('books').getAll());
    const out = [];
    for (const b of books) {
      const prog = await getProgress(b.id);
      out.push(Object.assign({}, b, {
        chapter: prog ? prog.chapter : null,
        para: prog ? prog.para : null,
        sentence: prog ? prog.sentence : null,
        lastRead: prog ? prog.updatedAt : null,
      }));
    }
    return out.sort(function (a, b) { return b.id - a.id; });
  }

  async function addBook(meta, chapters) {
    const db = await open();
    const id = meta.sourceId || undefined;
    return new Promise(function (resolve, reject) {
      const t = db.transaction(['books', 'chapters'], 'readwrite');
      const bookStore = t.objectStore('books');
      const chapStore = t.objectStore('chapters');
      const rec = {
        title: meta.title || '',
        creator: meta.creator || '',
        chapters: chapters.length,
        importedAt: Date.now(),
        sourceId: meta.sourceId || null,
        uid: meta.uid || null,
      };
      let addReq;
      if (id != null) {
        rec.id = id;
        addReq = bookStore.put(rec);
      } else {
        addReq = bookStore.add(rec);
      }
      addReq.onsuccess = function () {
        const bookId = addReq.result;
        // 重导同一本书时章节数可能变少，先清掉旧章节，免得留下幽灵章
        chapStore.delete(IDBKeyRange.bound([bookId, 0], [bookId, 99999]));
        chapters.forEach(function (ch, i) {
          chapStore.put({
            bookId: bookId,
            idx: i,
            title: ch.title || '',
            paragraphs: ch.paragraphs || [],
          });
        });
      };
      t.oncomplete = function () { resolve(addReq.result); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function setCover(bookId, blob) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction('books', 'readwrite');
      const s = t.objectStore('books');
      const g = s.get(bookId);
      g.onsuccess = function () {
        if (!g.result) return;
        g.result.coverBlob = blob;
        s.put(g.result);
      };
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function deleteBook(bookId) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction(['books', 'chapters', 'annotations', 'progress'], 'readwrite');
      t.objectStore('books').delete(bookId);
      t.objectStore('progress').delete(bookId);
      const chapStore = t.objectStore('chapters');
      chapStore.delete(IDBKeyRange.bound([bookId, 0], [bookId, 99999]));
      const annStore = t.objectStore('annotations');
      annStore.getAll().onsuccess = function (e) {
        e.target.result.forEach(function (a) {
          if (a.bookId === bookId) annStore.delete(a.id);
        });
      };
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function getPackage(bookId) {
    const db = await open();
    const book = await p(db.transaction('books', 'readonly').objectStore('books').get(bookId));
    if (!book) return null;
    const chapters = await p(db.transaction('chapters', 'readonly').objectStore('chapters').getAll());
    const list = chapters
      .filter(function (c) { return c.bookId === bookId; })
      .sort(function (a, b) { return a.idx - b.idx; });
    return { book: book, chapters: list };
  }

  /* ---------------- 标注 ---------------- */
  async function listAnnotations(bookId, chapter) {
    const db = await open();
    const all = await p(db.transaction('annotations', 'readonly').objectStore('annotations').getAll());
    return all.filter(function (a) {
      return a.bookId === bookId && !a.deleted
        && (chapter == null || a.chapter === chapter);
    }).map(function (a) {
      if (!a.uuid) a.uuid = 'legacy-' + a.id;
      if (!a.updatedAt) a.updatedAt = a.createdAt || 0;
      return a;
    });
  }

  async function addAnnotation(a) {
    const db = await open();
    const now = Date.now() / 1000;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const r = t.objectStore('annotations').add({
        uuid: a.uuid || uid(),
        bookId: a.book_id != null ? a.book_id : a.bookId,
        chapter: a.chapter,
        para: a.para,
        start: a.start,
        end: a.end,
        style: a.style || 'highlight',
        note: a.note || '',
        quote: a.quote || '',
        createdAt: now,
        updatedAt: now,
        deleted: 0,
      });
      t.oncomplete = function () { resolve(r.result); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function updateAnnotationNote(id, note) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const s = t.objectStore('annotations');
      const g = s.get(id);
      g.onsuccess = function () {
        if (!g.result) return;
        g.result.note = note;
        g.result.updatedAt = Date.now() / 1000;
        s.put(g.result);
      };
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function deleteAnnotation(id) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const s = t.objectStore('annotations');
      const g = s.get(id);
      g.onsuccess = function () {
        if (!g.result) return;
        g.result.deleted = 1;
        g.result.updatedAt = Date.now() / 1000;
        s.put(g.result);
      };
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function clearRange(bookId, chapter, para, start, end) {
    const db = await open();
    const all = await p(db.transaction('annotations', 'readonly').objectStore('annotations').getAll());
    const hits = all.filter(function (x) {
      return x.bookId === bookId && x.chapter === chapter && x.para === para
        && !x.deleted && x.start < end && x.end > start;
    });
    const now = Date.now() / 1000;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const s = t.objectStore('annotations');
      hits.forEach(function (x) {
        s.put(Object.assign({}, x, { deleted: 1, updatedAt: now }));
      });
      t.oncomplete = function () { resolve(hits.length); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function clearChapter(bookId, chapter) {
    const db = await open();
    const all = await p(db.transaction('annotations', 'readonly').objectStore('annotations').getAll());
    const hits = all.filter(function (x) {
      return x.bookId === bookId && x.chapter === chapter && !x.deleted;
    });
    const now = Date.now() / 1000;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const s = t.objectStore('annotations');
      hits.forEach(function (x) {
        s.put(Object.assign({}, x, { deleted: 1, updatedAt: now }));
      });
      t.oncomplete = function () { resolve(hits.length); };
      t.onerror = function () { reject(t.error); };
    });
  }

  /* ---------------- 进度 ---------------- */
  async function getProgress(bookId) {
    const db = await open();
    return p(db.transaction('progress', 'readonly').objectStore('progress').get(bookId));
  }

  async function setProgress(bookId, chapter, para, sentence) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction('progress', 'readwrite');
      t.objectStore('progress').put({
        bookId: bookId, chapter: chapter, para: para,
        sentence: sentence, updatedAt: Date.now() / 1000,
      });
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  /* ---------------- 同步用 ---------------- */
  async function changesSince(ts) {
    const db = await open();
    const all = await p(db.transaction('annotations', 'readonly').objectStore('annotations').getAll());
    return all.filter(function (a) { return (a.updatedAt || 0) > ts; })
      .map(function (a) {
        return {
          uuid: a.uuid || ('legacy-' + a.id),
          book_id: a.bookId,
          chapter: a.chapter,
          para: a.para,
          start: a.start,
          end: a.end,
          style: a.style,
          note: a.note,
          quote: a.quote,
          created_at: a.createdAt || 0,
          updated_at: a.updatedAt || 0,
          deleted: a.deleted ? 1 : 0,
        };
      });
  }

  async function progressChangesSince(ts) {
    const db = await open();
    const all = await p(db.transaction('progress', 'readonly').objectStore('progress').getAll());
    return all.filter(function (x) { return (x.updatedAt || 0) > ts; })
      .map(function (x) {
        return {
          book_id: x.bookId,
          chapter: x.chapter,
          para: x.para,
          sentence: x.sentence,
          updated_at: x.updatedAt || 0,
        };
      });
  }

  async function upsertAnnotation(a) {
    if (!a || !a.uuid) return;
    const db = await open();
    const all = await p(db.transaction('annotations', 'readonly').objectStore('annotations').getAll());
    const hit = all.find(function (x) { return x.uuid === a.uuid; });
    return new Promise(function (resolve, reject) {
      const t = db.transaction('annotations', 'readwrite');
      const s = t.objectStore('annotations');
      if (hit) {
        if ((a.updated_at || 0) > (hit.updatedAt || 0)) {
          s.put(Object.assign({}, hit, {
            bookId: a.book_id,
            chapter: a.chapter,
            para: a.para,
            start: a.start,
            end: a.end,
            style: a.style,
            note: a.note,
            quote: a.quote,
            updatedAt: a.updated_at || 0,
            deleted: a.deleted ? 1 : 0,
          }));
        }
      } else {
        s.add({
          uuid: a.uuid,
          bookId: a.book_id,
          chapter: a.chapter,
          para: a.para,
          start: a.start,
          end: a.end,
          style: a.style || 'highlight',
          note: a.note || '',
          quote: a.quote || '',
          createdAt: a.created_at || 0,
          updatedAt: a.updated_at || 0,
          deleted: a.deleted ? 1 : 0,
        });
      }
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function upsertProgress(pr) {
    if (!pr || pr.book_id == null) return;
    const db = await open();
    const cur = await getProgress(pr.book_id);
    if (cur && (cur.updatedAt || 0) >= (pr.updated_at || 0)) return;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('progress', 'readwrite');
      t.objectStore('progress').put({
        bookId: pr.book_id,
        chapter: pr.chapter,
        para: pr.para,
        sentence: pr.sentence,
        updatedAt: pr.updated_at || 0,
      });
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  /* ---------------- 随笔 ---------------- */
  async function listNotes(bookId, chapter) {
    const db = await open();
    const all = await p(db.transaction('notes', 'readonly').objectStore('notes').getAll());
    return all.filter(function (x) {
      return x.bookId === bookId && !x.deleted
        && (chapter == null || x.chapter === chapter);
    });
  }

  async function saveChapterNote(bookId, chapter, content) {
    const db = await open();
    const all = await p(db.transaction('notes', 'readonly').objectStore('notes').getAll());
    const hit = all.find(function (x) {
      return x.bookId === bookId && x.chapter === chapter && !x.deleted;
    });
    const now = Date.now() / 1000;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('notes', 'readwrite');
      const s = t.objectStore('notes');
      if (hit) {
        s.put(Object.assign({}, hit, { content: content, updatedAt: now }));
      } else {
        s.add({
          uuid: uid(), bookId: bookId, chapter: chapter,
          content: content, createdAt: now, updatedAt: now, deleted: 0,
        });
      }
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function notesChangesSince(ts) {
    const db = await open();
    const all = await p(db.transaction('notes', 'readonly').objectStore('notes').getAll());
    return all.filter(function (x) { return (x.updatedAt || 0) > ts; })
      .map(function (x) {
        return {
          uuid: x.uuid || ('legacy-note-' + x.id),
          book_id: x.bookId,
          chapter: x.chapter,
          content: x.content || '',
          created_at: x.createdAt || 0,
          updated_at: x.updatedAt || 0,
          deleted: x.deleted ? 1 : 0,
        };
      });
  }

  async function upsertNote(n) {
    if (!n || !n.uuid) return;
    const db = await open();
    const all = await p(db.transaction('notes', 'readonly').objectStore('notes').getAll());
    const hit = all.find(function (x) { return x.uuid === n.uuid; });
    return new Promise(function (resolve, reject) {
      const t = db.transaction('notes', 'readwrite');
      const s = t.objectStore('notes');
      if (hit) {
        if ((n.updated_at || 0) > (hit.updatedAt || 0)) {
          s.put(Object.assign({}, hit, {
            content: n.content,
            chapter: n.chapter,
            updatedAt: n.updated_at || 0,
            deleted: n.deleted ? 1 : 0,
          }));
        }
      } else {
        s.add({
          uuid: n.uuid,
          bookId: n.book_id,
          chapter: n.chapter,
          content: n.content || '',
          createdAt: n.created_at || 0,
          updatedAt: n.updated_at || 0,
          deleted: n.deleted ? 1 : 0,
        });
      }
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  /* ---------------- 书签（段落级） ---------------- */
  async function listBookmarks(bookId) {
    const db = await open();
    const all = await p(db.transaction('bookmarks', 'readonly').objectStore('bookmarks').getAll());
    return all.filter(function (x) { return x.bookId === bookId && !x.deleted; })
      .sort(function (a, b) { return (a.chapter - b.chapter) || (a.para - b.para); });
  }

  async function addBookmark(b) {
    const db = await open();
    const all = await p(db.transaction('bookmarks', 'readonly').objectStore('bookmarks').getAll());
    const dup = all.find(function (x) {
      return x.bookId === b.book_id && x.chapter === b.chapter
        && x.para === b.para && !x.deleted;
    });
    if (dup) return dup.id;
    const now = Date.now() / 1000;
    return new Promise(function (resolve, reject) {
      const t = db.transaction('bookmarks', 'readwrite');
      const r = t.objectStore('bookmarks').add({
        uuid: b.uuid || uid(),
        bookId: b.book_id,
        chapter: b.chapter,
        para: b.para,
        excerpt: b.excerpt || '',
        createdAt: now,
        updatedAt: now,
        deleted: 0,
      });
      t.oncomplete = function () { resolve(r.result); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function deleteBookmark(id) {
    const db = await open();
    return new Promise(function (resolve, reject) {
      const t = db.transaction('bookmarks', 'readwrite');
      const s = t.objectStore('bookmarks');
      const g = s.get(id);
      g.onsuccess = function () {
        if (!g.result) return;
        g.result.deleted = 1;
        g.result.updatedAt = Date.now() / 1000;
        s.put(g.result);
      };
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  async function bookmarkChangesSince(ts) {
    const db = await open();
    const all = await p(db.transaction('bookmarks', 'readonly').objectStore('bookmarks').getAll());
    return all.filter(function (x) { return (x.updatedAt || 0) > ts; })
      .map(function (x) {
        return {
          uuid: x.uuid || ('legacy-bm-' + x.id),
          book_id: x.bookId,
          chapter: x.chapter,
          para: x.para,
          excerpt: x.excerpt || '',
          created_at: x.createdAt || 0,
          updated_at: x.updatedAt || 0,
          deleted: x.deleted ? 1 : 0,
        };
      });
  }

  async function upsertBookmark(b) {
    if (!b || !b.uuid) return;
    const db = await open();
    const all = await p(db.transaction('bookmarks', 'readonly').objectStore('bookmarks').getAll());
    const hit = all.find(function (x) { return x.uuid === b.uuid; });
    return new Promise(function (resolve, reject) {
      const t = db.transaction('bookmarks', 'readwrite');
      const s = t.objectStore('bookmarks');
      if (hit) {
        if ((b.updated_at || 0) > (hit.updatedAt || 0)) {
          s.put(Object.assign({}, hit, {
            bookId: b.book_id,
            chapter: b.chapter,
            para: b.para,
            excerpt: b.excerpt || '',
            updatedAt: b.updated_at || 0,
            deleted: b.deleted ? 1 : 0,
          }));
        }
      } else {
        s.add({
          uuid: b.uuid,
          bookId: b.book_id,
          chapter: b.chapter,
          para: b.para,
          excerpt: b.excerpt || '',
          createdAt: b.created_at || 0,
          updatedAt: b.updated_at || 0,
          deleted: b.deleted ? 1 : 0,
        });
      }
      t.oncomplete = function () { resolve(true); };
      t.onerror = function () { reject(t.error); };
    });
  }

  return {
    listBooks: listBooks,
    addBook: addBook,
    setCover: setCover,
    deleteBook: deleteBook,
    getPackage: getPackage,
    listAnnotations: listAnnotations,
    addAnnotation: addAnnotation,
    updateAnnotationNote: updateAnnotationNote,
    deleteAnnotation: deleteAnnotation,
    clearRange: clearRange,
    clearChapter: clearChapter,
    getProgress: getProgress,
    setProgress: setProgress,
    listNotes: listNotes,
    saveChapterNote: saveChapterNote,
    notesChangesSince: notesChangesSince,
    upsertNote: upsertNote,
    listBookmarks: listBookmarks,
    addBookmark: addBookmark,
    deleteBookmark: deleteBookmark,
    bookmarkChangesSince: bookmarkChangesSince,
    upsertBookmark: upsertBookmark,
    changesSince: changesSince,
    progressChangesSince: progressChangesSince,
    upsertAnnotation: upsertAnnotation,
    upsertProgress: upsertProgress,
  };
})();
