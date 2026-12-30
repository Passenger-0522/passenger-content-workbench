// Private, short-lived lease on the current user's Clash Verge TUN mode.
// The worker dies with its job. It owns no browser credentials or content.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const user = process.getuid?.();
const socketPath = `/var/run/clash-verge-service/users/${user}/verge-mihomo.sock`;
const safeId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function controllerId() {
  if (process.platform !== 'darwin' || process.env.NODE_ENV === 'test' || process.env.VITEST) return '';
  const st = fs.lstatSync(socketPath, { throwIfNoEntry: false });
  if (!st?.isSocket() || st.uid !== user || fs.realpathSync(socketPath) !== '/private' + socketPath) return '';
  return [st.dev, st.ino, st.birthtimeMs].join('-');
}

export function controller(action, value, expected) {
  const key = controllerId();
  if (!key || (expected && expected !== key)) throw Error('本机分流服务已变化');
  const mode = action === 'mode' && ['global', 'rule'].includes(value);
  const drop = action === 'renew' && safeId.test(value);
  if (!mode && !drop && !['read', 'list'].includes(action)) throw Error('无效的线路操作');
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath, method: mode ? 'PATCH' : drop ? 'DELETE' : 'GET',
      path: drop ? '/connections/' + value : action === 'list' ? '/connections' : '/configs',
      headers: { 'Content-Type': 'application/json', Host: 'localhost' },
      agent: false, signal: AbortSignal.timeout(4400),
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; if (text.length > 16 * 1024 * 1024) req.destroy(Error('线路信息过大')); });
      res.on('error', reject);
      res.on('end', () => {
        try {
          if (res.statusCode < 200 || res.statusCode >= 300) throw Error('分流服务未确认');
          if (mode || drop) return resolve(true);
          const data = JSON.parse(text);
          if (action === 'list') return resolve(data.connections.map(({id, metadata:m, chains, rule}) => ({
            id, host: m.host?.toLowerCase(), type: m.network?.toUpperCase(), port: String(m.sourcePort),
            target: String(m.destinationPort), direct: chains?.includes('DIRECT') === true, rule: Boolean(rule),
          })));
          resolve({ key, mode: String(data.mode).toLowerCase(), tun: data.tun?.enable === true });
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.end(mode ? JSON.stringify({ mode: value }) : undefined);
  });
}

function writeLease(file, row) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(row)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
}
function readLease(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return;
  if (st.uid !== user || !st.isFile() || st.nlink !== 1 || st.size > 1024) throw Error('分流记录异常');
  const row = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!safeId.test(row.id) || !row.key || row.mode !== 'global' || !Number.isSafeInteger(row.pid) || row.pid <= 1) throw Error('分流记录异常');
  return row;
}

export function leaseManager(file, api = controller) {
  let owned;
  async function restore(orphan = false) {
    const row = readLease(file);
    if (!row || (!orphan && owned !== row.id)) return 'unchanged';
    if (orphan) {
      try { process.kill(row.pid, 0); return 'busy'; }
      catch (err) { if (err.code !== 'ESRCH') return 'busy'; }
    }
    const current = await api('read');
    let state = 'changed';
    if (current.key === row.key && current.tun && ['rule', 'global'].includes(current.mode)) {
      if (current.mode === 'rule') {
        await api('mode', 'global', row.key);
        const check = await api('read');
        if (check.key !== row.key || check.mode !== 'global' || !check.tun) throw Error('恢复原线路失败');
      }
      state = 'restored';
    }
    // The user may have changed modes, turned TUN off or restarted Clash.
    // Never apply a stale setting to a different service.
    if (readLease(file)?.id === row.id) fs.unlinkSync(file);
    owned = undefined;
    return state;
  }
  async function acquire(key) {
    const before = await api('read');
    if (before.key !== key || before.mode !== 'global' || !before.tun) throw Error('分流模式发生变化');
    const id = randomUUID();
    writeLease(file, { id, key, mode: 'global', pid: process.pid });
    owned = id;
    await api('mode', 'rule', key);
    const after = await api('read');
    if (after.key !== key || !after.tun || after.mode !== 'rule') throw Error('规则分流未启用');
  }
  return { acquire, restore };
}

if (process.send && process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--lease') {
  const manager = leaseManager(path.join(process.cwd(), 'maitian-route.lock'));
  let applying, closing;
  const done = () => {
    if (closing) return;
    closing = true;
    void (async () => {
      await applying?.catch(() => {});
      let state = 'failed';
      for (const wait of [0, 250, 950]) {
        try { await delay(wait); state = await manager.restore(); break; } catch {}
      }
      if (process.connected) process.send({ state }, () => process.exit(state === 'failed' ? 1 : 0));
      else process.exit(state === 'failed' ? 1 : 0);
    })();
  };
  process.once('disconnect', done);
  process.on('SIGTERM', done);
  process.on('SIGINT', done);
  setTimeout(done, 135 * 60000).unref();
  process.on('message', msg => {
    if (msg?.op === 'finish') return done();
    if (closing || applying || msg?.op !== 'acquire') return;
    applying = manager.acquire(msg.key);
    applying.then(() => {
      if (!closing && process.connected) process.send({ state: 'split' }, err => { if (err) done(); });
    }, done);
  });
}
