import { Zip, ZipDeflate, Unzip, UnzipInflate, strToU8 } from './vendor/fflate.js';
import { getAccounts, getAccountSnapshot, replaceAccountSnapshot } from './inventory_db.js';

// Stream one account at a time: suitable for thousands of accounts without
// assembling every inventory in one giant JSON object. User owns the ZIP.
export async function exportInventoryArchive(writable, progress = () => {}) {
  let writes = Promise.resolve();
  let zipError = null;
  const zip = new Zip((error, chunk) => {
    if (error) { zipError = error; return; }
    writes = writes.then(() => writable.write(chunk));
    writes.catch(() => {});
  });
  let count = 0;
  try {
    const accounts = await getAccounts();
    for (const account of accounts) {
      const snapshot = await getAccountSnapshot(account.credentialId);
      if (!snapshot) continue;
      const file = new ZipDeflate(`PokeFleetBackup/accounts/${account.credentialId}.json`, { level: 1 });
      zip.add(file); file.push(strToU8(JSON.stringify(snapshot)), true);
      await writes;
      if (zipError) throw zipError;
      progress(++count, accounts.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    zip.end(); await writes;
    if (zipError) throw zipError;
    await writable.close();
    return count;
  } catch (error) { zip.terminate(); await writes.catch(() => {}); await writable.abort?.().catch(() => {}); throw error; }
}

export async function restoreInventoryArchive(file, progress = () => {},consume=replaceAccountSnapshot) {
  const result = { restored: 0, skipped: 0, failed: 0 };
  let tasks = Promise.resolve();
  let archiveError = null;
  let pending = 0;
  let found = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const unzip = new Unzip((entry) => {
    const match = entry.name.match(/(?:^|\/)accounts\/(\d+)\.json$/);
    if (!match) return;
    found++; pending++;
    let size = 0, chunks = [], finished = false;
    entry.ondata = (error, data, final) => {
      if (finished) return;
      size += data?.length ?? 0;
      if (error || size > 64 * 1024 * 1024) {
        finished = true; pending--; result.failed++; chunks = []; entry.terminate(); return;
      }
      chunks.push(data);
      if (final) {
        finished = true; pending--;
        const buffer = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
        chunks = [];
        tasks = tasks.then(async () => {
          try {
            const snapshot = JSON.parse(decoder.decode(buffer));
            if (String(snapshot?.account?.credentialId) !== match[1]) throw new Error('账号不符');
            const changed = await consume(snapshot, { onlyNewer: true });
            result[changed ? 'restored' : 'skipped']++;
          } catch { result.failed++; }
          progress({ ...result });
        });
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const reader = file.stream().getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      unzip.push(value ?? new Uint8Array(), done);
      await tasks;
      if (done) break;
    }
  } catch (error) { archiveError = error; }
  finally { await tasks; await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (archiveError || pending) throw new Error(`备份包损坏或不完整；已恢复 ${result.restored} 个有效账号，未删除原数据`);
  if (!found) throw new Error('备份包中没有找到 accounts/{CID}.json，请选择 PokeFleet 库存备份 ZIP');
  return result;
}
