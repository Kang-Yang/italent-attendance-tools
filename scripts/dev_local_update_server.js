const http = require('http');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const feedDir = path.join(repoRoot, 'dist', 'local-update-test', 'feed');
const port = Number(process.env.PORT || 8123);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');

const types = {
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8'
};

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); } catch {
    res.writeHead(400); res.end('bad request'); return;
  }
  const rel = urlPath.replace(/^\/+/, '');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end('method not allowed'); return; }
  const filePath = path.resolve(feedDir, rel);
  const relative = path.relative(feedDir, filePath);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found: ' + urlPath);
    console.log('[404] ' + urlPath);
    return;
  }
  const body = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': types[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  console.log('[200] ' + urlPath + ' (' + body.length + ' bytes)');
});

server.listen(port, '127.0.0.1', () => {
  console.log('local update feed: http://127.0.0.1:' + port + '/');
  console.log('serving: ' + feedDir);
});
