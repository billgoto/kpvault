#!/usr/bin/env node
/**
 * 附录 A 实测探针 v2（一次性脚本，不进入产品代码）
 *
 * 目的：把详设文档附录 A 里"手册页未载明"的行为一次性测掉，
 *       输出可直接粘回文档的 Markdown 结论表。
 *
 * 用法：node scripts/appendix-a-probe.mjs
 *       KEEPASSXC_CLI=D:/other/keepassxc-cli.exe node scripts/appendix-a-probe.mjs
 *
 * 安全：测试库建立在系统临时目录，全部用假密码，结束不删除（便于人工复核）。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CLI = process.env.KEEPASSXC_CLI || 'D:/Portable/KeePassXC-2.8.0-x64/keepassxc-cli.exe';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-probe-'));
const REPORT = path.resolve('附录A-实测结果.md');

const PW = 'Probe-Master-2026';
const PW2 = 'Probe-Entry-2026';
const results = [];

// ---------- 基础设施 ----------

function decode(buf) {
  const u = buf.toString('utf8');
  if (!u.includes('\uFFFD')) return { text: u, enc: 'utf8' };
  try { return { text: new TextDecoder('gbk').decode(buf), enc: 'gbk' }; }
  catch { return { text: buf.toString('latin1'), enc: 'latin1' }; }
}

function run(args, { stdin = [], timeoutMs = 15000, cwd = ROOT, env = {} } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let p;
    try {
      p = spawn(CLI, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    } catch (e) {
      return resolve({ code: -1, ms: 0, timedOut: false, stdout: '', stderr: String(e), enc: '-' });
    }
    const out = [], err = [];
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { p.kill(); } catch {} }, timeoutMs);

    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.stdin.on('error', () => {});

    let i = 0;
    (function feed() {
      if (i < stdin.length) {
        try { p.stdin.write(String(stdin[i]) + '\n'); } catch {}
        i += 1;
        setTimeout(feed, 150);
      } else {
        setTimeout(() => { try { p.stdin.end(); } catch {} }, 150);
      }
    })();

    p.on('close', (code) => {
      clearTimeout(timer);
      const o = decode(Buffer.concat(out));
      const e = decode(Buffer.concat(err));
      resolve({ code, ms: Date.now() - t0, timedOut, stdout: o.text, stderr: e.text, enc: `${o.enc}/${e.enc}` });
    });
    p.on('error', (ex) => { clearTimeout(timer); resolve({ code: -1, ms: 0, timedOut: false, stdout: '', stderr: String(ex), enc: '-' }); });
  });
}

const clean = (s, n = 600) => (s || '').replace(/\r/g, '').trim().slice(0, n);

function record(id, name, status, evidence, raw) {
  results.push({ id, name, status, evidence, raw: clean(JSON.stringify(raw || {}), 1500) });
  const icon = status === 'ok' ? '✔' : status === 'fail' ? '✘' : '?';
  console.log(`${icon} ${id}  ${evidence}`);
}

async function step(id, name, fn) {
  try { await fn(); }
  catch (e) { record(id, name, 'unknown', `脚本异常：${e.message}`, { error: String(e && e.stack) }); }
}

/** 建库：实测 2.8.0 需要密码输两次，但仍自动探测一次/两次 */
async function makeDb(file, pw = PW) {
  const one = await run(['db-create', '-p', file], { stdin: [pw] });
  if (one.code === 0) return { ok: true, seq: 1, run: one };
  const two = await run(['db-create', '-p', file], { stdin: [pw, pw] });
  if (two.code === 0) return { ok: true, seq: 2, run: two };
  return { ok: false, seq: 0, run: two };
}

/** add 不会自动创建分组，必须先 mkdir */
async function ensureGroup(db, group, pw = PW) {
  return run(['mkdir', db, group], { stdin: [pw] });
}

/** 建库 + 建分组 + 加一条条目，返回 add 的结果 */
async function seed(db, group, title, pw = PW, entryPw = PW2) {
  await makeDb(db);
  await ensureGroup(db, group);
  return run(['add', '-u', 'u1', '-p', db, `${group}/${title}`], { stdin: [pw, entryPw] });
}

async function exportCsv(file, pw = PW) {
  const r = await run(['export', '-f', 'csv', file], { stdin: [pw] });
  const lines = r.stdout.split('\n').filter((l) => l.trim() !== '');
  const rows = [];
  for (const line of lines) {
    const cells = [];
    let cur = '', q = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { cells.push(cur); cur = ''; }
      else cur += c;
    }
    cells.push(cur);
    rows.push(cells);
  }
  const header = rows[0] || [];
  const data = rows.slice(1).map((cells) => {
    const o = {};
    header.forEach((h, idx) => { o[h] = cells[idx]; });
    return o;
  });
  const col = (re) => header.findIndex((h) => re.test(h));
  // 实测发现：export 的 Group 列 = "<根组名>/<相对路径>"，而 show/add/rm/mv 只接受相对根组的路径
  const gi = col(/^group$/i);
  const firstGroup = gi >= 0 && data.length ? (data[0][header[gi]] || '') : '';
  const rootName = firstGroup.includes('/') ? firstGroup.split('/')[0] : '';
  const rel = (g) => {
    if (!g) return '';
    const parts = String(g).split('/');
    return rootName && parts[0] === rootName ? parts.slice(1).join('/') : String(g);
  };
  return { run: r, rows, header, data, col, rootName, rel };
}

// ---------- 测试 ----------

async function main() {
  console.log(`\nCLI      : ${CLI}`);
  console.log(`临时目录 : ${ROOT}\n`);

  // ---- A-10 版本格式 ----
  await step('A-10', '--version 输出格式', async () => {
    const r = await run(['--version']);
    record('A-10', '--version 输出格式',
      r.code === 0 && /keepassxc-cli\s+\d/.test(r.stdout) ? 'ok' : 'fail',
      `stdout="${clean(r.stdout, 80)}" code=${r.code} enc=${r.enc}`, r);
  });

  // ---- A-18 db-create 的 stdin 序列 ----
  let SEQ = 1;
  await step('A-18', 'db-create -p 的 stdin 序列', async () => {
    const db = path.join(ROOT, 'a.kdbx');
    const c = await makeDb(db);
    SEQ = c.seq;
    record('A-18', 'db-create -p 的 stdin 序列',
      c.ok ? 'ok' : 'fail',
      c.ok ? `密码需写 ${c.seq} 次${c.seq === 2 ? '（要二次确认）' : '（不确认）'}` : `失败：${clean(c.run.stderr, 200)}`,
      { seq: c.seq, stderr: c.run.stderr, stdout: c.run.stdout });
    if (!c.ok) throw new Error('建库失败，后续依赖库的测试将无意义');
  });

  // ---- A-1 add -p 的 stdin 序列（先建分组！） ----
  const dbB = path.join(ROOT, 'b.kdbx');
  const NOTE = 'a,b "quoted" 第二行';
  await step('A-1', 'add -p 的 stdin 序列', async () => {
    await makeDb(dbB);
    const mk = await ensureGroup(dbB, 'web');
    // 试 2 行：主密码 + 条目密码
    let r = await run(['add', '-u', 'u1', '--url', 'https://x.example', '--notes', NOTE, '-p', dbB, 'web/x1'],
      { stdin: [PW, PW2] });
    let seq = 2, ok = r.code === 0 && !r.timedOut;
    if (!ok) {
      r = await run(['add', '-u', 'u1', '--url', 'https://x.example', '--notes', NOTE, '-p', dbB, 'web/x1'],
        { stdin: [PW, PW2, PW2] });
      seq = 3;
      ok = r.code === 0 && !r.timedOut;
    }
    record('A-1', 'add -p 的 stdin 序列（主密码 + 条目密码）',
      ok ? 'ok' : 'fail',
      ok ? `需写 ${seq} 行：主密码 + 条目密码${seq === 3 ? '×2（要重复确认）' : '（不重复确认）'}；mkdir code=${mk.code}（分组须预先存在）`
        : `均失败 code=${r.code}：${clean(r.stderr, 200)}`,
      { seq, mkdirCode: mk.code, stderr: r.stderr, stdout: r.stdout });
  });

  // ---- A-4 / A-5 export 格式与明文 ----
  let ex = null;
  await step('A-4', 'export -f csv 的列顺序', async () => {
    ex = await exportCsv(dbB);
    record('A-4', 'export -f csv 的列顺序',
      ex.header.length ? 'ok' : 'fail',
      `${ex.header.length} 列：${ex.header.join(' | ')}（数据 ${ex.data.length} 行；列数一致=${ex.data.every((_, i) => ex.rows[i + 1].length === ex.header.length)}）`,
      { header: ex.header, firstRow: ex.rows[1], dataLen: ex.data.length });
  });

  await step('A-5', 'export 是否输出明文受保护字段', async () => {
    if (!ex || !ex.data.length) {
      record('A-5', 'export 是否输出明文受保护字段', 'unknown', '无数据行（add 未成功），无法判定', {});
      return;
    }
    const pi = ex.col(/^password$/i);
    const cell = pi >= 0 ? (ex.data[0][ex.header[pi]] || '') : '';
    record('A-5', 'export 是否输出明文受保护字段',
      cell === PW2 ? 'ok' : cell ? 'ok' : 'fail',
      cell === PW2 ? `password 列为明文且等于写入值（无需额外开关）` : cell ? `password 列有值（长度 ${cell.length}，非预期值）` : 'password 列为空',
      { cellLength: cell.length, matchesWritten: cell === PW2 });
  });

  // ---- A-6 路径同构 ----
  await step('A-6', 'export 的 group+title 与 show 的 entry 参数是否同构', async () => {
    if (!ex || !ex.data.length) {
      record('A-6', '路径同构', 'unknown', '无数据行，无法判定', {});
      return;
    }
    const row = ex.data[0];
    const gi = ex.col(/^group$/i), ti = ex.col(/^title$/i);
    const g = gi >= 0 ? row[ex.header[gi]] : '';
    const t = ti >= 0 ? row[ex.header[ti]] : '';
    const relPath = `${ex.rel(g)}/${t}`;
    const candidates = [
      relPath,                 // 相对根组（预期可用）
      `/${relPath}`,           // 带前导斜杠
      `${g}/${t}`,             // 带根组名（预期不可用）
      t,                       // 仅标题
    ].filter((s) => s && s !== '/');
    const tried = [];
    let hit = null;
    for (const c of candidates) {
      const r = await run(['show', '-s', dbB, c], { stdin: [PW] });
      tried.push(`${c} → ${r.code}`);
      if (r.code === 0) { hit = c; break; }
    }
    const ls = await run(['ls', '-R', '-f', dbB], { stdin: [PW] });
    record('A-6', 'export 的 group+title 与 show 的 entry 参数是否同构',
      hit === relPath ? 'ok' : hit ? 'fail' : 'fail',
      `根组名="${ex.rootName}"；可用形式 "${hit || '无'}"（预期 "${relPath}"）；尝试：${tried.join('；')}`,
      { candidates, tried, rootName: ex.rootName, lsOut: clean(ls.stdout, 400) });
  });

  // ---- A-2 edit -p 的 stdin 序列 ----
  await step('A-2', 'edit -p 的 stdin 序列', async () => {
    if (!ex || !ex.data.length) {
      record('A-2', 'edit -p 的 stdin 序列', 'unknown', '无条目可改', {});
      return;
    }
    const gi = ex.col(/^group$/i), ti = ex.col(/^title$/i);
    const g = ex.data[0][ex.header[gi]], t = ex.data[0][ex.header[ti]];
    const target = `${ex.rel(g)}/${t}`;
    let r = await run(['edit', '-p', dbB, target], { stdin: [PW, 'NewEntryPw-1'] });
    let seq = 2, ok = r.code === 0 && !r.timedOut;
    if (!ok) {
      r = await run(['edit', '-p', dbB, target], { stdin: [PW, 'NewEntryPw-2', 'NewEntryPw-2'] });
      seq = 3; ok = r.code === 0 && !r.timedOut;
    }
    record('A-2', 'edit -p 的 stdin 序列',
      ok ? 'ok' : 'fail',
      ok ? `需写 ${seq} 行${seq === 3 ? '（新密码要重复确认）' : '（不重复确认）'}，目标 "${target}"` : `均失败 code=${r.code}：${clean(r.stderr, 200)}`,
      { seq, target, stderr: r.stderr });
  });

  // ---- A-3 rm 是否需要 y ----
  await step('A-3', 'rm 是否需要 y 确认', async () => {
    const db = path.join(ROOT, 'c.kdbx');
    await seed(db, 'tmp', 'del');
    let r = await run(['rm', db, 'tmp/del'], { stdin: [PW] });
    if (r.code !== 0 || r.timedOut) {
      r = await run(['rm', db, 'tmp/del'], { stdin: [PW, 'y'] });
      record('A-3', 'rm 是否需要 y 确认', r.code === 0 ? 'ok' : 'fail',
        r.code === 0 ? '需要确认：主密码 + y 两行' : `加 y 仍失败 code=${r.code}：${clean(r.stderr, 200)}`,
        { stderr: r.stderr });
    } else {
      record('A-3', 'rm 是否需要 y 确认', 'ok', '不需要确认（只写主密码即成功）', { stderr: r.stderr });
    }
  });

  // ---- A-20 mv 冲突 / rmdir 非空 ----
  await step('A-20', 'mv 同名冲突 / rmdir 非空组', async () => {
    const db = path.join(ROOT, 'd1.kdbx');
    await makeDb(db);
    await ensureGroup(db, 'g1'); await ensureGroup(db, 'g2');
    await run(['add', '-u', 'u', '-p', db, 'g1/same'], { stdin: [PW, PW2] });
    await run(['add', '-u', 'u', '-p', db, 'g2/same'], { stdin: [PW, PW2] });
    const mv = await run(['mv', db, 'g1/same', 'g2'], { stdin: [PW] });

    await run(['add', '-u', 'u', '-p', db, 'g1/child'], { stdin: [PW, PW2] });
    const rmdir = await run(['rmdir', db, 'g1'], { stdin: [PW] });
    const exAfter = await exportCsv(db);
    const gi = exAfter.col(/^group$/i), ti = exAfter.col(/^title$/i);
    const state = exAfter.data.map((d) => `${exAfter.rel(d[exAfter.header[gi]]) || '/'}:${d[exAfter.header[ti]]}`);
    const dup = state.filter((s, i) => state.indexOf(s) !== i);
    record('A-20a', 'mv 到已有同名条目的分组',
      mv.code === 0 ? 'ok' : 'fail',
      mv.code === 0
        ? `mv 未报错；结果条目=${state.join(', ') || '空'}${dup.length ? `；出现同名重复 ${dup.length} 条 → 允许同名，不覆盖` : ''}`
        : `报错 code=${mv.code}：${clean(mv.stderr, 160)}`,
      { code: mv.code, stderr: mv.stderr, state, dup });
    record('A-20b', 'rmdir 非空分组',
      'ok',
      rmdir.code === 0 ? `允许删除非空组；剩余条目=${state.join(', ') || '空'}` : `拒绝：code=${rmdir.code} ${clean(rmdir.stderr, 160)}`,
      { code: rmdir.code, stderr: rmdir.stderr, state });
  });

  // ---- A-21 回收站 ----
  await step('A-21', '回收站的实际组名', async () => {
    const db = path.join(ROOT, 'e1.kdbx');
    await seed(db, 'rb', 'victim');
    await run(['rm', db, 'rb/victim'], { stdin: [PW, 'y'] });
    const e2 = await exportCsv(db);
    const gi = e2.col(/^group$/i);
    const groups = [...new Set(e2.data.map((d) => (gi >= 0 ? d[e2.header[gi]] : '')).filter(Boolean))]
      .map((g) => e2.rel(g));
    const rb = groups.find((g) => /recycle|回收站|trash/i.test(g));
    const lsRel = rb ? await run(['ls', db, rb], { stdin: [PW] }) : null;
    record('A-21', '回收站的实际组名（是否本地化）',
      rb ? 'ok' : 'fail',
      rb ? `回收站组名="${rb}"（相对根组）；ls 该组 code=${lsRel.code}，内容="${clean(lsRel.stdout, 80)}"`
        : `未发现回收站组；剩余分组：${groups.join(', ') || '无'}`,
      { groups, dataLen: e2.data.length, rootName: e2.rootName, lsCode: lsRel && lsRel.code });
  });

  // ---- A-11 中文 ----
  await step('A-11', '中文路径 / 条目名 / URL', async () => {
    const dir = path.join(ROOT, '中文目录');
    fs.mkdirSync(dir, { recursive: true });
    const db = path.join(dir, '密码库.kdbx');
    const c = await makeDb(db);
    if (!c.ok) { record('A-11', '中文路径', 'fail', `中文路径下建库失败：${clean(c.run.stderr, 160)}`, { stderr: c.run.stderr }); return; }
    await ensureGroup(db, '分组');
    const add = await run(['add', '-u', '张三', '--url', 'https://例子.测试', '-p', db, '分组/登录'], { stdin: [PW, PW2] });
    const e3 = await exportCsv(db);
    const found = e3.data.some((d) => Object.values(d).some((v) => String(v).includes('登录')));
    record('A-11', '中文路径 / 条目名 / URL',
      add.code === 0 && found ? 'ok' : 'fail',
      `建库 ok；add code=${add.code}；export 中${found ? '能' : '不能'}读回中文条目；编码=${e3.run.enc}`,
      { addCode: add.code, addErr: add.stderr, enc: e3.run.enc, header: e3.header });
  });

  // ---- A-12 clip ----
  await step('A-12', 'clip 在非交互 shell 可用性', async () => {
    const r = await run(['clip', dbB, 'web/x1', '5'], { stdin: [PW] });
    record('A-12', 'clip 在非交互 shell 可用性',
      r.code === 0 ? 'ok' : 'fail',
      r.code === 0 ? '可用（可考虑替代 Electron 剪贴板）' : `不可用 code=${r.code}：${clean(r.stderr, 200)}`,
      { code: r.code, stderr: r.stderr });
  });

  // ---- A-19 db-edit -p ----
  await step('A-19', 'db-edit -p 的 stdin 序列', async () => {
    const db = path.join(ROOT, 'f1.kdbx');
    await makeDb(db);
    const NEW = 'Probe-NewMaster-2026';
    let r = await run(['db-edit', '-p', db], { stdin: [PW, NEW] });
    let seq = 2, ok = r.code === 0;
    if (!ok) {
      r = await run(['db-edit', '-p', db], { stdin: [PW, NEW, NEW] });
      seq = 3; ok = r.code === 0;
    }
    let verified = false;
    if (ok) verified = (await run(['ls', db], { stdin: [NEW] })).code === 0;
    record('A-19', 'db-edit -p 的 stdin 序列',
      ok ? 'ok' : 'fail',
      ok ? `需写 ${seq} 行${seq === 3 ? '（新密码要重复确认）' : ''}；新密码${verified ? '可解锁' : '无法解锁'}` : `失败 code=${r.code}：${clean(r.stderr, 200)}`,
      { seq, verified, stderr: r.stderr });
  });

  // ---- A-18b 带密钥文件建库 ----
  await step('A-18b', 'db-create 带 --set-key-file', async () => {
    const db = path.join(ROOT, 'g1.kdbx');
    const kf = path.join(ROOT, 'g1.keyx');
    const c = await run(['db-create', '-p', '--set-key-file', kf, db], { stdin: [PW, PW] });
    const keyExists = fs.existsSync(kf);
    const noKey = c.code === 0 ? await run(['ls', db], { stdin: [PW] }) : null;
    const withKey = c.code === 0 ? await run(['ls', '-k', kf, db], { stdin: [PW] }) : null;
    record('A-18b', 'db-create 带 --set-key-file',
      c.code === 0 && keyExists ? 'ok' : 'fail',
      c.code === 0 ? `密钥文件${keyExists ? '自动生成' : '未生成'}；不带 -k → code=${noKey.code}；带 -k → code=${withKey.code}`
        : `失败 code=${c.code}：${clean(c.stderr, 200)}`,
      { keyExists, noKeyCode: noKey && noKey.code, withKeyCode: withKey && withKey.code });
  });

  // ---- A-9 错误 stderr ----
  await step('A-9', '错误场景的 stderr 原文', async () => {
    const wrong = await run(['ls', dbB], { stdin: ['definitely-wrong-pw'] });
    const missing = await run(['ls', path.join(ROOT, 'nope.kdbx')], { stdin: [PW] });
    const corrupt = path.join(ROOT, 'corrupt.kdbx');
    fs.writeFileSync(corrupt, Buffer.alloc(64, 0x41));
    const bad = await run(['ls', corrupt], { stdin: [PW] });
    const wrongKey = path.join(ROOT, 'no-such.keyx');
    const badKey = await run(['ls', '-k', wrongKey, dbB], { stdin: [PW] });
    record('A-9', '错误场景的 stderr 原文', 'ok',
      `错密码(code ${wrong.code})"${clean(wrong.stderr, 90)}"｜不存在(code ${missing.code})"${clean(missing.stderr, 90)}"｜损坏(code ${bad.code})"${clean(bad.stderr, 90)}"｜错密钥(code ${badKey.code})"${clean(badKey.stderr, 90)}"`,
      {
        wrong: { code: wrong.code, err: wrong.stderr },
        missing: { code: missing.code, err: missing.stderr },
        corrupt: { code: bad.code, err: bad.stderr },
        badKey: { code: badKey.code, err: badKey.stderr },
      });
  });

  // ---- A-9b 错误信息语言是否可控 ----
  await step('A-9b', '错误信息是否受 LANG/LC_ALL 影响', async () => {
    const zh = await run(['ls', dbB], { stdin: ['wrong-pw'] });
    const en = await run(['ls', dbB], { stdin: ['wrong-pw'], env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en' } });
    const hasCJK = (s) => /[\u4e00-\u9fa5]/.test(s || '');
    record('A-9b', '错误信息是否受 LANG/LC_ALL 影响',
      'ok',
      `默认输出${hasCJK(zh.stderr) ? '中文' : '非中文'}；LANG=en 后${hasCJK(en.stderr) ? '仍是中文（不可强制英文）' : '变为英文（可用环境变量固定）'}`,
      { zh: clean(zh.stderr, 200), en: clean(en.stderr, 200) });
  });

  // ---- A-8 merge -d ----
  await step('A-8', 'merge -d 的输出格式', async () => {
    const m1 = path.join(ROOT, 'm1.kdbx');
    const m2 = path.join(ROOT, 'm2.kdbx');
    await seed(m1, 'g', 'a');
    fs.copyFileSync(m1, m2);
    await run(['add', '-u', 'a2', '-p', m1, 'g/a2'], { stdin: [PW, PW2] });
    await run(['add', '-u', 'b1', '-p', m2, 'g/b1'], { stdin: [PW, PW2] });
    const dry = await run(['merge', '-d', '-s', m1, m2], { stdin: [PW] });
    const same = await run(['merge', '-d', '-s', m1, m1], { stdin: [PW] });
    record('A-8', 'merge -d 的输出格式（判定"无变更"）', 'ok',
      `有差异 code=${dry.code}："${clean(dry.stdout || dry.stderr, 200)}"｜自比 code=${same.code}："${clean(same.stdout || same.stderr, 140)}"`,
      { diff: { code: dry.code, out: dry.stdout, err: dry.stderr }, same: { code: same.code, out: same.stdout, err: same.stderr } });
  });

  return writeReport();
}

// ---------- 报告 ----------

function writeReport() {
  const rows = results.map((r) => `| ${r.id} | ${r.name} | ${r.status === 'ok' ? '✅' : r.status === 'fail' ? '❌' : '⚠️'} | ${r.evidence.replace(/\|/g, '\\|')} |`);
  const md = [
    '# 附录 A 实测结果',
    '',
    `- 执行时间：${new Date().toISOString()}`,
    `- CLI：\`${CLI}\``,
    `- 临时库目录：\`${ROOT}\``,
    '- 全部使用测试假密码，报告不含任何真实凭据。',
    '',
    '## 结论表',
    '',
    '| 编号 | 项目 | 结论 | 证据 |',
    '| :--- | :--- | :--- | :--- |',
    ...rows,
    '',
    '## 原始输出（截断）',
    '',
    ...results.map((r) => `### ${r.id} ${r.name}\n\n\`\`\`json\n${r.raw}\n\`\`\`\n`),
  ].join('\n');
  fs.writeFileSync(REPORT, md, 'utf8');
  console.log(`\n报告已写入：${REPORT}`);
  console.log(`临时库保留在：${ROOT}`);
}

main().catch((e) => { console.error('脚本异常：', e); process.exitCode = 1; });
