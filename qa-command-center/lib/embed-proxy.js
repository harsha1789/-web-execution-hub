'use strict';

const http = require('http');
const net = require('net');

/**
 * Serves another tool on its own port so it can be embedded without its own header and tabs.
 * Everything is passed through unchanged except HTML pages, which get one extra <style> block
 * hiding the selectors listed in the config. The tool itself is never modified.
 */
function startEmbedProxy({ port, target, hideSelectors = [], css = '' }, host = '127.0.0.1') {
  const upstream = new URL(target);
  const upHost = upstream.hostname;
  const upPort = Number(upstream.port) || 80;
  const style = `<style data-command-center>${hideSelectors.length ? `${hideSelectors.join(',')}{display:none!important}` : ''}${css}</style>`;

  const server = http.createServer((req, res) => {
    const headers = { ...req.headers, host: `${upHost}:${upPort}` };
    delete headers['accept-encoding']; // keep HTML uncompressed so the style can be added
    const proxied = http.request({ host: upHost, port: upPort, method: req.method, path: req.url, headers }, (up) => {
      const type = String(up.headers['content-type'] || '');
      if (!type.includes('text/html')) {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
        return;
      }
      const chunks = [];
      up.on('data', (c) => chunks.push(c));
      up.on('end', () => {
        let html = Buffer.concat(chunks).toString('utf8');
        html = html.includes('</head>') ? html.replace('</head>', `${style}</head>`) : style + html;
        const out = { ...up.headers };
        delete out['content-length'];
        delete out.etag;
        out['cache-control'] = 'no-store';
        res.writeHead(up.statusCode, out);
        res.end(html);
      });
    });
    proxied.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('The execution console is not running.');
    });
    req.pipe(proxied);
  });

  // Live updates (socket.io websockets) are piped straight through.
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(upPort, upHost, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        lines.push(`${name}: ${name.toLowerCase() === 'host' ? `${upHost}:${upPort}` : req.rawHeaders[i + 1]}`);
      }
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head && head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    const close = () => { socket.destroy(); up.destroy(); };
    up.on('error', close);
    socket.on('error', close);
  });

  server.on('error', (e) => console.error(`Embed proxy on port ${port} could not start: ${e.message}`));
  server.listen(port, host);
  return server;
}

module.exports = { startEmbedProxy };
