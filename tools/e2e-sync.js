/* 手机端同步镜像 · 端到端验证（CDP 驱动真 Edge）
 *
 * 用法：node tools/e2e-sync.js <CDP端口> <页面URL> <电脑地址> <场景>
 *   场景 full：同步下载全部 -> 电脑删一本 -> 再同步 -> 校验手机端少一本
 *
 * 依赖：一个已开 --remote-debugging-port 的 Edge，和一台跑着的电脑端服务。
 */
const fs = require('fs');

const CDP_PORT = process.argv[2] || '9223';
const PAGE_URL = process.argv[3];
const PC = process.argv[4] || '127.0.0.1:8897';
const SCENARIO = process.argv[5] || 'full';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/list');
  const list = await r.json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('没有可用的 page target');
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
    ws.onerror = (e) => reject(new Error('ws error'));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(JSON.stringify(msg.error)));
        else res(msg.result);
      }
    };
  });
}

async function main() {
  const wsUrl = await findTarget();
  const cdp = await connect(wsUrl);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression: expr, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error('JS 异常: ' + (r.exceptionDetails.text || '')
        + ' ' + JSON.stringify(r.exceptionDetails.exception || {}));
    }
    return r.result.value;
  };

  console.log('-> 打开页面');
  await cdp.send('Page.navigate', { url: PAGE_URL });
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const ready = await evaluate('document.readyState === "complete" && typeof WarpMirror !== "undefined"');
    if (ready) break;
    if (i === 39) throw new Error('页面没加载完 / WarpMirror 未定义');
  }
  console.log('   LOCAL 模式:', await evaluate('API.LOCAL'));

  // 打桩 prompt / confirm：第一次问地址，第二次问选书
  const stub = (addr) => `(function () {
    window.__q = ${JSON.stringify([addr, 'all'])};
    window.prompt = function () { return window.__q.length ? window.__q.shift() : null; };
    window.confirm = function (msg) { window.__lastConfirm = msg; return true; };
    window.__toasts = [];
    var t = document.getElementById('toast');
    if (t) {
      new MutationObserver(function () {
        window.__toasts.push(t.textContent);
      }).observe(t, { childList: true, characterData: true, subtree: true });
    }
    return 'ok';
  })()`;

  const shelfTitles = () => evaluate(
    'Array.from(document.querySelectorAll("#shelf .book h2")).map(x=>x.textContent)');

  const waitShelf = async (n, label) => {
    for (let i = 0; i < 120; i++) {
      await sleep(500);
      const titles = await shelfTitles();
      if (titles.length === n) {
        console.log('  ' + label + ' -> ' + n + ' 本:', titles.join(' / '));
        return titles;
      }
    }
    const titles = await shelfTitles();
    throw new Error(label + ' 超时：期望 ' + n + ' 本，实际 ' + titles.length + ' 本 ' + JSON.stringify(titles));
  };

  const shot = async (name) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const p = 'D:\\AI生成\\项目\\Immaterium-Library\\tools\\e2e-' + name + '.png';
    fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
    console.log('  截图:', p, fs.statSync(p).size, 'bytes');
  };

  const clickSync = async () => {
    await evaluate('document.getElementById("syncBtn").click()');
    await sleep(500);
  };

  /* ---------------- 第一轮：全量下载 ---------------- */
  const serverCount = (await (await fetch('http://' + PC + '/api/books')).json()).books.length;
  console.log('-> 第一轮同步（手机 -> 全量下载，电脑有 ' + serverCount + ' 本）');
  await evaluate(stub(PC));
  await clickSync();
  const first = await waitShelf(serverCount, '下载完成');
  await sleep(800);
  await shot('1-downloaded');
  console.log('  提示:', JSON.stringify(await evaluate('window.__toasts.slice(-3)')));

  /* ---------------- 电脑端删一本 ---------------- */
  console.log('-> 电脑端删除《DDD 02》(id=4)');
  const del = await fetch('http://' + PC + '/api/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 4 }),
  });
  console.log('  删除返回:', del.status, await del.text());
  const left = (await (await fetch('http://' + PC + '/api/books')).json()).books;
  console.log('  电脑端剩:', left.length, '本:', left.map((b) => b.title).join(' / '));

  /* ---------------- 第二轮：镜像清理 ---------------- */
  if (SCENARIO === 'empty-guard') {
    console.log('-> 空库保护：把电脑书库全部删光，再同步');
    const before = await shelfTitles();
    const all = (await (await fetch('http://' + PC + '/api/books')).json()).books;
    for (const b of all) {
      await fetch('http://' + PC + '/api/delete', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: b.id }),
      });
    }
    const after = (await (await fetch('http://' + PC + '/api/books')).json()).books;
    console.log('  电脑端剩:', after.length, '本');
    await evaluate(stub(PC));
    await clickSync();
    await sleep(3000);
    const now = await shelfTitles();
    const toasts = await evaluate('window.__toasts.slice(-3)');
    console.log('  手机端:', now.length, '本（同步前', before.length, '本）');
    console.log('  提示:', JSON.stringify(toasts));
    const ok = now.length === before.length
      && toasts.some((t) => t && t.indexOf('空的') >= 0);
    console.log('\n===== 结果 =====');
    console.log('断言（电脑空库时手机端一本不删）:', ok ? 'PASS' : 'FAIL');
    cdp.close();
    process.exitCode = ok ? 0 : 1;
    return;
  }

  console.log('-> 第二轮同步（应清掉电脑已删的那本）');
  await evaluate(stub(PC));
  await clickSync();
  const second = await waitShelf(4, '镜像清理后');
  await sleep(800);
  await shot('2-mirrored');
  const toasts = await evaluate('window.__toasts.slice(-4)');
  console.log('  提示:', JSON.stringify(toasts));

  /* ---------------- 校验 ---------------- */
  const gone = first.filter((t) => !second.includes(t));
  console.log('\n===== 结果 =====');
  console.log('下载前手机:', first.join(' / '));
  console.log('清理后手机:', second.join(' / '));
  console.log('被清掉:', gone.join(' / '));
  const ok = gone.length === 1 && gone[0].indexOf('DDD 02') >= 0;
  console.log('断言（手机端同步删掉电脑已删的书）:', ok ? 'PASS' : 'FAIL');

  cdp.close();
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error('E2E 失败:', e.message);
  process.exitCode = 1;
});
