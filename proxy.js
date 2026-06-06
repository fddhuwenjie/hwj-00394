const http = require('http');
const https = require('https');
const net = require('net');
const url = require('url');
const { EventEmitter } = require('events');
const storage = require('./storage');

class ProxyServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.port = options.port || 8888;
    this.mockRules = options.mockRules || [];
    this.server = null;
  }

  getBody(stream) {
    return new Promise((resolve) => {
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', () => resolve(Buffer.alloc(0)));
    });
  }

  bodyToString(buffer, headers) {
    if (!buffer || buffer.length === 0) return '';
    const contentType = headers['content-type'] || '';
    if (contentType.includes('text') || contentType.includes('json') || contentType.includes('xml') || contentType.includes('javascript') || contentType.includes('html')) {
      try {
        return buffer.toString('utf-8');
      } catch {
        return `[Binary ${buffer.length} bytes]`;
      }
    }
    return `[Binary ${buffer.length} bytes]`;
  }

  matchMockRule(targetUrl, method) {
    for (const rule of this.mockRules) {
      if (rule.method && rule.method.toUpperCase() !== method.toUpperCase()) continue;
      const pattern = rule.urlPattern;
      let matched = false;
      if (pattern instanceof RegExp) {
        matched = pattern.test(targetUrl);
      } else if (typeof pattern === 'string') {
        if (pattern.startsWith('regex:')) {
          const regex = new RegExp(pattern.slice(6), 'i');
          matched = regex.test(targetUrl);
        } else {
          matched = targetUrl.includes(pattern) || pattern === '*';
        }
      }
      if (matched) return rule;
    }
    return null;
  }

  applyTemplateVariables(body, requestData) {
    if (typeof body !== 'string') return body;
    let result = body;
    const vars = {
      method: requestData.method,
      url: requestData.url,
      timestamp: Date.now(),
      date: new Date().toISOString()
    };
    for (const [key, value] of Object.entries(requestData.queryParams || {})) {
      vars[`query.${key}`] = value;
    }
    for (const [key, value] of Object.entries(requestData.headers || {})) {
      vars[`header.${key.toLowerCase()}`] = value;
    }
    result = result.replace(/\$\{([^}]+)\}/g, (match, key) => {
      return vars[key] !== undefined ? String(vars[key]) : match;
    });
    return result;
  }

  async handleMockResponse(req, res, rule, requestData) {
    if (rule.delay) {
      await new Promise(resolve => setTimeout(resolve, rule.delay));
    }
    const status = rule.response.status || 200;
    const headers = rule.response.headers || { 'Content-Type': 'application/json' };
    let body = rule.response.body;
    if (typeof body === 'object') body = JSON.stringify(body, null, 2);
    body = this.applyTemplateVariables(body, requestData);
    res.writeHead(status, headers);
    res.end(body);
    return {
      statusCode: status,
      headers,
      body: body,
      mocked: true,
      mockRule: rule.name || 'Unnamed Rule'
    };
  }

  async forwardRequest(targetUrl, method, headers, bodyBuffer, isHttps) {
    const parsedUrl = new URL(targetUrl);
    const options = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: method,
      headers: headers
    };
    const lib = isHttps ? https : http;

    return new Promise((resolve, reject) => {
      const proxyReq = lib.request(options, (proxyRes) => {
        const chunks = [];
        proxyRes.on('data', (chunk) => chunks.push(chunk));
        proxyRes.on('end', () => {
          const bodyBuffer = Buffer.concat(chunks);
          resolve({
            statusCode: proxyRes.statusCode,
            headers: proxyRes.headers,
            bodyBuffer
          });
        });
      });
      proxyReq.on('error', reject);
      if (bodyBuffer && bodyBuffer.length > 0) {
        proxyReq.write(bodyBuffer);
      }
      proxyReq.end();
    });
  }

  async handleHttpRequest(req, res) {
    const startTime = Date.now();
    const targetUrl = req.url.startsWith('http') ? req.url : `http://${req.headers.host}${req.url}`;
    const method = req.method;
    const parsedUrl = new URL(targetUrl);
    const queryParams = {};
    for (const [key, value] of parsedUrl.searchParams.entries()) {
      queryParams[key] = value;
    }
    const requestHeaders = { ...req.headers };
    const reqBodyBuffer = await this.getBody(req);
    const reqBodyStr = this.bodyToString(reqBodyBuffer, requestHeaders);

    const requestData = {
      method,
      url: targetUrl,
      headers: requestHeaders,
      body: reqBodyStr,
      queryParams
    };

    let responseData;
    const mockRule = this.matchMockRule(targetUrl, method);

    if (mockRule) {
      responseData = await this.handleMockResponse(req, res, mockRule, requestData);
    } else {
      try {
        delete requestHeaders['proxy-connection'];
        delete requestHeaders['connection'];
        const isHttps = targetUrl.startsWith('https://');
        const fwdResult = await this.forwardRequest(targetUrl, method, requestHeaders, reqBodyBuffer, isHttps);
        const resBodyStr = this.bodyToString(fwdResult.bodyBuffer, fwdResult.headers);
        res.writeHead(fwdResult.statusCode, fwdResult.headers);
        res.end(fwdResult.bodyBuffer);
        responseData = {
          statusCode: fwdResult.statusCode,
          headers: fwdResult.headers,
          body: resBodyStr,
          mocked: false
        };
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end(`Proxy Error: ${err.message}`);
        responseData = {
          statusCode: 502,
          headers: {},
          body: err.message,
          mocked: false,
          error: err.message
        };
      }
    }

    const duration = Date.now() - startTime;
    const fullRecord = {
      method,
      url: targetUrl,
      requestHeaders,
      requestBody: reqBodyStr,
      statusCode: responseData.statusCode,
      responseHeaders: responseData.headers,
      responseBody: responseData.body,
      duration,
      timestamp: startTime,
      mocked: responseData.mocked,
      mockRule: responseData.mockRule || null,
      requestSize: reqBodyBuffer.length,
      responseSize: Buffer.byteLength(responseData.body || '')
    };

    const saved = storage.addRequest(fullRecord);
    this.emit('request', saved);
  }

  handleConnect(req, socket, head) {
    const [host, port] = req.url.split(':');
    const targetHost = host;
    const targetPort = parseInt(port) || 443;

    const targetSocket = net.connect(targetPort, targetHost, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      targetSocket.write(head);
      targetSocket.pipe(socket);
      socket.pipe(targetSocket);
    });

    targetSocket.on('error', (err) => {
      socket.end(`HTTP/1.1 502 Bad Gateway\r\n\r\nProxy Error: ${err.message}`);
    });

    socket.on('error', () => targetSocket.destroy());
  }

  start() {
    this.server = http.createServer((req, res) => {
      this.handleHttpRequest(req, res);
    });

    this.server.on('connect', (req, socket, head) => {
      this.handleConnect(req, socket, head);
    });

    this.server.listen(this.port, () => {
      console.log(`NetSpy 代理服务器已启动: http://localhost:${this.port}`);
      console.log(`使用提示: 设置系统/浏览器HTTP代理为 localhost:${this.port}`);
    });

    return this.server;
  }

  stop() {
    if (this.server) {
      this.server.close();
      console.log('代理服务器已停止');
    }
  }
}

module.exports = ProxyServer;
