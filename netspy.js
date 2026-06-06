#!/usr/bin/env node

const { Command } = require('commander');
const chalk = require('chalk');
const fs = require('fs');
const path = require('path');

const ProxyServer = require('./proxy');
const storage = require('./storage');
const monitor = require('./monitor');
const replay = require('./replay');
const stats = require('./stats');
const mock = require('./mock');
const exporter = require('./exporter');
const diff = require('./diff');
const session = require('./session');
const breakpointMod = require('./breakpoint');
const diffApi = require('./diff-api');
const benchmark = require('./benchmark');

const program = new Command();

program
  .name('netspy')
  .description('终端HTTP流量分析工具（本地代理模式）')
  .version('1.0.0');

program
  .command('monitor')
  .description('启动代理服务器并实时监控请求')
  .option('-p, --port <number>', '代理端口', '8888')
  .option('-d, --domain <pattern>', '按域名过滤 (正则)')
  .option('-P, --path <pattern>', '按路径过滤 (正则)')
  .option('-m, --method <method>', '按HTTP方法过滤 (GET/POST/...)')
  .option('-r, --rules <file>', 'Mock规则文件 (JSON)')
  .option('--history', '仅查看历史记录，不启动代理')
  .option('-n, --limit <number>', '历史记录条数', '50')
  .action(async (options) => {
    if (options.history) {
      monitor.printHistory({
        domain: options.domain,
        path: options.path,
        method: options.method
      }, parseInt(options.limit));
      return;
    }

    let mockRules = [];
    if (options.rules) {
      mockRules = mock.loadMockRules(options.rules);
      mock.printRules(mockRules);
    }

    const proxy = new ProxyServer({
      port: parseInt(options.port),
      mockRules
    });

    proxy.start();

    monitor.startMonitor(proxy, {
      domain: options.domain,
      path: options.path,
      method: options.method
    });

    process.on('SIGINT', () => {
      console.log(chalk.yellow('\n正在停止...'));
      proxy.stop();
      process.exit(0);
    });
  });

program
  .command('stats')
  .description('流量统计分析')
  .option('-d, --domain <pattern>', '按域名过滤')
  .option('-P, --path <pattern>', '按路径过滤')
  .option('-m, --method <method>', '按方法过滤')
  .option('--from <timestamp>', '起始时间 (毫秒时间戳)')
  .option('--to <timestamp>', '结束时间 (毫秒时间戳)')
  .action((options) => {
    const filter = {
      domain: options.domain,
      path: options.path,
      method: options.method,
      fromTime: options.from ? parseInt(options.from) : undefined,
      toTime: options.to ? parseInt(options.to) : undefined
    };
    stats.printStats(filter);
  });

program
  .command('replay')
  .description('重放请求')
  .option('--id <id>', '指定请求ID重放单条请求')
  .option('-d, --domain <pattern>', '按域名过滤批量重放')
  .option('-P, --path <pattern>', '按路径过滤批量重放')
  .option('-m, --method <method>', '按方法过滤批量重放')
  .option('--from <timestamp>', '起始时间 (毫秒时间戳)')
  .option('--to <timestamp>', '结束时间 (毫秒时间戳)')
  .option('-c, --concurrency <number>', '并发数', '5')
  .option('-H, --header <header>', '修改请求头 (key:value格式，可多次使用)', (val, acc) => { acc.push(val); return acc; }, [])
  .option('-b, --body <body>', '修改请求体')
  .option('--curl [id]', '输出cURL命令')
  .action(async (options) => {
    if (options.curl !== undefined) {
      let requests;
      if (options.curl === true) {
        requests = storage.filterRequests({
          domain: options.domain,
          path: options.path,
          method: options.method
        });
      } else {
        const req = storage.getRequestById(options.curl);
        requests = req ? [req] : [];
      }
      if (requests.length === 0) {
        console.log(chalk.yellow('没有匹配的请求'));
        return;
      }
      requests.forEach((r, i) => {
        console.log(`\n# ${i + 1}. ${r.method} ${r.url}`);
        console.log(replay.requestToCurl(r));
      });
      return;
    }

    let overrides = {};
    if (options.header.length > 0) {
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
    if (options.body !== undefined) {
      overrides.body = options.body;
    }

    if (options.id) {
      await replay.replaySingle(options.id, overrides);
    } else {
      const filter = {
        domain: options.domain,
        path: options.path,
        method: options.method,
        fromTime: options.from ? parseInt(options.from) : undefined,
        toTime: options.to ? parseInt(options.to) : undefined
      };
      await replay.replayBatch(filter, parseInt(options.concurrency));
    }
  });

program
  .command('mock')
  .description('Mock规则相关操作')
  .option('-r, --rules <file>', 'Mock规则文件路径')
  .option('--list', '列出已加载的Mock规则')
  .option('--init', '生成示例mock规则文件')
  .action((options) => {
    if (options.init) {
      const samplePath = 'mock-rules.json';
      if (fs.existsSync(samplePath)) {
        console.log(chalk.yellow(`${samplePath} 已存在`));
        return;
      }
      const sampleRules = [
        {
          name: '示例-模拟用户信息接口',
          urlPattern: 'regex:.*/api/user/.*',
          method: 'GET',
          delay: 500,
          response: {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 1001,
              name: 'Mock User',
              email: 'mock@example.com',
              timestamp: '${timestamp}',
              requestedMethod: '${method}',
              requestedUrl: '${url}'
            }, null, 2)
          }
        },
        {
          name: '示例-模拟登录接口',
          urlPattern: '/api/login',
          method: 'POST',
          delay: 1000,
          response: {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              success: true,
              token: 'mock_token_' + Date.now(),
              expiresIn: 3600
            }, null, 2)
          }
        },
        {
          name: '示例-模拟404错误',
          urlPattern: 'regex:.*/api/legacy/.*',
          response: {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Not Found', message: '该接口已废弃' }, null, 2)
          }
        },
        {
          name: '示例-模拟服务器错误',
          urlPattern: '/api/error',
          delay: 2000,
          response: {
            status: 500,
            headers: { 'Content-Type': 'text/plain' },
            body: 'Internal Server Error'
          }
        }
      ];
      fs.writeFileSync(samplePath, JSON.stringify(sampleRules, null, 2), 'utf-8');
      console.log(chalk.green(`✅ 已生成示例规则文件: ${samplePath}`));
      return;
    }

    if (options.rules) {
      const rules = mock.loadMockRules(options.rules);
      if (options.list) {
        mock.printRules(rules);
      } else {
        mock.printRules(rules);
      }
    } else {
      console.log(chalk.yellow('请使用 --init 生成示例规则，或使用 -r 指定规则文件'));
    }
  });

program
  .command('export')
  .description('导出数据')
  .option('--har [path]', '导出为HAR格式')
  .option('--curl [path]', '导出为cURL命令列表')
  .option('--html [path]', '导出为HTML报告')
  .option('-d, --domain <pattern>', '按域名过滤')
  .option('-P, --path <pattern>', '按路径过滤')
  .option('-m, --method <method>', '按方法过滤')
  .action((options) => {
    const filter = {
      domain: options.domain,
      path: options.path,
      method: options.method
    };

    if (options.har !== undefined) {
      exporter.exportHAR(filter, options.har === true ? undefined : options.har);
    }
    if (options.curl !== undefined) {
      exporter.exportCurl(filter, options.curl === true ? undefined : options.curl);
    }
    if (options.html !== undefined) {
      exporter.exportHtml(filter, options.html === true ? undefined : options.html);
    }
    if (options.har === undefined && options.curl === undefined && options.html === undefined) {
      console.log(chalk.yellow('请指定导出格式: --har / --curl / --html'));
    }
  });

program
  .command('clear')
  .description('清除所有请求记录')
  .option('-y, --yes', '确认清除')
  .action((options) => {
    if (!options.yes) {
      console.log(chalk.yellow('此操作将清除所有请求记录，使用 -y 确认'));
      return;
    }
    storage.clearRequests();
    console.log(chalk.green('✅ 已清除所有请求记录'));
  });

program
  .command('init-demo')
  .description('生成演示数据（10条预置请求）')
  .action(() => {
    const demoRequests = generateDemoRequests();
    storage.saveRequests(demoRequests);
    console.log(chalk.green(`✅ 已生成 ${demoRequests.length} 条演示请求记录`));
    console.log(chalk.gray('可运行: node netspy.js stats 查看统计'));
  });

program
  .command('diff')
  .description('对比两条请求记录的差异 (Unified Diff)')
  .argument('[id1]', '第一条请求ID')
  .argument('[id2]', '第二条请求ID')
  .option('-s, --scope <scope>', '对比范围: all/request/response', 'all')
  .option('--list-same [pattern]', '列出同一接口的多次调用(可指定URL正则)')
  .option('-d, --domain <pattern>', '按域名过滤 (用于 --list-same)')
  .option('-m, --method <method>', '按方法过滤 (用于 --list-same)')
  .action((id1, id2, options) => {
    if (options.listSame !== undefined) {
      diff.listSameInterface(options.listSame === true ? undefined : options.listSame, options);
      return;
    }
    if (!id1 || !id2) {
      console.log(chalk.yellow('请提供两条请求ID，或使用 --list-same 查看可对比的接口'));
      console.log(chalk.gray('示例: node netspy.js diff <id1> <id2>'));
      console.log(chalk.gray('示例: node netspy.js diff --list-same'));
      return;
    }
    diff.diffRequests(id1, id2, { scope: options.scope });
  });

program
  .command('record')
  .description('开始录制请求序列为一个 Session')
  .option('-n, --name <name>', 'Session 名称')
  .action((options) => {
    session.startRecording(options.name);
  });

program
  .command('stop-record')
  .description('结束当前录制并保存 Session')
  .option('-n, --name <name>', '保存时重命名 Session')
  .action((options) => {
    session.stopRecording(options.name);
  });

program
  .command('sessions')
  .description('Session 列表管理')
  .option('--list', '列出所有 Session (默认)')
  .option('--describe <name>', '查看 Session 详情')
  .option('--play <name>', '按原始时间间隔回放 Session')
  .option('--speed <factor>', '回放速度倍率 (默认 1.0)', '1.0')
  .option('--no-keep-timing', '不保留原始时间间隔，立即连续发送')
  .option('-H, --header <header>', '附加请求头 (key:value，可多次)', (val, acc) => { acc.push(val); return acc; }, [])
  .option('--rename <oldName>', '重命名 Session (配合 --to)')
  .option('--to <newName>', '新名称')
  .option('--delete <name>', '删除 Session')
  .option('--export <name>', '导出 Session 为 JSON 文件')
  .option('-o, --output <path>', '导出路径')
  .action(async (options) => {
    if (options.describe) {
      session.describeSession(options.describe);
    } else if (options.play) {
      await session.playSession(options.play, {
        speed: options.speed,
        keepTiming: options.keepTiming !== false,
        header: options.header
      });
    } else if (options.rename && options.to) {
      session.renameSession(options.rename, options.to);
    } else if (options.delete) {
      session.deleteSession(options.delete);
    } else if (options.export) {
      session.exportSession(options.export, options.output);
    } else {
      session.listSessions();
    }
  });

program
  .command('breakpoint')
  .description('断点调试 - 管理请求断点规则')
  .option('--list', '列出所有断点 (默认)')
  .option('--add', '添加新断点')
  .option('-n, --name <name>', '断点名称')
  .option('-u, --url <pattern>', 'URL 匹配模式 (支持 regex: 前缀)')
  .option('-m, --method <method>', 'HTTP 方法过滤')
  .option('-a, --action <action>', '命中断点后的动作: interactive/custom/drop', 'interactive')
  .option('--enable <id>', '启用断点')
  .option('--disable <id>', '禁用断点')
  .option('--delete <id>', '删除断点')
  .action((options) => {
    if (options.add) {
      if (!options.url) {
        console.log(chalk.yellow('请使用 -u 指定 URL 匹配模式'));
        return;
      }
      breakpointMod.addBreakpoint({
        name: options.name,
        urlPattern: options.url,
        method: options.method,
        action: options.action
      });
    } else if (options.enable) {
      breakpointMod.toggleBreakpoint(options.enable, true);
    } else if (options.disable) {
      breakpointMod.toggleBreakpoint(options.disable, false);
    } else if (options.delete) {
      breakpointMod.removeBreakpoint(options.delete);
    } else {
      breakpointMod.listBreakpoints();
    }
  });

program
  .command('diff-api')
  .description('对比两个时间段内相同接口的响应结构差异 (JSON Schema)')
  .option('--from-a <timestamp>', '时间段A起始时间 (毫秒时间戳)')
  .option('--to-a <timestamp>', '时间段A结束时间')
  .option('--from-b <timestamp>', '时间段B起始时间 (毫秒时间戳)')
  .option('--to-b <timestamp>', '时间段B结束时间')
  .option('-u, --url <pattern>', '按 URL 正则过滤')
  .option('-d, --domain <pattern>', '按域名过滤')
  .option('-m, --method <method>', '按方法过滤')
  .action((options) => {
    diffApi.diffAPIs(options);
  });

program
  .command('benchmark')
  .description('性能基准测试 - 对指定请求进行压力测试')
  .argument('[id]', '请求记录ID')
  .option('-n, --total <number>', '总请求数', '10')
  .option('-c, --concurrency <number>', '并发数', '1')
  .option('-H, --header <header>', '修改/附加请求头 (可多次)', (val, acc) => { acc.push(val); return acc; }, [])
  .option('-b, --body <body>', '修改请求体')
  .option('-v, --verbose', '显示详细进度')
  .option('--ab <idB>', 'A/B 测试模式: 与另一个请求ID对比')
  .option('--total-a <number>', 'A组总请求数')
  .option('--total-b <number>', 'B组总请求数')
  .action(async (id, options) => {
    if (options.ab) {
      if (!id) {
        console.log(chalk.yellow('请提供请求ID'));
        return;
      }
      await benchmark.runABTest(id, options.ab, options);
    } else {
      if (!id) {
        console.log(chalk.yellow('请提供请求ID'));
        console.log(chalk.gray('示例: node netspy.js benchmark <id> -n 100 -c 10'));
        console.log(chalk.gray('A/B测试: node netspy.js benchmark <idA> --ab <idB> -n 50'));
        return;
      }
      await benchmark.runBenchmark(id, options);
    }
  });

function generateDemoRequests() {
  const now = Date.now();
  const demos = [
    { method: 'GET', url: 'https://api.example.com/users', statusCode: 200, duration: 120, mocked: false,
      requestHeaders: { 'accept': 'application/json', 'user-agent': 'NetSpy/1.0' },
      requestBody: '', responseBody: JSON.stringify([{id:1,name:'Alice'},{id:2,name:'Bob'}]),
      requestSize: 0, responseSize: 120 },
    { method: 'POST', url: 'https://api.example.com/users', statusCode: 201, duration: 340, mocked: false,
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({ name: 'Charlie', email: 'charlie@example.com' }),
      responseBody: JSON.stringify({ id: 3, name: 'Charlie' }), requestSize: 50, responseSize: 30 },
    { method: 'GET', url: 'https://api.example.com/users/1', statusCode: 200, duration: 85, mocked: false,
      requestHeaders: { 'accept': 'application/json' }, requestBody: '',
      responseBody: JSON.stringify({ id: 1, name: 'Alice', email: 'alice@example.com' }),
      requestSize: 0, responseSize: 60 },
    { method: 'GET', url: 'https://api.example.com/orders?status=pending', statusCode: 200, duration: 520, mocked: false,
      requestHeaders: {}, requestBody: '',
      responseBody: JSON.stringify({ total: 5, orders: [] }), requestSize: 0, responseSize: 40 },
    { method: 'POST', url: 'https://api.example.com/login', statusCode: 401, duration: 210, mocked: false,
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({ username: 'test', password: 'wrong' }),
      responseBody: JSON.stringify({ error: 'Unauthorized' }), requestSize: 45, responseSize: 28 },
    { method: 'GET', url: 'https://static.example.com/assets/app.js', statusCode: 200, duration: 1500, mocked: false,
      requestHeaders: {}, requestBody: '', responseBody: '// minified js content...',
      requestSize: 0, responseSize: 150000 },
    { method: 'GET', url: 'https://api.example.com/items?page=1&limit=20', statusCode: 200, duration: 430, mocked: false,
      requestHeaders: {}, requestBody: '',
      responseBody: JSON.stringify({ items: [], page: 1, hasMore: false }),
      requestSize: 0, responseSize: 45 },
    { method: 'DELETE', url: 'https://api.example.com/users/999', statusCode: 404, duration: 95, mocked: false,
      requestHeaders: {}, requestBody: '',
      responseBody: JSON.stringify({ error: 'User not found' }), requestSize: 0, responseSize: 30 },
    { method: 'PUT', url: 'https://api.example.com/users/1', statusCode: 500, duration: 1800, mocked: false,
      requestHeaders: { 'content-type': 'application/json' },
      requestBody: JSON.stringify({ name: 'Alice Updated' }),
      responseBody: 'Internal Server Error', requestSize: 30, responseSize: 21 },
    { method: 'GET', url: 'https://api.example.com/api/user/profile', statusCode: 200, duration: 500, mocked: true, mockRule: '示例-模拟用户信息接口',
      requestHeaders: {}, requestBody: '',
      responseBody: JSON.stringify({ id: 1001, name: 'Mock User' }),
      requestSize: 0, responseSize: 50 }
  ];

  return demos.map((d, i) => ({
    id: `demo_${now}_${i}`,
    timestamp: now - (demos.length - i) * 60000 + Math.floor(Math.random() * 30000),
    responseHeaders: d.statusCode === 200 ? { 'content-type': 'application/json' } : { 'content-type': 'application/json' },
    ...d
  }));
}

if (require.main === module) {
  program.parse(process.argv);
}

module.exports = { program };
