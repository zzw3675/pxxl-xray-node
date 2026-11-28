// server.js — start step for the Pxxl web service.
//
// Reads the node credentials from environment variables, writes a
// temporary Xray config for a VLESS-over-XHTTP inbound, and runs
// the Xray binary prepared by setup.js. The binary listens on
// 0.0.0.0:$PORT (the port Pxxl injects); TLS is terminated by Pxxl's
// edge, so the hop inside the container is plain HTTP.
//
// Transport note (2026-11-29): the first deploy used WebSocket, but
// the Pxxl edge (Cloudflare-fronted) answers 426 Upgrade Required
// to ANY request carrying `Upgrade: websocket` headers, before it
// reaches the container — plain HTTP does reach the container
// (plain GET on the path returns 400 from Xray, other paths 404).
// So the edge blocks WS upgrades wholesale and the transport is
// XHTTP, which rides plain HTTP/1.1 POST / HTTP/2 with no Upgrade
// header. Xray 25.10.15 also warns that WS is deprecated in favour
// of XHTTP, so this is the supported path anyway.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const WORK_DIR = __dirname;
const BINARY_PATH = path.join(WORK_DIR, 'web-worker');

function readSettings() {
  const uuid = process.env.UUID || process.env.APP_KEY;
  if (!uuid) {
    console.error('UUID required: set the UUID environment variable in the Pxxl panel');
    process.exit(1);
  }
  const xhttpPath = process.env.WSPATH || process.env.API_ROUTE || '/api/v1/sync';
  const port = Number.parseInt(process.env.PORT || '8080', 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error(`invalid PORT: ${process.env.PORT}`);
    process.exit(1);
  }
  return { uuid, xhttpPath, port };
}

function ensureBinary() {
  if (fs.existsSync(BINARY_PATH)) return;
  console.log('server: xray binary missing, running setup first ...');
  try {
    execFileSync(process.execPath, [path.join(WORK_DIR, 'setup.js')], {
      stdio: 'inherit',
      cwd: WORK_DIR,
    });
  } catch (_) {
    console.error('server: setup failed, cannot start');
    process.exit(1);
  }
}

function buildXrayConfig({ uuid, xhttpPath, port }) {
  // No explicit dns section: Xray falls back to the system resolver
  // (the container's /etc/resolv.conf), which is the reliable choice
  // inside a PaaS container. Hard-coded DoH endpoints failed to answer
  // from at least one network, so they are not baked in here.
  return {
    log: { loglevel: 'warning' },
    inbounds: [
      {
        listen: '0.0.0.0',
        port,
        protocol: 'vless',
        settings: {
          clients: [{ id: uuid }],
          decryption: 'none',
        },
        streamSettings: {
          network: 'xhttp',
          xhttpSettings: { path: xhttpPath },
        },
        sniffing: {
          enabled: true,
          destOverride: ['http', 'tls', 'quic'],
        },
      },
    ],
    outbounds: [
      {
        protocol: 'freedom',
        tag: 'direct',
        settings: { domainStrategy: 'UseIPv4' },
      },
      { protocol: 'blackhole', tag: 'block' },
    ],
    routing: {
      domainStrategy: 'IPIfNonMatch',
      rules: [
        { type: 'field', outboundTag: 'block', protocol: ['bittorrent'] },
        { type: 'field', outboundTag: 'block', ip: ['geoip:private'] },
        { type: 'field', outboundTag: 'block', domain: ['geosite:private'] },
      ],
    }
  };
}

function main() {
  const settings = readSettings();
  ensureBinary();

  const configPath = path.join(
    os.tmpdir(),
    `xray-runtime-${crypto.randomBytes(4).toString('hex')}.json`
  );
  fs.writeFileSync(configPath, JSON.stringify(buildXrayConfig(settings)));

  console.log(
    `server: starting xray on 0.0.0.0:${settings.port} xhttp path=${settings.xhttpPath}`
  );
  const child = spawn(BINARY_PATH, ['run', '-c', configPath], {
    stdio: 'inherit',
    cwd: WORK_DIR,
  });
  child.on('exit', (code) => process.exit(code || 0));
  child.on('error', (err) => {
    console.error(`server: failed to launch xray: ${err.message}`);
    process.exit(1);
  });
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  process.on('SIGINT', () => child.kill('SIGINT'));
}

main();
