(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const ui={key:$('key-file'),keyText:$('key-text'),readKey:$('read-key-button'),file:$('update-file'),text:$('update-text'),status:$('access-status'),result:$('result'),preview:$('preview-button'),push:$('push-button'),form:$('contribution-form')};
  const encoder=new TextEncoder();
  let access=null,key=null,busy=false,previewedBody=null;
  const bytesEqual=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
  function base64(bytes){let s='';for(const v of bytes)s+=String.fromCharCode(v);return btoa(s);}
  function decodeBase64(s){return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
  async function hash(bytes){return new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));}
  const hex=bytes=>Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('');
  function reader(bytes){let at=0;return {
    int(){if(at+4>bytes.length)throw new Error('私钥格式无效');const n=new DataView(bytes.buffer,bytes.byteOffset+at,4).getUint32(0);at+=4;return n;},
    data(n){if(!Number.isInteger(n)||n<0||at+n>bytes.length)throw new Error('私钥格式无效');const out=bytes.slice(at,at+n);at+=n;return out;},
    string(){return this.data(this.int());},remaining(){return bytes.slice(at);}
  };}
  async function importOpenSsh(source){
    const begin=['-----BEGIN','OPENSSH PRIVATE KEY-----'].join(' '),end=['-----END','OPENSSH PRIVATE KEY-----'].join(' ');
    const trimmed=source.trim();if(!trimmed.startsWith(begin)||!trimmed.endsWith(end))throw new Error('请选择提供的 OpenSSH Ed25519 私钥文件');
    const encoded=trimmed.slice(begin.length,-end.length).replace(/\s/g,'');
    if(encoded.length>10000||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))throw new Error('私钥格式无效');
    const r=reader(decodeBase64(encoded));
    if(!bytesEqual(r.data(15),encoder.encode('openssh-key-v1\0')))throw new Error('私钥格式无效');
    const decoder=new TextDecoder();
    if(decoder.decode(r.string())!=='none'||decoder.decode(r.string())!=='none'||r.string().length||r.int()!==1)throw new Error('此页面仅支持提供的无口令单把 Ed25519 专用密钥');
    const publicBlob=r.string(),privateBlob=r.string();if(r.remaining().length)throw new Error('私钥格式无效');
    const p=reader(privateBlob);if(p.int()!==p.int()||decoder.decode(p.string())!=='ssh-ed25519')throw new Error('私钥类型或校验值无效');
    const publicBytes=p.string(),privateBytes=p.string();p.string();
    const padding=p.remaining();if(publicBytes.length!==32||privateBytes.length!==64||!bytesEqual(privateBytes.slice(32),publicBytes)||!padding.length||!padding.every((v,i)=>v===i+1))throw new Error('私钥校验失败');
    const pub=reader(publicBlob);if(decoder.decode(pub.string())!=='ssh-ed25519'||!bytesEqual(pub.string(),publicBytes)||pub.remaining().length)throw new Error('公私钥不匹配');
    const prefix=Uint8Array.from([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32]);
    const der=new Uint8Array(48);der.set(prefix);der.set(privateBytes.slice(0,32),16);
    const fingerprint='SHA256:'+base64(await hash(publicBlob)).replace(/=+$/,'');
    const signingKey=await crypto.subtle.importKey('pkcs8',der,{name:'Ed25519'},false,['sign']);
    privateBytes.fill(0);privateBlob.fill(0);der.fill(0);
    return {signingKey,fingerprint};
  }
  function show(message,error=false){ui.result.textContent=message;ui.result.classList.toggle('error',error);}
  function buttons(){ui.preview.disabled=busy||!key||!ui.file.files.length&&!ui.text.value.trim()||!access?.enabled;ui.push.disabled=ui.preview.disabled||!previewedBody;}
  async function loadAccess(){
    const response=await fetch('/api/data/info',{cache:'no-store'});const result=await response.json();if(!response.ok)throw new Error(result.error||'无法读取上传入口');access=result;
    ui.status.textContent=access.enabled?'资料专用密钥：'+access.fingerprint:'上传入口尚未启用；仍可下载当前资料库。';buttons();
  }
  async function readKey(source){
    key=null;previewedBody=null;buttons();
    try{
      if(source.length>16000)throw new Error('私钥文件过大');
      const parsed=await importOpenSsh(source);
      await loadAccess();if(parsed.fingerprint!==access.fingerprint)throw new Error('这把密钥不属于当前资料上传入口');
      key=parsed.signingKey;ui.keyText.value='';show('密钥已在本地读取，请选择或粘贴资料更新 JSON 并检查。');
    }catch(error){show(error.message,true);}finally{buttons();}
  }
  ui.key.addEventListener('change',async()=>{
    if(!ui.key.files.length)return;
    try{if(ui.key.files[0].size>16000)throw new Error('私钥文件过大');await readKey(await ui.key.files[0].text());}
    catch(error){key=null;show(error.message,true);buttons();}
  });
  ui.readKey.addEventListener('click',()=>readKey(ui.keyText.value));
  ui.file.addEventListener('change',()=>{previewedBody=null;show('');buttons();});
  ui.text.addEventListener('input',()=>{previewedBody=null;show('');buttons();});
  async function send(preview){
    if(busy||!key||!ui.file.files.length&&!ui.text.value.trim())return;
    busy=true;buttons();
    try{
      const file=ui.file.files[0];if(file?.size>8*1024*1024||ui.text.value.length>8*1024*1024)throw new Error('单批 JSON 不能超过 8 MB');
      const payload=JSON.parse((ui.text.value.trim()||await file.text()).replace(/^\uFEFF/,''));
      if(payload.format!=='corgi-query-update-v1')throw new Error('请选择资料更新 JSON，完整数据库快照不能直接当作更新提交');
      const body=JSON.stringify(payload);if(!preview&&body!==previewedBody)throw new Error('文件内容有变化，请重新检查');
      const timestamp=String(Date.now()),nonce=crypto.randomUUID().replace(/-/g,''),operation=preview?'preview':'push';
      const digest=hex(await hash(encoder.encode(body)));
      const message=encoder.encode(`corgi-query-data-v1\n${access.audience}\n${timestamp}\n${nonce}\n${operation}\n${digest}\n`);
      const signature=base64(new Uint8Array(await crypto.subtle.sign('Ed25519',key,message)));
      const response=await fetch('/api/data/'+operation,{method:'POST',headers:{'Content-Type':'application/json','X-Corgi-Timestamp':timestamp,'X-Corgi-Nonce':nonce,'X-Corgi-Signature':signature,'X-Corgi-Content-SHA256':digest},body});
      const result=await response.json();if(!response.ok)throw new Error(result.error||'提交失败');
      if(preview){previewedBody=body;show(`检查通过\n批次：${result.batchId}\n涉及型号：${result.updatedModels}，其中新增：${result.newModels}\n更新字段：${result.changedFields}\n尚未写入资料。`);}
      else{previewedBody=null;show(`${result.alreadyApplied?'此批次此前已经提交':'资料已保存'}\n批次：${result.batchId}\n涉及型号：${result.updatedModels}，其中新增：${result.newModels}\n更新字段：${result.changedFields}`);}
    }catch(error){if(preview)previewedBody=null;show(error.message,true);}finally{busy=false;buttons();}
  }
  ui.preview.addEventListener('click',()=>send(true));
  ui.form.addEventListener('submit',event=>{event.preventDefault();send(false);});
  loadAccess().catch(error=>show(error.message,true));
})();
