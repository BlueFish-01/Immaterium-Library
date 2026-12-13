/* 镜像逻辑单测：node tools/test-mirror.js
 * 纯函数，无需浏览器 / 服务端。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(
  path.join(__dirname, '..', 'web', 'js', 'mirror.js'), 'utf8');
const ctx = { module: { exports: {} } };
vm.runInNewContext(src, ctx);
const M = ctx.module.exports;

let pass = 0;
let fail = 0;

function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name);
    console.log('       got : ' + a);
    console.log('       want: ' + b);
  }
}

const titles = (list) => list.map((b) => b.title).sort();

/* 1. 常规：电脑 A/B，手机 A/B/C -> C 是孤儿 */
eq('1 孤儿识别',
  titles(M.plan(
    [
      { id: 1, title: 'A', uid: 'u-a', sourceId: 1 },
      { id: 2, title: 'B', uid: 'u-b', sourceId: 2 },
      { id: 3, title: 'C', uid: 'u-c', sourceId: 3 },
    ],
    [
      { id: 1, title: 'A', book_uid: 'u-a' },
      { id: 2, title: 'B', book_uid: 'u-b' },
    ]).orphans),
  ['C']);

/* 2. 电脑书库为空 -> emptyServer，绝不删 */
eq('2 空库保护',
  M.plan([{ id: 1, title: 'A', uid: 'u-a' }], []),
  { orphans: [], keep: 1, emptyServer: true, unknown: [] });

/* 3. 手机老数据无 uid，sourceId 对得上 -> 保留 */
eq('3 老数据按 id 保留',
  titles(M.plan(
    [{ id: 3, title: '旧书', uid: null, sourceId: 3 }],
    [{ id: 3, title: '旧书', book_uid: 'u-x' }]).orphans),
  []);

/* 4. 手机老数据无 uid，sourceId 对不上 -> 算孤儿 */
eq('4 老数据 id 对不上算孤儿',
  titles(M.plan(
    [{ id: 3, title: '旧书', uid: null, sourceId: 3 }],
    [{ id: 8, title: '别的书', book_uid: 'u-y' }]).orphans),
  ['旧书']);

/* 5. uid 命中即保留，哪怕 id 不同（重导后 id 会变） */
eq('5 uid 命中保留',
  titles(M.plan(
    [{ id: 8, title: 'DDD', uid: 'isbn-123', sourceId: 8 }],
    [{ id: 3, title: 'DDD', book_uid: 'isbn-123' }]).orphans),
  []);

/* 6. 电脑端书没有 uid 时退回 id 比对 */
eq('6 电脑无 uid 退回 id',
  titles(M.plan(
    [{ id: 5, title: 'X', uid: 'u-5', sourceId: 5 }],
    [{ id: 5, title: 'X', book_uid: null }]).orphans),
  []);

/* 7. 两端都无 uid 且 id 不同 -> 孤儿（旧电脑数据 + 旧手机数据） */
eq('7 双无 uid 按 id 判',
  titles(M.plan(
    [{ id: 3, title: 'X', uid: null, sourceId: 3 }],
    [{ id: 8, title: 'X', book_uid: null }]).orphans),
  ['X']);

/* 8. 手机书两条线索都没有 -> unknown，不删 */
const r8 = M.plan([{ id: null, title: '野书', uid: null, sourceId: null }],
  [{ id: 1, title: 'A', book_uid: 'u-a' }]);
eq('8 无线索不删', { orphans: r8.orphans.length, unknown: r8.unknown.length }, { orphans: 0, unknown: 1 });

/* 9. 不传参不炸 */
eq('9 空参数', M.plan(), { orphans: [], keep: 0, emptyServer: true, unknown: [] });

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exitCode = fail ? 1 : 0;
