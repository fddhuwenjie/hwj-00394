const fs = require('fs');
const path = require('path');
const chalk = require('chalk');
const storage = require('./storage');
const { sendRequest } = require('./replay');
const { printRequestSummary } = require('./monitor');

const SESSIONS_DIR = path.join(storage.DATA_DIR, 'sessions');
const STATE_FILE = path.join(storage.DATA_DIR, 'record-state.json');

function ensureSessionsDir() {
  if (!fs.existsSync(SESSIONS_DIR)) {
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  }
}

function getSessionFile(name) {
  return path.join(SESSIONS_DIR, `${name}.json`);
}

function loadSessions() {
  ensureSessionsDir();
  const files = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.json'));
  const sessions = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, file), 'utf-8'));
      sessions.push({
        name: file.replace('.json', ''),
        ...data.meta,
        requestCount: data.requests.length
      });
    } catch (e) {
      console.warn(chalk.yellow(`无法加载session文件: ${file}`));
    }
  }
  return sessions.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function loadRecordingState() {
  if (!fs.existsSync(STATE_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
  } catch {
    return null;
  }
}

function saveRecordingState(state) {
  storage.ensureDataDir && storage.ensureDataDir();
  if (!fs.existsSync(storage.DATA_DIR)) {
    fs.mkdirSync(storage.DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

function clearRecordingState() {
  if (fs.existsSync(STATE_FILE)) {
    fs.unlinkSync(STATE_FILE);
  }
}

function startRecording(name) {
  const existing = loadRecordingState();
  if (existing) {
    console.log(chalk.yellow(`已有录制进行中: ${existing.name}，请先使用 stop-record 结束`));
    return;
  }
  const sessionName = name || `session_${Date.now()}`;
  const state = {
    name: sessionName,
    startTime: Date.now(),
    startRequestCount: storage.loadRequests().length
  };
  saveRecordingState(state);
  console.log(chalk.green(`✅ 开始录制 Session: ${chalk.bold(sessionName)}`));
  console.log(chalk.gray('所有后续请求将被记录，使用 stop-record 结束录制'));
}

function stopRecording(name) {
  const state = loadRecordingState();
  if (!state) {
    console.log(chalk.yellow('当前没有进行中的录制'));
    return;
  }
  const allRequests = storage.loadRequests();
  const recorded = allRequests.slice(state.startRequestCount);
  ensureSessionsDir();

  const sessionName = name || state.name;
  const finalName = resolveSessionName(sessionName);

  const sessionData = {
    meta: {
      name: finalName,
      originalName: state.name,
      createdAt: Date.now(),
      startTime: state.startTime,
      endTime: Date.now(),
      duration: Date.now() - state.startTime
    },
    requests: recorded.map((r, idx) => ({
      index: idx,
      relativeTime: r.timestamp - state.startTime,
      ...r
    }))
  };

  fs.writeFileSync(getSessionFile(finalName), JSON.stringify(sessionData, null, 2), 'utf-8');
  clearRecordingState();
  console.log(chalk.green(`✅ 录制完成: ${chalk.bold(finalName)}`));
  console.log(chalk.cyan(`  共录制 ${recorded.length} 个请求`));
  console.log(chalk.cyan(`  总时长: ${(sessionData.meta.duration / 1000).toFixed(1)}s`));
}

function resolveSessionName(desiredName) {
  let name = desiredName;
  let counter = 1;
  while (fs.existsSync(getSessionFile(name))) {
    name = `${desiredName}_${counter++}`;
  }
  return name;
}

function listSessions() {
  const sessions = loadSessions();
  if (sessions.length === 0) {
    console.log(chalk.yellow('暂无 Session 记录'));
    return;
  }
  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('           Session 列表'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.white('名称'.padEnd(25) + '请求数'.padStart(8) + '时长'.padStart(10) + '创建时间'.padStart(25)));
  console.log(chalk.gray('-'.repeat(70)));
  for (const s of sessions) {
    const dur = s.duration ? `${(s.duration / 1000).toFixed(1)}s` : '-';
    const time = s.createdAt ? new Date(s.createdAt).toLocaleString() : '-';
    console.log(
      chalk.cyan(s.name.padEnd(25)) +
      String(s.requestCount).padStart(8) +
      dur.padStart(10) +
      chalk.gray(time.padStart(25))
    );
  }
  console.log();
}

function deleteSession(name) {
  const file = getSessionFile(name);
  if (!fs.existsSync(file)) {
    console.log(chalk.red(`Session 不存在: ${name}`));
    return;
  }
  fs.unlinkSync(file);
  console.log(chalk.green(`✅ 已删除 Session: ${name}`));
}

function renameSession(oldName, newName) {
  const oldFile = getSessionFile(oldName);
  if (!fs.existsSync(oldFile)) {
    console.log(chalk.red(`Session 不存在: ${oldName}`));
    return;
  }
  const newFile = getSessionFile(newName);
  if (fs.existsSync(newFile)) {
    console.log(chalk.red(`Session 名称已存在: ${newName}`));
    return;
  }
  try {
    const data = JSON.parse(fs.readFileSync(oldFile, 'utf-8'));
    data.meta.name = newName;
    fs.writeFileSync(newFile, JSON.stringify(data, null, 2), 'utf-8');
    fs.unlinkSync(oldFile);
    console.log(chalk.green(`✅ 已重命名: ${oldName} → ${newName}`));
  } catch (e) {
    console.log(chalk.red(`重命名失败: ${e.message}`));
  }
}

function exportSession(name, outputPath) {
  const file = getSessionFile(name);
  if (!fs.existsSync(file)) {
    console.log(chalk.red(`Session 不存在: ${name}`));
    return;
  }
  const outPath = outputPath || `${name}_export.json`;
  fs.copyFileSync(file, outPath);
  console.log(chalk.green(`✅ 已导出 Session 到: ${outPath}`));
}

function loadSession(name) {
  const file = getSessionFile(name);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (e) {
    console.log(chalk.red(`加载 Session 失败: ${e.message}`));
    return null;
  }
}

async function playSession(name, options = {}) {
  const session = loadSession(name);
  if (!session) {
    console.log(chalk.red(`Session 不存在: ${name}`));
    return;
  }
  const requests = session.requests;
  if (requests.length === 0) {
    console.log(chalk.yellow('Session 中没有请求'));
    return;
  }

  const speed = options.speed ? parseFloat(options.speed) : 1.0;
  const keepTiming = options.keepTiming !== false && speed > 0;

  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue(`       回放 Session: ${name}`));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.cyan(`  请求数: ${requests.length}`));
  console.log(chalk.cyan(`  回放速度: ${speed}x`));
  console.log(chalk.cyan(`  保留时间间隔: ${keepTiming ? '是' : '否'}`));
  if (options.header) console.log(chalk.cyan(`  附加请求头: ${options.header.length} 个`));
  console.log();

  let overrides = {};
  if (options.header && options.header.length > 0) {
    overrides.headers = {};
    for (const h of options.header) {
      const idx = h.indexOf(':');
      if (idx > 0) {
        const key = h.slice(0, idx).trim();
        const value = h.slice(idx + 1).trim();
        overrides.headers[key] = value;
      }
    }
  }

  const results = { success: 0, failed: 0, totalDuration: 0 };
  const overallStart = Date.now();

  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    if (keepTiming && i > 0) {
      const gap = Math.max(0, (req.relativeTime - requests[i - 1].relativeTime) / speed);
      if (gap > 0) {
        await new Promise(r => setTimeout(r, gap));
      }
    }

    const toReplay = JSON.parse(JSON.stringify(req));
    if (overrides.headers) {
      toReplay.requestHeaders = { ...toReplay.requestHeaders, ...overrides.headers };
    }

    process.stdout.write(chalk.gray(`[${i + 1}/${requests.length}] `));
    try {
      const result = await sendRequest(toReplay);
      results.success++;
      results.totalDuration += result.duration;
      const tempRecord = { ...toReplay, statusCode: result.statusCode, duration: result.duration };
      printRequestSummary(tempRecord);
    } catch (err) {
      results.failed++;
      console.log(chalk.red(`${toReplay.method} ${toReplay.url} 失败: ${err.message}`));
    }
  }

  const wallTime = Date.now() - overallStart;
  console.log(chalk.gray('\n========================================'));
  console.log(chalk.green(`成功: ${results.success}`), chalk.red(`失败: ${results.failed}`));
  console.log(chalk.cyan(`总耗时: ${wallTime}ms (实际墙钟时间)`));
  if (results.success > 0) {
    console.log(chalk.cyan(`平均响应: ${Math.round(results.totalDuration / results.success)}ms`));
  }
  console.log();
}

function describeSession(name) {
  const session = loadSession(name);
  if (!session) {
    console.log(chalk.red(`Session 不存在: ${name}`));
    return;
  }
  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue(`       Session 详情: ${name}`));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.cyan(`  名称: ${session.meta.name}`));
  console.log(chalk.cyan(`  创建时间: ${session.meta.createdAt ? new Date(session.meta.createdAt).toLocaleString() : '-'}`));
  console.log(chalk.cyan(`  录制时长: ${session.meta.duration ? (session.meta.duration / 1000).toFixed(1) + 's' : '-'}`));
  console.log(chalk.cyan(`  请求数: ${session.requests.length}`));
  console.log();
  console.log(chalk.bold.yellow('【请求序列】'));
  console.log(chalk.gray('-'.repeat(100)));
  session.requests.forEach((r, i) => {
    const t = `+${(r.relativeTime / 1000).toFixed(2)}s`;
    const url = r.url.length > 70 ? r.url.substring(0, 67) + '...' : r.url;
    console.log(
      chalk.gray(String(i + 1).padStart(3) + '.') +
      chalk.magenta(t.padStart(9)) +
      ' ' +
      chalk.cyan(r.method.padEnd(6)) +
      ' ' +
      url +
      ' ' +
      chalk.white(`[${r.statusCode}]`)
    );
  });
  console.log();
}

module.exports = {
  startRecording,
  stopRecording,
  listSessions,
  deleteSession,
  renameSession,
  exportSession,
  playSession,
  describeSession,
  loadSession,
  loadRecordingState
};
