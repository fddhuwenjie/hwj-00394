const chalk = require('chalk');
const storage = require('./storage');

function getType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function inferJSONSchema(obj, path = '') {
  const schema = {};
  if (obj === null || typeof obj !== 'object') {
    schema[path || '.'] = { type: getType(obj) };
    return schema;
  }
  if (Array.isArray(obj)) {
    schema[path || '.'] = { type: 'array' };
    if (obj.length > 0) {
      const itemSchema = inferJSONSchema(obj[0], path ? `${path}[0]` : '[0]');
      Object.assign(schema, itemSchema);
    }
    return schema;
  }
  schema[path || '.'] = { type: 'object' };
  for (const [key, value] of Object.entries(obj)) {
    const fullPath = path ? `${path}.${key}` : key;
    if (value !== null && typeof value === 'object') {
      Object.assign(schema, inferJSONSchema(value, fullPath));
    } else {
      schema[fullPath] = { type: getType(value) };
    }
  }
  return schema;
}

function tryParseJSON(str) {
  if (!str) return null;
  try {
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function compareSchemas(schemaA, schemaB) {
  const changes = [];
  const allPaths = new Set([...Object.keys(schemaA), ...Object.keys(schemaB)]);
  for (const path of allPaths) {
    const inA = path in schemaA;
    const inB = path in schemaB;
    if (inA && !inB) {
      changes.push({
        path,
        type: 'remove',
        severity: 'high',
        oldType: schemaA[path].type,
        message: `字段已删除: ${path} (原类型: ${schemaA[path].type})`
      });
    } else if (!inA && inB) {
      changes.push({
        path,
        type: 'add',
        severity: 'low',
        newType: schemaB[path].type,
        message: `新增字段: ${path} (类型: ${schemaB[path].type})`
      });
    } else if (schemaA[path].type !== schemaB[path].type) {
      changes.push({
        path,
        type: 'change',
        severity: 'high',
        oldType: schemaA[path].type,
        newType: schemaB[path].type,
        message: `类型变化: ${path} 从 ${schemaA[path].type} → ${schemaB[path].type}`
      });
    }
  }
  return changes;
}

function getEndpointKey(req) {
  try {
    const u = new URL(req.url);
    return `${req.method} ${u.pathname}`;
  } catch {
    return `${req.method} ${req.url}`;
  }
}

function buildEndpointSchemas(requests) {
  const endpointLatest = {};
  for (const req of requests) {
    if (req.statusCode >= 400) continue;
    const key = getEndpointKey(req);
    if (!endpointLatest[key] || req.timestamp > endpointLatest[key].timestamp) {
      endpointLatest[key] = req;
    }
  }
  const schemas = {};
  for (const [key, req] of Object.entries(endpointLatest)) {
    const json = tryParseJSON(req.responseBody);
    if (json !== null) {
      schemas[key] = {
        schema: inferJSONSchema(json),
        sampleReq: req,
        responseBody: req.responseBody
      };
    }
  }
  return schemas;
}

function getSeverityColor(severity) {
  if (severity === 'high') return chalk.red;
  if (severity === 'medium') return chalk.yellow;
  return chalk.green;
}

function getSeverityLabel(severity) {
  if (severity === 'high') return '高';
  if (severity === 'medium') return '中';
  return '低';
}

function diffAPIs(options = {}) {
  const { fromA, toA, fromB, toB, urlPattern, domain, method } = options;
  if (!fromA || !fromB) {
    console.log(chalk.red('请指定两个时间段的起始时间戳: --from-a 和 --from-b'));
    return;
  }

  const filterA = {
    domain, method,
    fromTime: fromA ? parseInt(fromA) : undefined,
    toTime: toA ? parseInt(toA) : undefined
  };
  const filterB = {
    domain, method,
    fromTime: fromB ? parseInt(fromB) : undefined,
    toTime: toB ? parseInt(toB) : undefined
  };

  let requestsA = storage.filterRequests(filterA);
  let requestsB = storage.filterRequests(filterB);

  if (urlPattern) {
    const regex = new RegExp(urlPattern, 'i');
    requestsA = requestsA.filter(r => regex.test(r.url));
    requestsB = requestsB.filter(r => regex.test(r.url));
  }

  if (requestsA.length === 0 || requestsB.length === 0) {
    console.log(chalk.yellow(`时间段A请求数: ${requestsA.length}, 时间段B请求数: ${requestsB.length}`));
    console.log(chalk.yellow('请确保两个时间段都有请求记录'));
    return;
  }

  const schemasA = buildEndpointSchemas(requestsA);
  const schemasB = buildEndpointSchemas(requestsB);

  const allEndpoints = new Set([...Object.keys(schemasA), ...Object.keys(schemasB)]);
  const allChanges = [];

  for (const endpoint of allEndpoints) {
    const inA = endpoint in schemasA;
    const inB = endpoint in schemasB;
    if (!inA) {
      allChanges.push({
        endpoint,
        severity: 'medium',
        changes: [{
          type: 'new-endpoint',
          message: `新接口: ${endpoint}（仅在时间段B存在）`
        }]
      });
      continue;
    }
    if (!inB) {
      allChanges.push({
        endpoint,
        severity: 'high',
        changes: [{
          type: 'removed-endpoint',
          message: `接口已废弃: ${endpoint}（仅在时间段A存在）`
        }]
      });
      continue;
    }
    const schemaChanges = compareSchemas(schemasA[endpoint].schema, schemasB[endpoint].schema);
    if (schemaChanges.length > 0) {
      const maxSeverity = schemaChanges.some(c => c.severity === 'high') ? 'high' :
                          schemaChanges.some(c => c.severity === 'medium') ? 'medium' : 'low';
      allChanges.push({
        endpoint,
        severity: maxSeverity,
        changes: schemaChanges
      });
    }
  }

  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('         API 变更检测报告'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.cyan(`  时间段A: ${new Date(parseInt(fromA)).toLocaleString()} ${toA ? '~ ' + new Date(parseInt(toA)).toLocaleString() : ''}`));
  console.log(chalk.cyan(`  时间段B: ${new Date(parseInt(fromB)).toLocaleString()} ${toB ? '~ ' + new Date(parseInt(toB)).toLocaleString() : ''}`));
  console.log(chalk.cyan(`  时间段A接口数: ${Object.keys(schemasA).length}`));
  console.log(chalk.cyan(`  时间段B接口数: ${Object.keys(schemasB).length}`));
  console.log();

  if (allChanges.length === 0) {
    console.log(chalk.green('✅ 未检测到 API 响应结构变化'));
    console.log();
    return;
  }

  console.log(chalk.bold.yellow(`检测到 ${allChanges.length} 个接口发生变更：\n`));
  console.log(chalk.white('严重度'.padEnd(6) + ' ' + '接口'.padEnd(40) + ' 变更数'));
  console.log(chalk.gray('-'.repeat(70)));

  const sortedChanges = allChanges.sort((a, b) => {
    const order = { high: 0, medium: 1, low: 2 };
    return order[a.severity] - order[b.severity];
  });

  for (const entry of sortedChanges) {
    const sevColor = getSeverityColor(entry.severity);
    const ep = entry.endpoint.length > 38 ? entry.endpoint.substring(0, 35) + '...' : entry.endpoint;
    console.log(
      sevColor(getSeverityLabel(entry.severity).padEnd(6)) + ' ' +
      ep.padEnd(40) + ' ' +
      String(entry.changes.length).padStart(3)
    );
  }
  console.log();

  let highCount = 0, mediumCount = 0, lowCount = 0;
  console.log(chalk.bold.yellow('【详细变更】'));
  console.log(chalk.gray('='.repeat(80)));
  for (const entry of sortedChanges) {
    if (entry.severity === 'high') highCount++;
    else if (entry.severity === 'medium') mediumCount++;
    else lowCount++;
    const sevColor = getSeverityColor(entry.severity);
    console.log();
    console.log(sevColor(`[${getSeverityLabel(entry.severity)}严重] `) + chalk.bold(entry.endpoint));
    for (const change of entry.changes) {
      const c = getSeverityColor(change.severity || 'low');
      if (change.type === 'add') {
        console.log(chalk.green(`   + ${change.message}`));
      } else if (change.type === 'remove') {
        console.log(chalk.red(`   - ${change.message}`));
      } else if (change.type === 'change') {
        console.log(chalk.yellow(`   ~ ${change.message}`));
      } else {
        console.log(`   ${change.message}`);
      }
    }
  }

  console.log();
  console.log(chalk.gray('='.repeat(80)));
  console.log(chalk.bold('变更汇总: ') +
    chalk.red(`高风险 ${highCount}`) + ' / ' +
    chalk.yellow(`中风险 ${mediumCount}`) + ' / ' +
    chalk.green(`低风险 ${lowCount}`));
  console.log();
}

module.exports = {
  diffAPIs,
  inferJSONSchema,
  compareSchemas,
  buildEndpointSchemas,
  getType
};
