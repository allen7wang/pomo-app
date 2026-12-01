// Account-mode browser transport. A tab claims an exclusive editing lease and
// every mutation has its own identity, even when two mutations produce equal data.
export class AccountRequestError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

export async function openIdentitySession({ context, fetcher = fetch, tab = crypto.randomUUID(), onLock = () => {} }) {
  if (!context) throw new Error('缺少账号会话，请重新登录。');
  let locked = false, lease = false, external = 0;
  async function api(path, options = {}, { retry = true, parse = true } = {}) {
    for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
      try {
        const response = await fetcher(path, { ...options, credentials:'same-origin', cache:'no-store',
          signal: options.signal ?? AbortSignal.timeout(45000), headers:{...options.headers,'X-Study-Context':context,'X-Pomo-Tab':tab} });
        if ([401,403].includes(response.status)) { locked=true; lease=false; onLock(); throw new AccountRequestError('登录已变化，请重新进入。',response.status); }
        if (!response.ok) {
          const body = await response.json().catch(()=>null);
          throw new AccountRequestError(body?.error ?? '请求失败，请稍后重试。',response.status);
        }
        return parse ? await response.json() : null;
      } catch (error) {
        if (locked || !retry || attempt===1 || error.status && error.status < 500 && ![408,429].includes(error.status)) throw error;
      }
    }
  }
  function check(envelope) {
    if (envelope?.context !== context || !Number.isSafeInteger(envelope.revision) || envelope.revision < 0 || !envelope.state) throw new Error('无法确认账号记录版本。');
    return envelope;
  }
  const account = await api('/api/account');
  if (!account?.email || !account.issuer || !account.subject) throw new Error('无法确认当前账号。');
  async function acquire() {
    try { const data=check(await api('/api/edit-lease',{method:'POST'}));lease=true;return data; }
    catch(error){lease=false;throw error;}
  }
  async function release({keepalive=false}={}) {
    if (external || !lease) return false;
    try {await api('/api/edit-lease',{method:'DELETE',keepalive},{retry:false,parse:false});return true;}
    finally {lease=false;}
  }
  return {
    email:account.email, get writable(){return lease&&!locked;}, get externalBusy(){return external>0;},
    read:async()=>check(await api('/api/state')),
    acquire, release,
    async save(revision,state){
      const mutation=crypto.randomUUID();
      try {
        const data=check(await api('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision,state,mutation})}));
        if(data.revision!==revision+1||data.mutation!==mutation) throw new Error('保存回执无效。');
        return data;
      } catch(error){lease=false;throw error;}
    },
    async link(provider){await acquire();await api('/api/external-account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider})});},
    // The direct Habitica request is dispatched only after the same session and
    // tab renew their server lease. The external HTTP timeout is 15s, below 120s.
    async guardedFetch(url,options){
      external++;
      try{
        const destination=new URL(url);
        if(destination.origin!=='https://habitica.com'||!destination.pathname.startsWith('/api/v3/'))throw new Error('不受支持的外部服务地址。');
        if(!lease||locked)throw new Error('尚未取得编辑权。');
        await acquire();
        if(options.signal?.aborted)throw options.signal.reason;
        return await fetcher(url,options);
      }
      finally{external--;}
    },
    async checkSession(){await api('/api/account');},
    async logout(){if(external)throw new Error('外部服务请求仍在进行。');await release();await api('/logout',{method:'POST'},{retry:false,parse:false});locked=true;onLock();}
  };
}
