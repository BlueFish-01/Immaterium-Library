/* 亚空间Library · 手机端镜像电脑书库
 *
 * 只做纯计算：给定手机本地书单和电脑书单，算出「电脑上已经没有」的书。
 * 不做任何 IO，方便直接单测。
 *
 * 身份判定规则（关键：一边有 uid、另一边只有 id 时也必须能对上）：
 *   1. 电脑端每本书有 book_uid（EPUB identifier 或文件 SHA-256）
 *   2. 手机端新数据存 uid，老数据（旧版 APK 下载的）只有 sourceId / id
 *   3. 所以每本书同时给出**多个候选钥匙**，任一命中就算同一本书
 *      - 手机：uid / sourceId / id
 *      - 电脑：book_uid / id
 *   4. 一个都命中不了才算孤儿；候选全空时**不删**，留着让用户自己处理
 */

var WarpMirror = (function () {
  'use strict';

  function phoneKeys(book) {
    var out = [];
    if (!book) return out;
    if (book.uid) out.push('uid:' + book.uid);
    if (book.sourceId != null) out.push('id:' + book.sourceId);
    if (book.id != null) out.push('id:' + book.id);
    return out;
  }

  function serverKeys(book) {
    var out = [];
    if (!book) return out;
    if (book.book_uid) out.push('uid:' + book.book_uid);
    if (book.id != null) out.push('id:' + book.id);
    return out;
  }

  /* 返回：
   *   orphans      电脑上已经没有、手机端该删的书
   *   keep         确认要保留的数量
   *   emptyServer  电脑书库为空（此时不做任何删除判断，交给调用方决定）
   *   unknown      一条身份线索都没有的书（不删）
   */
  function plan(localBooks, serverBooks) {
    var locals = localBooks || [];
    var servers = serverBooks || [];

    if (!servers.length) {
      return { orphans: [], keep: locals.length, emptyServer: true, unknown: [] };
    }

    var have = {};
    servers.forEach(function (b) {
      serverKeys(b).forEach(function (k) { have[k] = true; });
    });

    var orphans = [];
    var unknown = [];
    var keep = 0;

    locals.forEach(function (b) {
      var keys = phoneKeys(b);
      if (!keys.length) {
        unknown.push(b);
        keep += 1;
        return;
      }
      var hit = keys.some(function (k) { return have[k]; });
      if (hit) {
        keep += 1;
      } else {
        orphans.push(b);
      }
    });

    return { orphans: orphans, keep: keep, emptyServer: false, unknown: unknown };
  }

  return {
    plan: plan,
    phoneKeys: phoneKeys,
    serverKeys: serverKeys,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = WarpMirror;
}
