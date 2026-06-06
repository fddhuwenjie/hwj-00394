const http = require('http');
const https = require('https');
const URL = require('url').URL;
const chalk = require('chalk');
const storage = require('./storage');
const { printRequestSummary } = require('./monitor');

function sendRequest(record) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(record.url);
    } catch (e) {
      return reject(new Error(`无效URL: ${record.url}`));
    }

    const isHttps = parsedUrl.protocol === 'https:';
    const lib = isHttps ? https : http;
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: record.method,
      headers: record.requestHeaders || {}
    };

    delete options.headers['host'];
    delete options.headers['content-length'];
    delete options.headers['connection'];

    const startTime = Date.now();
    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const duration = Date.now() - startTime;
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf-8'),
          duration
        });
      });
    });

    req.on('error', reject);
    req.setTimeout(30000, () => {
      req.destroy(new Error('请求超时'));
    });

    if (record.requestBody) {
      req.write(record.requestBody);
    }
    req.end();
  });
}

async function replaySingle(id, overrides = {}) {
  const record = storage.getRequestById(id);
  if (!record) {
    console.log(chalk.red(`未找到请求记录: ${id}`));
    return;
  }

  const toReplay = JSON.parse(JSON.stringify(record));
  if (overrides.headers) {
    toReplay.requestHeaders = { ...toReplay.requestHeaders, ...overrides.headers };
  }
  if (overrides.body !== undefined) {
    toReplay.requestBody = overrides.body;
  }

  console.log(chalk.blue(`\n正在重放请求: ${toReplay.method} ${toReplay.url}`));
  try {
    const result = await sendRequest(toReplay);
    const tempRecord = { ...toReplay, statusCode: result.statusCode, duration: result.duration };
    printRequestSummary(tempRecord);
    console.log(chalk.gray(`响应体长度: ${result.body.length} 字节`));
    if (result.body.length > 0 && result.body.length < 500) {
      console.log(chalk.gray('响应体预览:'));
      console.log(result.body);
    }
  } catch (err) {
    console.log(chalk.red(`重放失败: ${err.message}`));
  }
}

async function replayBatch(filter, concurrency = 5) {
  const requests = storage.filterRequests(filter);
  if (requests.length === 0) {
    console.log(chalk.yellow('没有匹配的请求可重放'));
    return;
  }

  console.log(chalk.blue(`\n开始批量重放 ${requests.length} 个请求，并发数: ${concurrency}`));
  console.log(chalk.gray('========================================'));

  const results = { success: 0, failed: 0, totalDuration: 0 };
  let index = 0;

  async function worker() {
    while (index < requests.length) {
      const currentIndex = index++;
      const req = requests[currentIndex];
      try {
        const result = await sendRequest(req);
        results.success++;
        results.totalDuration += result.duration;
        const tempRecord = { ...req, statusCode: result.statusCode, duration: result.duration };
        printRequestSummary(tempRecord);
      } catch (err) {
        results.failed++;
        console.log(chalk.red(`[${currentIndex + 1}] ${req.method} ${req.url} 失败: ${err.message}`));
      }
    }
  }

  const workers = [];
  for (let i = 0; i < Math.min(concurrency, requests.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  console.log(chalk.gray('========================================'));
  console.log(chalk.green(`成功: ${results.success}`), chalk.red(`失败: ${results.failed}`));
  if (results.success > 0) {
    console.log(chalk.cyan(`平均耗时: ${Math.round(results.totalDuration / results.success)}ms`));
  }
}

function requestToCurl(record) {
  let cmd = `curl -X ${record.method}`;
  const headers = record.requestHeaders || {};
  for (const [key, value] of Object.entries(headers)) {
    if (['host', 'content-length', 'connection'].includes(key.toLowerCase())) continue;
    cmd += ` -H "${key}: ${String(value).replace(/"/g, '\\"')}"`;
  }
  if (record.requestBody) {
    const bodyStr = String(record.requestBody).replace(/'/g, "'\\''");
    cmd += ` --data '${bodyStr}'`;
  }
  cmd += ` "${record.url}"`;
  return cmd;
}

module.exports = {
  replaySingle,
  replayBatch,
  sendRequest,
  requestToCurl
};
