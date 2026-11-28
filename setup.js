// setup.js — build step for the Pxxl web service.
//
// Fetches the pinned Xray-core release archive from the official Xray
// GitHub releases, unpacks the Linux x86_64 binary plus the geo data
// files, and leaves them next to this script. No npm dependencies:
// only Node built-ins plus a system unzip tool (with a python3
// fallback) are used. Safe to run repeatedly — if the files are
// already in place, the download is skipped.

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');

const XRAY_VERSION = 'v25.10.15';
const ARCHIVE_URL =
  `https://github.com/XTLS/Xray-core/releases/download/${XRAY_VERSION}/Xray-linux-64.zip`;

const WORK_DIR = __dirname;
const ARCHIVE_PATH = path.join(WORK_DIR, 'xray.zip');
const BINARY_PATH = path.join(WORK_DIR, 'web-worker');
const NEEDED_FILES = ['web-worker', 'geoip.dat', 'geosite.dat'];

function download(url, destination, redirectsLeft) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destination);
    https
      .get(url, { headers: { 'User-Agent': 'pxxl-xray-setup' } }, (res) => {
        const location = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && location) {
          if (redirectsLeft <= 0) {
            out.close();
            return reject(new Error('too many redirects while downloading Xray'));
          }
          out.close();
          try { fs.unlinkSync(destination); } catch (_) {}
          return download(location, destination, redirectsLeft - 1).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          out.close();
          return reject(new Error(`download failed, HTTP ${res.statusCode}`));
        }
        res.pipe(out);
        out.on('finish', () => out.close(resolve));
        out.on('error', reject);
      })
      .on('error', reject);
  });
}

function findOnPath(cmd) {
  // `command -v` is a shell builtin, so scan PATH directly instead.
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    const full = path.join(dir, cmd);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch (_) {}
  }
  return null;
}

function unpack(zipPath, dir) {
  // Prefer the system unzip tool; fall back to python3's zipfile module.
  const attempts = [];
  if (findOnPath('unzip')) {
    attempts.push(() => execFileSync('unzip', ['-o', '-q', zipPath], { cwd: dir, stdio: 'inherit' }));
  }
  if (findOnPath('python3')) {
    attempts.push(() =>
      execFileSync('python3', ['-m', 'zipfile', '-e', zipPath, dir], { stdio: 'inherit' })
    );
  }
  if (attempts.length === 0) {
    throw new Error('no unzip tool available (need unzip or python3)');
  }
  let lastError = null;
  for (const attempt of attempts) {
    try {
      attempt();
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`could not unpack Xray archive: ${lastError && lastError.message}`);
}

async function main() {
  const missing = NEEDED_FILES.filter((f) => !fs.existsSync(path.join(WORK_DIR, f)));
  if (missing.length === 0) {
    console.log('setup: xray binary and data files already present, skipping download');
    return;
  }

  // A previous run may already have the archive on disk; reuse it.
  const archiveOnDisk = fs.existsSync(ARCHIVE_PATH) && fs.statSync(ARCHIVE_PATH).size > 0;
  if (!archiveOnDisk) {
    console.log(`setup: downloading Xray ${XRAY_VERSION} ...`);
    await download(ARCHIVE_URL, ARCHIVE_PATH, 5);
  } else {
    console.log('setup: archive already downloaded, reusing it');
  }

  console.log('setup: unpacking ...');
  unpack(ARCHIVE_PATH, WORK_DIR);

  const extracted = path.join(WORK_DIR, 'xray');
  if (fs.existsSync(extracted)) {
    fs.renameSync(extracted, BINARY_PATH);
  }
  fs.chmodSync(BINARY_PATH, 0o755);

  for (const junk of ['xray.zip', 'LICENSE', 'README.md']) {
    try { fs.unlinkSync(path.join(WORK_DIR, junk)); } catch (_) {}
  }

  const stillMissing = NEEDED_FILES.filter((f) => !fs.existsSync(path.join(WORK_DIR, f)));
  if (stillMissing.length > 0) {
    throw new Error(`setup incomplete, missing: ${stillMissing.join(', ')}`);
  }
  console.log('setup ok');
}

main().catch((err) => {
  console.error(`setup failed: ${err.message}`);
  process.exit(1);
});
