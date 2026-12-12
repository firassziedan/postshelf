// Docker's health check: healthy while the server answers GET /api/health on its loopback port inside the container.
// It asks the server itself, not the relay: the relay accepts only Docker's gateway, and a server that stopped answering
// matters more than a socket that is still open. The image is slim (no curl), so this is plain node:http.
//
// /api/health needs no session (it answers while the password lock is on), and this request carries exactly the Host
// the server expects, 127.0.0.1:<IGD_PORT>.
import { request } from 'node:http';

const port = Number(process.env.IGD_PORT?.trim() || '4317');
const TIMEOUT_MS = 4000;

const req = request({ host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: TIMEOUT_MS }, (res) => {
  let body = '';
  res.setEncoding('utf8');
  res.on('data', (chunk) => (body += chunk));
  res.on('end', () => {
    let ok = false;
    try {
      ok = res.statusCode === 200 && JSON.parse(body).ok === true;
    } catch {}
    if (!ok) console.error(`unhealthy: GET /api/health answered ${res.statusCode}: ${body.slice(0, 200)}`);
    process.exit(ok ? 0 : 1);
  });
});
req.on('timeout', () => req.destroy(new Error(`no answer within ${TIMEOUT_MS} ms`)));
req.on('error', (err) => {
  console.error(`unhealthy: ${err.message}`);
  process.exit(1);
});
req.end();
