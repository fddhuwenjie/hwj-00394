const chalk = require('chalk');
const storage = require('./storage');

function tryParseJSON(str) {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function formatValue(v, indent = 0) {
  const prefix = '  '.repeat(indent);
  if (v === null) return prefix + 'null';
  if (typeof v === 'object') {
    if (Array.isArray(v)) {
      if (v.length === 0) return prefix + '[]';
      const items = v.map(item => formatValue(item, indent + 1)).join(',\n');
      return `${prefix}[\n${items}\n${prefix}]`;
    }
    const keys = Object.keys(v);
    if (keys.length === 0) return prefix + '{}';
    const entries = keys.map(k => `${prefix}  "${k}": ${formatValue(v[k], indent + 2).trimStart()}`).join(',\n');
    return `${prefix}{\n${entries}\n${prefix}}`;
  }
  if (typeof v === 'string') return prefix + JSON.stringify(v);
  return prefix + String(v);
}

function diffHeaders(h1, h2) {
  const allKeys = new Set([...Object.keys(h1 || {}), ...Object.keys(h2 || {})]);
  const changes = [];
  for (const key of allKeys) {
    const v1 = h1 ? h1[key] : undefined;
    const v2 = h2 ? h2[key] : undefined;
    if (v1 === undefined && v2 !== undefined) {
      changes.push({ type: 'add', key, value: v2 });
    } else if (v1 !== undefined && v2 === undefined) {
      changes.push({ type: 'remove', key, value: v1 });
    } else if (String(v1) !== String(v2)) {
      changes.push({ type: 'change', key, oldValue: v1, newValue: v2 });
    }
  }
  return changes;
}

function printHeaderDiff(changes, title) {
  if (changes.length === 0) {
    console.log(chalk.gray(`  ${title}: (无差异)`));
    return;
  }
  console.log(chalk.bold(`  ${title}:`));
  for (const c of changes) {
    if (c.type === 'add') {
      console.log(chalk.green(`    + ${c.key}: ${c.value}`));
    } else if (c.type === 'remove') {
      console.log(chalk.red(`    - ${c.key}: ${c.value}`));
    } else {
      console.log(chalk.red(`    ~ ${c.key}: ${c.oldValue}`));
      console.log(chalk.green(`      ${' '.repeat(c.key.length)}  ${c.newValue}`));
    }
  }
}

function diffURL(u1, u2) {
  try {
    const url1 = new URL(u1);
    const url2 = new URL(u2);
    const changes = [];
    if (url1.protocol !== url2.protocol) changes.push({ part: 'protocol', old: url1.protocol, new: url2.protocol });
    if (url1.host !== url2.host) changes.push({ part: 'host', old: url1.host, new: url2.host });
    if (url1.pathname !== url2.pathname) changes.push({ part: 'pathname', old: url1.pathname, new: url2.pathname });
    const q1 = Object.fromEntries(url1.searchParams.entries());
    const q2 = Object.fromEntries(url2.searchParams.entries());
    const qChanges = diffHeaders(q1, q2);
    if (qChanges.length > 0) changes.push({ part: 'query', changes: qChanges });
    return changes;
  } catch {
    return [{ part: 'full', old: u1, new: u2 }];
  }
}

function printURLDiff(changes) {
  if (changes.length === 0) {
    console.log(chalk.gray(`  URL: (无差异)`));
    return;
  }
  console.log(chalk.bold(`  URL:`));
  for (const c of changes) {
    if (c.part === 'query') {
      console.log(chalk.cyan('    query params:'));
      for (const qc of c.changes) {
        if (qc.type === 'add') console.log(chalk.green(`      + ${qc.key}=${qc.value}`));
        else if (qc.type === 'remove') console.log(chalk.red(`      - ${qc.key}=${qc.value}`));
        else console.log(chalk.red(`      ~ ${qc.key}=${qc.oldValue}`) + chalk.green(` → ${qc.newValue}`));
      }
    } else if (c.part === 'full') {
      console.log(chalk.red(`    - ${c.old}`));
      console.log(chalk.green(`    + ${c.new}`));
    } else {
      console.log(chalk.red(`    - ${c.part}: ${c.old}`));
      console.log(chalk.green(`    + ${c.part}: ${c.new}`));
    }
  }
}

function flattenObject(obj, prefix = '') {
  const result = {};
  if (obj === null || typeof obj !== 'object') {
    result[prefix || '.'] = obj;
    return result;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => {
      Object.assign(result, flattenObject(item, prefix ? `${prefix}[${i}]` : `[${i}]`));
    });
    return result;
  }
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object') {
      Object.assign(result, flattenObject(value, path));
    } else {
      result[path] = value;
    }
  }
  return result;
}

function diffBody(b1, b2) {
  const j1 = tryParseJSON(b1);
  const j2 = tryParseJSON(b2);
  if (j1 === null || j2 === null) {
    if (b1 === b2) return { type: 'text', changes: [] };
    return { type: 'text', changes: [{ type: 'change', old: b1, new: b2 }] };
  }
  const flat1 = flattenObject(j1);
  const flat2 = flattenObject(j2);
  const allKeys = new Set([...Object.keys(flat1), ...Object.keys(flat2)]);
  const changes = [];
  for (const key of allKeys) {
    const v1 = flat1[key];
    const v2 = flat2[key];
    if (!(key in flat1)) {
      changes.push({ type: 'add', path: key, value: v2 });
    } else if (!(key in flat2)) {
      changes.push({ type: 'remove', path: key, value: v1 });
    } else if (JSON.stringify(v1) !== JSON.stringify(v2)) {
      changes.push({ type: 'change', path: key, oldValue: v1, newValue: v2 });
    }
  }
  return { type: 'json', changes };
}

function printBodyDiff(diffResult, title) {
  console.log(chalk.bold(`  ${title}:`));
  if (diffResult.type === 'text') {
    if (diffResult.changes.length === 0) {
      console.log(chalk.gray('    (无差异)'));
    } else {
      for (const c of diffResult.changes) {
        const oldLines = (c.old || '').split('\n');
        const newLines = (c.new || '').split('\n');
        oldLines.forEach(l => console.log(chalk.red(`    - ${l}`)));
        newLines.forEach(l => console.log(chalk.green(`    + ${l}`)));
      }
    }
    return;
  }
  if (diffResult.changes.length === 0) {
    console.log(chalk.gray('    (无差异)'));
    return;
  }
  for (const c of diffResult.changes) {
    if (c.type === 'add') {
      console.log(chalk.green(`    + ${c.path} = ${JSON.stringify(c.value)}`));
    } else if (c.type === 'remove') {
      console.log(chalk.red(`    - ${c.path} = ${JSON.stringify(c.value)}`));
    } else {
      console.log(chalk.red(`    ~ ${c.path} = ${JSON.stringify(c.oldValue)}`));
      console.log(chalk.green(`      ${' '.repeat(c.path.length)}   ${JSON.stringify(c.newValue)}`));
    }
  }
}

function printRequestMeta(r1, r2) {
  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('         请求对比 (Unified Diff)'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.red(`--- 请求A: ${r1.id}`) + chalk.gray(` [${new Date(r1.timestamp).toLocaleString()}]`));
  console.log(chalk.green(`+++ 请求B: ${r2.id}`) + chalk.gray(` [${new Date(r2.timestamp).toLocaleString()}]`));
  console.log();
  if (r1.method !== r2.method) {
    console.log(chalk.bold('  Method:'));
    console.log(chalk.red(`    - ${r1.method}`));
    console.log(chalk.green(`    + ${r2.method}`));
  } else {
    console.log(chalk.gray(`  Method: ${r1.method} (相同)`));
  }
  if (r1.statusCode !== r2.statusCode) {
    console.log(chalk.bold('  Status:'));
    console.log(chalk.red(`    - ${r1.statusCode}`));
    console.log(chalk.green(`    + ${r2.statusCode}`));
  } else {
    console.log(chalk.gray(`  Status: ${r1.statusCode} (相同)`));
  }
}

function diffRequests(id1, id2, options = {}) {
  const r1 = storage.getRequestById(id1);
  const r2 = storage.getRequestById(id2);
  if (!r1 || !r2) {
    console.log(chalk.red(`找不到请求记录: ${!r1 ? id1 : ''} ${!r2 ? id2 : ''}`));
    return;
  }

  const scope = options.scope || 'all';
  printRequestMeta(r1, r2);

  if (scope === 'all' || scope === 'request') {
    console.log(chalk.bold.yellow('\n【请求维度差异】'));
    console.log(chalk.gray('-'.repeat(60)));
    printURLDiff(diffURL(r1.url, r2.url));
    printHeaderDiff(diffHeaders(r1.requestHeaders, r2.requestHeaders), 'Request Headers');
    printBodyDiff(diffBody(r1.requestBody, r2.requestBody), 'Request Body');
  }

  if (scope === 'all' || scope === 'response') {
    console.log(chalk.bold.yellow('\n【响应维度差异】'));
    console.log(chalk.gray('-'.repeat(60)));
    printHeaderDiff(diffHeaders(r1.responseHeaders, r2.responseHeaders), 'Response Headers');
    printBodyDiff(diffBody(r1.responseBody, r2.responseBody), 'Response Body');
    if (r1.duration !== r2.duration) {
      console.log(chalk.bold('  Duration:'));
      const diff = r2.duration - r1.duration;
      const sign = diff > 0 ? '+' : '';
      console.log(chalk.red(`    - ${r1.duration}ms`));
      console.log(chalk.green(`    + ${r2.duration}ms (${sign}${diff}ms)`));
    }
  }
  console.log();
}

function listSameInterface(urlPattern, options = {}) {
  const filter = {};
  if (options.domain) filter.domain = options.domain;
  if (options.method) filter.method = options.method;
  const requests = storage.filterRequests(filter);
  let matched = requests;
  if (urlPattern) {
    const regex = new RegExp(urlPattern, 'i');
    matched = requests.filter(r => regex.test(r.url));
  }
  if (matched.length < 2) {
    console.log(chalk.yellow(`匹配的请求不足 2 条（当前 ${matched.length} 条），无法对比`));
    return;
  }
  const grouped = {};
  for (const r of matched) {
    try {
      const u = new URL(r.url);
      const key = `${r.method} ${u.pathname}`;
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(r);
    } catch {}
  }
  console.log(chalk.bold.blue('\n可对比的相同接口调用：\n'));
  for (const [key, reqs] of Object.entries(grouped)) {
    if (reqs.length >= 2) {
      console.log(chalk.cyan(`${key} (${reqs.length}次调用)`));
      reqs.forEach((r, i) => {
        console.log(`  ${i + 1}. id=${r.id} [${new Date(r.timestamp).toLocaleString()}] status=${r.statusCode} duration=${r.duration}ms`);
      });
      console.log();
    }
  }
}

module.exports = {
  diffRequests,
  listSameInterface,
  diffHeaders,
  diffBody,
  diffURL,
  flattenObject
};
