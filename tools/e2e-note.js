/* 批注流程端到端验证（CDP 驱动真 Edge）
 *
 * 用法：node tools/e2e-note.js <CDP端口> <reader页URL> <bookId>
 * 验证：选中文字 -> 点「批注」-> 写内容 -> 保存
 *       -> 样式是 note（不是 underline）-> 有虚线和小笔 -> 点小笔弹批注内容
 */
const fs = require('fs');
const CDP_PORT = process.argv[2] || '9223';
const PAGE_URL = process.argv[3];
const BOOK_ID = process.argv[4] || '8';
const API_BASE = process.argv[5] || 'http://127.0.0.1:8897';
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
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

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

  const waitFor = async (expr, label, tries = 60, gap = 400) => {
    for (let i = 0; i < tries; i++) {
      if (await ev(expr)) return true;
      await sleep(gap);
    }
    throw new Error('等待超时：' + label);
  };

  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const p = SHOT_DIR + '\\note-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('  截图:', p, fs.statSync(p).size, 'bytes');
  };

  console.log('-> 打开阅读页');
  await cdp.send('Page.navigate', { url: PAGE_URL });
  await waitFor('document.readyState === "complete"', '页面加载');
  await waitFor('document.querySelectorAll("#page .para").length > 2', '正文渲染');
  console.log('   段落数:', await ev('document.querySelectorAll("#page .para").length'));

  console.log('-> 选中一段文字');
  const selInfo = await ev(`(function () {
    const ps = Array.from(document.querySelectorAll('#page .para'));
    const p = ps.find(function (x) { return x.textContent.trim().length > 40; });
    if (!p) return null;
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, null);
    const tn = w.nextNode();
    if (!tn) return null;
    const s = 2, e = Math.min(tn.nodeValue.length, 16);
    const r = document.createRange();
    r.setStart(tn, s);
    r.setEnd(tn, e);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    document.dispatchEvent(new Event('selectionchange'));
    return { text: r.toString(), para: p.dataset.p };
  })()`);
  if (!selInfo) throw new Error('没选中文字');
  console.log('   选中:', JSON.stringify(selInfo));
  await waitFor('document.getElementById("selbar").classList.contains("show")', '工具条出现');
  console.log('   工具条已出现');

  console.log('-> 点「批注」并写内容');
  await ev('document.querySelector(\'#selbar button[data-act="note"]\').click()');
  await waitFor('document.getElementById("noteEditor").classList.contains("show")', '批注编辑器');
  await ev(`(function () {
    const t = document.getElementById('noteText');
    t.value = '这是端到端验证写的批注';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return t.value;
  })()`);
  await shot('1-editor');
  console.log('-> 保存');
  await ev('document.getElementById("noteSave").click()');
  await sleep(1500);

  /* ---- 校验：数据库里的 style ---- */
  const anns = await (await fetch(
    API_BASE + '/api/books/' + BOOK_ID + '/annotations?chapter=0')).json();
  const mine = (anns.annotations || []).filter((a) => a.note === '这是端到端验证写的批注');
  console.log('\n数据库里的批注记录:');
  mine.forEach((a) => console.log('   id=' + a.id + ' style=' + a.style
    + ' note=' + a.note.slice(0, 12) + ' range=' + a.start + '-' + a.end));
  const styleOk = mine.length === 1 && mine[0].style === 'note';

  /* ---- 校验：页面渲染 ---- */
  const render = await ev(`(function () {
    return {
      annNote: document.querySelectorAll('#page .ann-note').length,
      annUnderline: document.querySelectorAll('#page .ann-underline').length,
      pins: document.querySelectorAll('#page .ann-mark').length,
      pinText: (function () {
        const p = document.querySelector('#page .ann-mark');
        if (!p) return '';
        return getComputedStyle(p, '::before').content;
      })(),
      bodyText: document.querySelector('#page .ann-note')
        ? document.querySelector('#page .ann-note').textContent : ''
    };
  })()`);
  console.log('\n页面渲染:');
  console.log('   .ann-note 段:', render.annNote, '| .ann-underline 段:', render.annUnderline,
    '| 小笔:', render.pins, '| 小笔内容:', render.pinText);
  console.log('   批注覆盖的文字:', JSON.stringify(render.bodyText));
  await shot('2-rendered');

  /* ---- 校验：点小笔弹内容 ---- */
  console.log('\n-> 点小笔');
  await ev('document.querySelector("#page .ann-mark").click()');
  await sleep(500);
  const pop = await ev(`(function () {
    const p = document.getElementById('notePop');
    return { show: p.classList.contains('show'), text: p.textContent };
  })()`);
  console.log('   气泡显示:', pop.show, '| 内容:', JSON.stringify(pop.text));
  await shot('3-popup');

  const ok = styleOk
    && render.annNote > 0
    && render.pins > 0
    && render.pinText.indexOf('✎') >= 0
    && pop.show
    && pop.text.indexOf('端到端验证') >= 0;

  console.log('\n===== 结果 =====');
  console.log('style 存成 note:', styleOk ? 'PASS' : 'FAIL');
  console.log('渲染出虚线批注:', render.annNote > 0 ? 'PASS' : 'FAIL');
  console.log('出现可点小笔:', render.pins > 0 && render.pinText.indexOf('✎') >= 0 ? 'PASS' : 'FAIL');
  console.log('点小笔弹内容:', pop.show && pop.text.indexOf('端到端验证') >= 0 ? 'PASS' : 'FAIL');
  console.log('总体:', ok ? 'PASS' : 'FAIL');

  cdp.close();
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error('E2E 失败:', e.message);
  process.exitCode = 1;
});
