'use strict';
// lib/routes/modelBackups.js — how the daily backup of an offline Halvor went,
// and a way to ask for one now. deploy/offline/bin/halvor.js makes and tests
// them; this only reads its note. The file itself never goes to a browser,
// because it holds every account. On the hosted service there is no folder, and
// so no route.
//
//   GET  /backups    the last one, whether it was tested, and how many are kept
//   POST /backups    make one now (Admin)

const fs = require('fs/promises');
const path = require('path');

function addBackupRoutes(router, { safely, Refused, folder = process.env.HALVOR_BACKUPS }) {
  if (!folder) return;
  const asked = path.join(folder, 'asked');
  const read = async () => {
    let s = {};
    try { s = JSON.parse(await fs.readFile(path.join(folder, 'status.json'), 'utf8')); } catch { /* none yet */ }
    const good = s.good ? { at: s.good.at, file: s.good.file, bytes: s.good.bytes, tables: s.good.tables, rows: s.good.rows } : null;
    return { at: s.at || null, ok: s.ok === true, error: s.ok === false ? s.error || null : null, good, kept: (s.kept || []).length, running: await fs.access(asked).then(() => true, () => false) };
  };
  router.get('/backups', safely(async (_req, res) => { res.json(await read()); }));
  router.post('/backups', safely(async (req, res) => {
    // In a demo everybody is Admin, and a backup is of the real inventory.
    if (req.mi?.demo) throw new Refused(409, 'Leave the demo first. A backup is made of your real inventory.', { code: 'DEMO' });
    try { await fs.writeFile(asked, '', { mode: 0o600 }); } catch { throw new Refused(503, 'Halvor is still starting. Try again in a minute.'); }
    res.status(202).json(await read());
  }));
}

module.exports = { addBackupRoutes };
