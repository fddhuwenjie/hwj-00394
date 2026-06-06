const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const readline = require('readline');
const storage = require('./storage');

const BREAKPOINTS_FILE = path.join(storage.DATA_DIR, 'breakpoints.json');

function ensureDataDir() {
  if (!fs.existsSync(storage.DATA_DIR)) {
    fs.mkdirSync(storage.DATA_DIR, { recursive: true });
  }
}

function loadBreakpoints() {
  ensureDataDir();
  if (!fs.existsSync(BREAKPOINTS_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(BREAKPOINTS_FILE, 'utf-8'));
  } catch {
    return [];
  }
}

function saveBreakpoints(breakpoints) {
  ensureDataDir();
  fs.writeFileSync(BREAKPOINTS_FILE, JSON.stringify(breakpoints, null, 2), 'utf-8');
}

function matchBreakpoint(breakpoints, url, method) {
  for (const bp of breakpoints) {
    if (!bp.enabled) continue;
    if (bp.method && bp.method.toUpperCase() !== method.toUpperCase()) continue;
    let matched = false;
    const pattern = bp.urlPattern;
    if (pattern instanceof RegExp) {
      matched = pattern.test(url);
    } else if (typeof pattern === 'string') {
      if (pattern.startsWith('regex:')) {
        try {
          matched = new RegExp(pattern.slice(6), 'i').test(url);
        } catch { matched = false; }
      } else {
        matched = url.includes(pattern) || pattern === '*';
      }
    }
    if (matched) return bp;
  }
  return null;
}

function serializeBreakpoint(bp) {
  return {
    ...bp,
    urlPattern: bp.urlPattern instanceof RegExp ? 'regex:' + bp.urlPattern.source : bp.urlPattern
  };
}

function deserializeBreakpoint(bp) {
  const result = { ...bp };
  if (typeof result.urlPattern === 'string' && result.urlPattern.startsWith('regex:')) {
    try {
      result.urlPattern = new RegExp(result.urlPattern.slice(6), 'i');
    } catch {
      result.urlPattern = '*';
    }
  }
  return result;
}

function addBreakpoint(options) {
  const breakpoints = loadBreakpoints();
  const bp = {
    id: 'bp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
    name: options.name || `Breakpoint ${breakpoints.length + 1}`,
    urlPattern: options.urlPattern || '*',
    method: options.method || null,
    enabled: true,
    action: options.action || 'interactive',
    customResponse: options.customResponse || null,
    createdAt: Date.now()
  };
  breakpoints.push(bp);
  saveBreakpoints(breakpoints.map(serializeBreakpoint));
  console.log(chalk.green(`✅ 已添加断点: ${bp.name}`));
  console.log(chalk.gray(`  ID: ${bp.id}`));
  console.log(chalk.gray(`  URL: ${bp.urlPattern instanceof RegExp ? 'regex:' + bp.urlPattern.source : bp.urlPattern}`));
  if (bp.method) console.log(chalk.gray(`  Method: ${bp.method}`));
  console.log(chalk.gray(`  Action: ${bp.action}`));
}

function removeBreakpoint(id) {
  const breakpoints = loadBreakpoints();
  const idx = breakpoints.findIndex(b => b.id === id);
  if (idx < 0) {
    console.log(chalk.red(`断点不存在: ${id}`));
    return;
  }
  const removed = breakpoints.splice(idx, 1)[0];
  saveBreakpoints(breakpoints);
  console.log(chalk.green(`✅ 已删除断点: ${removed.name}`));
}

function toggleBreakpoint(id, enabled) {
  const breakpoints = loadBreakpoints();
  const bp = breakpoints.find(b => b.id === id);
  if (!bp) {
    console.log(chalk.red(`断点不存在: ${id}`));
    return;
  }
  bp.enabled = enabled;
  saveBreakpoints(breakpoints);
  console.log(chalk.green(`✅ 断点 ${bp.name} 已${enabled ? '启用' : '禁用'}`));
}

function listBreakpoints() {
  const breakpoints = loadBreakpoints();
  if (breakpoints.length === 0) {
    console.log(chalk.yellow('暂无断点'));
    return;
  }
  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('           断点列表'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.white('状态'.padStart(4) + '  ' + 'ID'.padEnd(22) + '名称'.padEnd(20) + '方法'.padEnd(8) + 'URL 模式'));
  console.log(chalk.gray('-'.repeat(90)));
  for (const bp of breakpoints) {
    const status = bp.enabled ? chalk.green('[✓]') : chalk.red('[✗]');
    const method = bp.method || 'ALL';
    const url = bp.urlPattern;
    console.log(
      status + '  ' +
      chalk.cyan(bp.id.padEnd(22)) +
      bp.name.padEnd(20) +
      chalk.magenta(method.padEnd(8)) +
      url
    );
  }
  console.log();
}

function createRL() {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
}

function ask(rl, question) {
  return new Promise(resolve => rl.question(question, resolve));
}

async function interactiveBreakpoint(requestData) {
  console.log(chalk.bold.red('\n'));
  console.log(chalk.bold.red('════════════════════════════════════════════'));
  console.log(chalk.bold.red('           ⚠️  命中断点 - 进入交互模式'));
  console.log(chalk.bold.red('════════════════════════════════════════════\n'));
  console.log(chalk.cyan(`${requestData.method} ${requestData.url}\n`));

  const rl = createRL();
  let headers = { ...requestData.headers };
  let body = requestData.body;

  while (true) {
    console.log(chalk.bold.yellow('\n可用命令:'));
    console.log(chalk.white('  1) view          - 查看当前请求 (头+体)'));
    console.log(chalk.white('  2) edit-header   - 修改请求头'));
    console.log(chalk.white('  3) edit-body     - 修改请求体'));
    console.log(chalk.white('  4) forward       - 放行请求（转发到真实服务器）'));
    console.log(chalk.white('  5) respond       - 返回自定义响应（不转发）'));
    console.log(chalk.white('  6) drop          - 丢弃请求（无响应）'));
    console.log(chalk.white('  q) quit          - 退出（默认放行）\n'));

    const choice = (await ask(rl, chalk.bold('请选择操作 [1-6/q]: '))).trim().toLowerCase();

    if (choice === '1' || choice === 'view') {
      console.log(chalk.bold('\n--- 请求头 ---'));
      for (const [k, v] of Object.entries(headers)) {
        console.log(chalk.gray(`  ${k}: `) + chalk.white(v));
      }
      console.log(chalk.bold('\n--- 请求体 ---'));
      console.log(body || chalk.gray('(空)'));

    } else if (choice === '2' || choice === 'edit-header') {
      const action = (await ask(rl, chalk.bold('操作 (a=add, m=modify, d=delete): '))).trim().toLowerCase();
      if (action === 'a' || action === 'm') {
        const key = await ask(rl, 'Header Key: ');
        const value = await ask(rl, 'Header Value: ');
        headers[key.trim()] = value.trim();
        console.log(chalk.green('已更新'));
      } else if (action === 'd') {
        const key = await ask(rl, '要删除的 Header Key: ');
        delete headers[key.trim()];
        console.log(chalk.green('已删除'));
      }

    } else if (choice === '3' || choice === 'edit-body') {
      console.log(chalk.gray('当前 Body:'));
      console.log(body || '(空)');
      const newBody = await ask(rl, '新 Body (多行请直接粘贴，空行结束):\n');
      let lines = [newBody];
      while (true) {
        const line = await ask(rl, '');
        if (line === '') break;
        lines.push(line);
      }
      body = lines.join('\n');
      console.log(chalk.green('已更新 Body'));

    } else if (choice === '4' || choice === 'forward') {
      rl.close();
      console.log(chalk.green('\n▶ 放行请求\n'));
      return { action: 'forward', headers, body };

    } else if (choice === '5' || choice === 'respond') {
      const status = parseInt(await ask(rl, '响应状态码 (默认 200): ') || '200');
      const contentType = await ask(rl, 'Content-Type (默认 application/json): ') || 'application/json';
      console.log(chalk.gray('输入响应体，空行结束:'));
      const firstLine = await ask(rl, '');
      let respLines = [firstLine];
      while (true) {
        const line = await ask(rl, '');
        if (line === '') break;
        respLines.push(line);
      }
      const respBody = respLines.join('\n');
      rl.close();
      console.log(chalk.green(`\n✓ 返回自定义响应 ${status}\n`));
      return {
        action: 'respond',
        response: {
          statusCode: status,
          headers: { 'content-type': contentType },
          body: respBody
        }
      };

    } else if (choice === '6' || choice === 'drop') {
      const confirm = await ask(rl, chalk.red('确认丢弃请求? (y/N): '));
      if (confirm.toLowerCase() === 'y') {
        rl.close();
        console.log(chalk.red('\n✗ 请求已丢弃\n'));
        return { action: 'drop' };
      }

    } else if (choice === 'q' || choice === 'quit' || choice === '') {
      rl.close();
      console.log(chalk.green('\n▶ 默认放行\n'));
      return { action: 'forward', headers, body };
    }
  }
}

function getRuntimeBreakpoints() {
  return loadBreakpoints().map(deserializeBreakpoint);
}

module.exports = {
  addBreakpoint,
  removeBreakpoint,
  toggleBreakpoint,
  listBreakpoints,
  loadBreakpoints,
  matchBreakpoint,
  interactiveBreakpoint,
  getRuntimeBreakpoints,
  deserializeBreakpoint
};
