export function friendCodes(input) {
  const lines = String(input).split(/[\n,，;；]+/).map(s => s.replace(/[\s-]/g, '')).filter(Boolean);
  if (!lines.length || lines.some(code => !/^\d{12}$/.test(code))) throw Error('每行填写一个 12 位好友码');
  return [...new Set(lines)];
}

export function numberedLabels(accounts, prefix, start, width) {
  if (String(start).trim() === '' || !Number.isSafeInteger(Number(start)) || Number(start) < 0 ||
      !Number.isSafeInteger(Number(start) + accounts.length - 1)) throw Error('请输入有效的起始编号');
  return accounts.map(({id}, index) => ({
    id, label: prefix + String(Number(start) + index).padStart(width, '0')
  }));
}

export async function sendValueInvites({id, codes,jobId}, {api, storage, sessions, check}) {
  const key = 'pokefleet_friend_invites_' + id;
  const records = (await storage.get(key))[key] ?? {};
  const save = () => storage.set({[key]: records});
  const todo = codes.filter(code => !['sent','unknown'].includes(records[code]?.state));
  if (todo.length) {
    try {
      await check();
      await sessions.ensure(id);
      for (const code of todo) {
        await check();
        // Commit the intention before the call so a crash cannot resend it.
        records[code] = {state:'unknown', at:Date.now(),...(jobId?{jobId}:{})};
        await save();
        try {
          const result = await api.request('/api/game/send_friend_invite', {
            credentialId:id, method:'POST', body:{friend_code:code}, timeoutMs:20000, noAuthRetry:true
          });
          if (result?.result === 'SUCCESS') records[code].state = 'sent';
          else if (result?.result) records[code] = {state:'failed', message:String(result.result)};
        } catch (error) {
          const rejected = error.status >= 400 && error.status < 500 && error.status !== 408;
          records[code] = {state:rejected ? 'failed' : 'unknown', message:error.message,...(jobId?{jobId}:{})};
          await save();
          if ([401,429].includes(error.status)) throw error;
        }
        await save();
      }
    } finally { await sessions.release(); }
  } else if (await sessions.status()) await sessions.release();
  const issues = codes.filter(code => records[code]?.state !== 'sent');
  if (issues.length) throw Error(issues.map(code => code+' '+(records[code]?.state==='unknown'?'结果未知':records[code]?.message||'未发送')).join('、'));
}

export function listedLabels(accounts, input) {
  const text = String(input).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text ? text.split('\n') : [];
  if (lines.at(-1) === '') lines.pop(); // Text editors usually terminate the final line.
  if (lines.length !== accounts.length) {
    throw Error('需要 '+accounts.length+' 个名称，当前有 '+lines.length+' 行。每行对应预览中的一个账号。');
  }
  return accounts.map(({id}, index) => {
    const label = lines[index].trim();
    if (!label) throw Error('第 '+(index+1)+' 行名称为空，请填写后再提交。');
    return {id, label};
  });
}
