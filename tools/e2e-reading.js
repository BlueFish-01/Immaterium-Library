/* 阅读进度 / 书签 / 最近阅读 端到端验证（CDP 驱动真 Edge）
 *
 * 用法：node tools/e2e-reading.js <CDP端口> <阅读页URL> <书架URL> <bookId>
 */
const fs = require('fs');
const CDP_PORT = process.argv[2] || '9223';
const READER_URL = process.argv[3];
const SHELF_URL = process.argv[4];
const BOOK_ID = process.argv[5] || '8';
const API = process.argv[6] || 'http://127.0.0.1:8897';
const SHOT_DIR = 'D:\\AI生成\\项目\\Immaterium-Library\\tools';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list');
  const list = await r.json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('没有 page target');
  return page.webSocketDebuggerUrl;
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    let seq = 0;
    ws.onopen = () => resolve({
      send(method, params) {
        const id = ++seq;
        return new Promise((res, rej) => {
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
      },
      close() { ws.close(); },
    });
    ws.onerror = () => reject(new Error('ws error'));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(JSON.stringify(m.error)));
        else res(m.result);
      }
    };
  });
}

async function main() {
  const cdp = await connect(await findTarget());
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression: expr, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error('JS: ' + r.exceptionDetails.text + ' '
        + JSON.stringify(r.exceptionDetails.exception || {}));
    }
    return r.result.value;
  };

  const waitFor = async (expr, label, tries = 40, gap = 400) => {
    for (let i = 0; i < tries; i++) {
      if (await ev(expr)) return true;
      await sleep(gap);
    }
    throw new Error('等待超时：' + label);
  };

  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const p = SHOT_DIR + '\\read-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('  截图:', p);
  };

  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail) => {
    console.log('  ' + (ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? '  [' + detail + ']' : ''));
    if (ok) pass += 1; else fail += 1;
  };

  /* ---------------- 1. 打开阅读页 ---------------- */
  console.log('-> 打开阅读页 book=' + BOOK_ID);
  await cdp.send('Page.navigate', { url: READER_URL });
  await waitFor('document.readyState === "complete" && document.querySelectorAll("#page .para").length > 3', '正文渲染');
  console.log('   段落数:', await ev('document.querySelectorAll("#page .para").length'));

  /* ---------------- 2. 滚到第 4 段 ---------------- */
  console.log('-> 滚动到第 4 段');
  const target = await ev(`(function () {
    const stage = document.getElementById('stage');
    const paras = document.querySelectorAll('#page .para');
    const el = paras[3];
    const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    stage.scrollTop += (r.top - sr.top) - 8;
    return { scrollTop: Math.round(stage.scrollTop), text: el.textContent.slice(0, 20) };
  })()`);
  console.log('   scrollTop=' + target.scrollTop, '段首:', JSON.stringify(target.text));
  await sleep(1500);

  /* ---------------- 3. 查服务端进度 ---------------- */
  const prog = await (await fetch(API + '/api/books/' + BOOK_ID + '/progress')).json();
  console.log('   服务端进度:', JSON.stringify(prog));
  check('进度精确到段落（para > 0）', typeof prog.para === 'number' && prog.para >= 3,
    'para=' + prog.para);

  /* ---------------- 4. 重开页面，验证恢复 ---------------- */
  console.log('-> 重新加载页面，验证恢复位置');
  await cdp.send('Page.navigate', { url: READER_URL });
  await waitFor('document.readyState === "complete" && document.querySelectorAll("#page .para").length > 3', '正文渲染');
  await sleep(1200);
  const restored = await ev(`(function () {
    const stage = document.getElementById('stage');
    const top = stage.getBoundingClientRect().top + 8;
    const paras = document.querySelectorAll('#page .para');
    let idx = -1;
    for (let i = 0; i < paras.length; i++) {
      if (paras[i].getBoundingClientRect().bottom > top) { idx = i; break; }
    }
    return { scrollTop: Math.round(stage.scrollTop), idx: idx };
  })()`);
  console.log('   恢复后 scrollTop=' + restored.scrollTop, '当前段=' + restored.idx);
  check('重新打开回到上次段落', restored.idx >= 2 && restored.idx <= 5, 'idx=' + restored.idx);
  await shot('1-restored');

  /* ---------------- 5. 加书签 ---------------- */
  console.log('-> 点 🔖 加书签');
  await ev('document.getElementById("bmHere").click()');
  await sleep(1200);
  const bmDom = await ev(`(function () {
    return {
      items: document.querySelectorAll('#bmList .bm-item').length,
      first: document.querySelector('#bmList .bm-txt')
        ? document.querySelector('#bmList .bm-txt').textContent : ''
    };
  })()`);
  console.log('   书签列表:', JSON.stringify(bmDom));
  const bmApi = await (await fetch(API + '/api/books/' + BOOK_ID + '/bookmarks')).json();
  console.log('   服务端书签:', JSON.stringify((bmApi.bookmarks || []).map((b) => ({
    id: b.id, ch: b.chapter, para: b.para, ex: (b.excerpt || '').slice(0, 10),
  }))));
  check('书签列表出现一条', bmDom.items === 1, 'items=' + bmDom.items);
  check('书签落到了服务端', (bmApi.bookmarks || []).length >= 1);
  await shot('2-bookmark');

  /* ---------------- 6. 书架最近阅读 ---------------- */
  console.log('-> 打开书架，看最近阅读');
  await cdp.send('Page.navigate', { url: SHELF_URL });
  await waitFor('document.querySelectorAll("#shelf .book").length > 0', '书架渲染');
  await sleep(1200);
  const shelf = await ev(`(function () {
    const books = Array.from(document.querySelectorAll('#shelf .book'));
    return books.map(function (b) {
      return {
        title: (b.querySelector('h2') || {}).textContent || '',
        last: (b.querySelector('.last-read') || {}).textContent || '',
      };
    });
  })()`);
  console.log('   书架:');
  shelf.forEach((b) => console.log('     ' + b.title + '  |  ' + (b.last || '(无)')));
  const first = shelf[0] || {};
  check('第一本就是刚读的（最近阅读排序）', first.title.indexOf('DDD') >= 0, first.title);
  check('显示了读到第几章', /读到 \d+\/\d+ 章/.test(first.last || ''), first.last);
  await shot('3-shelf');

  console.log('\n===== 结果 =====');
  console.log(pass + ' passed, ' + fail + ' failed');
  cdp.close();
  process.exitCode = fail ? 1 : 0;
}

main().catch((e) => {
  console.error('E2E 失败:', e.message);
  process.exitCode = 1;
});
