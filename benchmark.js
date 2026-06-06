const http = require('http');
const https = require('https');
const chalk = require('chalk');
const storage = require('./storage');
const { sendRequest } = require('./replay');

function percentile(sortedArr, p) {
  if (sortedArr.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sortedArr.length) - 1;
  return sortedArr[Math.max(0, Math.min(idx, sortedArr.length - 1))];
}

function buildHistogram(latencies, bucketCount = 10) {
  if (latencies.length === 0) return [];
  const min = Math.min(...latencies);
  const max = Math.max(...latencies);
  if (min === max) {
    return [{ label: `${min}ms`, min, max: max + 1, count: latencies.length }];
  }
  const bucketSize = (max - min) / bucketCount;
  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    buckets.push({
      label: `${Math.round(min + i * bucketSize)}-${Math.round(min + (i + 1) * bucketSize)}ms`,
      min: min + i * bucketSize,
      max: min + (i + 1) * bucketSize,
      count: 0
    });
  }
  for (const l of latencies) {
    const idx = Math.min(Math.floor((l - min) / bucketSize), bucketCount - 1);
    buckets[idx].count++;
  }
  return buckets;
}

function printAsciiBar(label, value, max, width = 30) {
  const barLen = Math.round((value / max) * width);
  const bar = '█'.repeat(barLen) + '░'.repeat(width - barLen);
  return `  ${label.padEnd(15)} ${bar} ${value}`;
}

function printHistogram(buckets) {
  if (buckets.length === 0) return;
  const maxCount = Math.max(...buckets.map(b => b.count), 1);
  console.log(chalk.bold.yellow('\n  响应时间分布直方图:'));
  for (const b of buckets) {
    console.log(printAsciiBar(b.label, b.count, maxCount, 35));
  }
}

function printResultTable(result) {
  console.log(chalk.bold.yellow('\n  性能指标:'));
  console.log(chalk.gray('  ' + '-'.repeat(55)));
  const rows = [
    ['总请求数', result.totalRequests.toString()],
    ['成功', chalk.green(result.success.toString())],
    ['失败', chalk.red(result.failed.toString())],
    ['错误率', `${result.errorRate.toFixed(2)}%`],
    ['QPS', result.qps.toFixed(2).toString()],
    ['', ''],
    ['最小响应', `${result.minLatency}ms`],
    ['平均响应', `${result.avgLatency}ms`],
    ['P50 (中位数)', `${result.p50}ms`],
    ['P95', `${result.p95}ms`],
    ['P99', `${result.p99}ms`],
    ['最大响应', `${result.maxLatency}ms`]
  ];
  for (const [k, v] of rows) {
    if (k === '') {
      console.log(chalk.gray('  ' + '-'.repeat(55)));
    } else {
      console.log('  ' + k.padEnd(18) + v.padStart(20));
    }
  }
}

async function runBenchmark(idOrRecord, options = {}) {
  let record;
  if (typeof idOrRecord === 'string') {
    record = storage.getRequestById(idOrRecord);
    if (!record) {
      console.log(chalk.red(`找不到请求记录: ${idOrRecord}`));
      return null;
    }
  } else {
    record = idOrRecord;
  }

  const concurrency = parseInt(options.concurrency || '1');
  const totalRequests = parseInt(options.total || '10');

  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('         性能基准测试 (Benchmark)'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.cyan(`  目标: ${record.method} ${record.url}`));
  console.log(chalk.cyan(`  总请求数: ${totalRequests}`));
  console.log(chalk.cyan(`  并发数: ${concurrency}`));
  console.log();

  if (options.header && options.header.length > 0) {
    for (const h of options.header) {
      const idx = h.indexOf(':');
      if (idx > 0) {
        const key = h.slice(0, idx).trim();
        const value = h.slice(idx + 1).trim();
        record.requestHeaders = { ...record.requestHeaders, [key]: value };
      }
    }
  }
  if (options.body !== undefined) {
    record.requestBody = options.body;
  }

  const latencies = [];
  const statusCodes = {};
  let success = 0;
  let failed = 0;
  let completed = 0;
  let index = 0;

  const startTime = Date.now();

  async function worker() {
    while (index < totalRequests) {
      const current = index++;
      try {
        const result = await sendRequest(record);
        latencies.push(result.duration);
        statusCodes[result.statusCode] = (statusCodes[result.statusCode] || 0) + 1;
        if (result.statusCode >= 400) failed++;
        else success++;
      } catch (err) {
        failed++;
        statusCodes['ERROR'] = (statusCodes['ERROR'] || 0) + 1;
      }
      completed++;
      if (options.verbose || totalRequests <= 50) {
        const pct = ((completed / totalRequests) * 100).toFixed(0);
        process.stdout.write(`\r  ${chalk.gray('进度:')} ${completed}/${totalRequests} (${pct}%)  `);
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, totalRequests); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  process.stdout.write('\n');

  const totalTime = Date.now() - startTime;
  latencies.sort((a, b) => a - b);

  const result = {
    totalRequests,
    concurrency,
    success,
    failed,
    errorRate: totalRequests > 0 ? (failed / totalRequests) * 100 : 0,
    qps: totalTime > 0 ? (totalRequests / (totalTime / 1000)) : 0,
    totalTime,
    latencies,
    statusCodes,
    minLatency: latencies.length > 0 ? latencies[0] : 0,
    maxLatency: latencies.length > 0 ? latencies[latencies.length - 1] : 0,
    avgLatency: latencies.length > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99)
  };

  printResultTable(result);

  console.log(chalk.bold.yellow('\n  状态码分布:'));
  for (const [code, count] of Object.entries(statusCodes).sort()) {
    const color = parseInt(code) >= 400 || code === 'ERROR' ? chalk.red : chalk.green;
    console.log(color(`    ${code}: ${count}`));
  }

  const buckets = buildHistogram(latencies);
  printHistogram(buckets);
  console.log();
  return result;
}

function compareBenchmarks(resultA, resultB) {
  if (!resultA || !resultB) {
    console.log(chalk.red('缺少对比数据'));
    return;
  }

  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('        A/B 测试对比报告'));
  console.log(chalk.bold.blue('========================================\n'));
  console.log(chalk.cyan(`  A: 并发=${resultA.concurrency}, 请求数=${resultA.totalRequests}`));
  console.log(chalk.cyan(`  B: 并发=${resultB.concurrency}, 请求数=${resultB.totalRequests}`));
  console.log();

  const metrics = [
    ['QPS', 'qps', false],
    ['错误率 (%)', 'errorRate', true],
    ['平均响应 (ms)', 'avgLatency', true],
    ['P50 (ms)', 'p50', true],
    ['P95 (ms)', 'p95', true],
    ['P99 (ms)', 'p99', true],
    ['最小响应 (ms)', 'minLatency', true],
    ['最大响应 (ms)', 'maxLatency', true]
  ];

  console.log(chalk.white('指标'.padEnd(18) + 'A'.padStart(14) + 'B'.padStart(14) + '差异'.padStart(16)));
  console.log(chalk.gray('-'.repeat(65)));

  for (const [name, key, lowerIsBetter] of metrics) {
    const a = resultA[key];
    const b = resultB[key];
    let diff = 0;
    let pct = '0.00%';
    if (a !== 0) {
      diff = b - a;
      pct = `${((diff / a) * 100).toFixed(2)}%`;
    }
    let diffColor = chalk.white;
    const improved = lowerIsBetter ? diff < 0 : diff > 0;
    const worsened = lowerIsBetter ? diff > 0 : diff < 0;
    if (improved && diff !== 0) diffColor = chalk.green;
    else if (worsened && diff !== 0) diffColor = chalk.red;

    const diffStr = diff > 0 ? `+${diff.toFixed(2)} (${pct})` : `${diff.toFixed(2)} (${pct})`;
    const arrow = diff === 0 ? '  ' : (improved ? '↓ ' : '↑ ');
    console.log(
      name.padEnd(18) +
      a.toFixed(2).padStart(14) +
      b.toFixed(2).padStart(14) +
      diffColor(arrow + diffStr.padStart(14))
    );
  }

  console.log();
  console.log(chalk.gray('↓ = 性能提升 (B优于A)    ↑ = 性能下降 (B差于A)'));
  console.log();

  console.log(chalk.bold.yellow('\n  响应时间分布对比直方图:'));
  const bucketsA = buildHistogram(resultA.latencies, 8);
  const bucketsB = buildHistogram(resultB.latencies, 8);
  const allLabels = new Set();
  bucketsA.forEach(b => allLabels.add(b.label));
  bucketsB.forEach(b => allLabels.add(b.label));
  const maxCount = Math.max(
    ...bucketsA.map(b => b.count),
    ...bucketsB.map(b => b.count),
    1
  );
  console.log('  ' + chalk.magenta('A: █').padEnd(15) + chalk.cyan('B: ▓'));
  for (const label of Array.from(allLabels).sort()) {
    const ca = bucketsA.find(b => b.label === label)?.count || 0;
    const cb = bucketsB.find(b => b.label === label)?.count || 0;
    const barA = '█'.repeat(Math.round((ca / maxCount) * 20));
    const barB = '▓'.repeat(Math.round((cb / maxCount) * 20));
    console.log(`  ${label.padEnd(15)} ${chalk.magenta(barA.padEnd(22))}${ca}  ${chalk.cyan(barB.padEnd(22))}${cb}`);
  }
  console.log();
}

async function runABTest(idA, idB, options = {}) {
  console.log(chalk.bold.blue('\n=== 运行 A 组测试 ==='));
  const resultA = await runBenchmark(idA, { ...options, total: options.totalA || options.total || '10' });
  if (!resultA) return;
  console.log(chalk.bold.blue('\n=== 运行 B 组测试 ==='));
  const resultB = await runBenchmark(idB || idA, { ...options, total: options.totalB || options.total || '10' });
  if (!resultB) return;
  compareBenchmarks(resultA, resultB);
}

module.exports = {
  runBenchmark,
  compareBenchmarks,
  runABTest,
  percentile,
  buildHistogram
};
