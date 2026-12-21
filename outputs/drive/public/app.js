import { $,api,esc,date,format,form,icon,modal,size,toast } from './ui.js';
import { updateFiles,currentFolder,followUrl } from './files.js';

let current,initialized=false,followTimer,batch,request=0;
const percent=n=>n==null?'—':format(n,2)+'%';
function bar(key,n){
  const target=$(key+'Bar');
  target.style.setProperty('--fill',(n||0)+'%');
  target.setAttribute('role','progressbar');
  if(n!=null)target.setAttribute('aria-valuenow',n);
  else target.removeAttribute('aria-valuenow');
}
function countdown(){
  const u=current?.usage;
  if(!u)return;
  const ts=u.resetAt;
  $('resetAt').textContent=ts?date(ts):'';
  const minutes=Math.ceil((ts-Date.now())/60000);
  const d=Math.floor(minutes/1440),h=Math.floor((minutes%1440)/60);
  const left=d>0?d+' 天 '+h+' 小時':(h>0?h+' 小時 ':'')+minutes%60+' 分鐘';
  $('countdown').textContent=!ts?'尚無重置時間':minutes<=0?'已到重置時間，待更新':left+'後重置';
}
setInterval(countdown,15000);
function meters(){
  const {items,disk,usage:u,lastScan}=current;
  const files=items.filter(i=>i.kind!=='folder');
  const bytes=files.reduce((sum,f)=>sum+f.size,0);
  const [num,unit]=size(disk.free).split(' ');
  $('free').textContent=num;
  $('unit').textContent=unit;
  $('disk').textContent=size(disk.used)+' / '+size(disk.total);
  const pct=100*disk.used/disk.total;
  $('diskPct').textContent=format(pct,1)+'%';
  bar('space',pct);
  $('filesSize').textContent=size(bytes);
  $('counts').textContent=format(files.length)+' 個檔案 · '+format(items.length-files.length)+' 個資料夾';
  $('other').textContent=size(Math.max(0,disk.used-bytes));
  $('lastSync').textContent=lastScan?'已同步 '+date(lastScan,false):'尚未同步';
  $('lastSync').title=lastScan?'上次掃描時間 '+date(lastScan):'尚未同步';
  $('plan').textContent=u.plan?u.plan.charAt(0).toUpperCase()+u.plan.slice(1):'未設定';
  $('plan').title=u.plan||'尚未設定方案';
  $('lastUsage').textContent='最後更新時間 '+(u.updatedAt?date(u.updatedAt):'—');
  $('lastUsage').title=u.source==='codex'?'來源為 Codex 帳戶的每週訂閱額度':'手動記錄';
  for(const key of ['weekly','extra']){
    $(key).textContent=percent(u[key]);
    $(key).classList.toggle('unknown',u[key]==null);
    bar(key,u[key]);
  }
  $('remaining').textContent=u.remaining==null?'剩餘 —　尚未提供':('剩餘 '+format(u.remaining)+' tokens');
  countdown();
}
function showError(message=''){
  $('error').hidden=!message;
  $('error').textContent=message;
  $('lastSync').classList.toggle('problem',!!message);
  if(message)$('lastSync').textContent='同步異常';
}
async function refresh(){
  const id=++request;
  const next=await api('state');
  if(id!==request)return;
  current=next;
  meters();
  updateFiles(next.items,refresh);
  if(!initialized){followUrl();initialized=true;}
  progress(next.scan);
  showError(next.scan.error);
}
function progress(scan){
  clearTimeout(followTimer);
  $('scanStatus').hidden=!scan.running;
  $('scan').disabled=scan.running;
  if(!scan.running)return;
  const meter=$('scanStatus').querySelector('progress');
  $('scanLabel').textContent=scan.total?'匯入中　'+scan.done+' / '+scan.total:'正在掃描工作區…';
  if(scan.total){meter.max=scan.total;meter.value=scan.done;}else meter.removeAttribute('value');
  followTimer=setTimeout(async()=>{
    try{
      const s=await api('progress');
      if(s.running)return progress(s);
      await refresh();
      if(!s.error)toast('同步完成，新增 '+s.stats.added+' 個檔案'+(s.stats.newlyMissing?'，找不到 '+s.stats.newlyMissing+' 個原檔':''));
    }catch(e){progress({running:false});showError('無法連線至雲端硬碟，請重新開啟本機服務。');}
  },360);
}
$('scan').onclick=async()=>{
  try { showError();progress(await api('scan',{})); }
  catch(e){showError(e.message);}
};
function quotaNote(){
  return '<p class="hint">每週用量是 Codex 訂閱額度的已用比例，不代表即時 token 餘額。額外 Token 由你手動記錄，留空表示未知。</p>';
}
$('about').onclick=()=>{
  const u=current?.usage;
  if(!u)return;
  modal('額度說明',quotaNote()+'<p class="description">每週資料來源為'+(u.source==='codex'?' Codex 帳戶':u.updatedAt?'手動更新':'尚未提供')+'。重置時間以此裝置的時區顯示。排程取得新額度時，只會更新方案、每週用量及重置時間。</p><p class="hint">額外 Token 最後更新時間 '+(u.extraUpdatedAt?date(u.extraUpdatedAt):'—')+'</p>');
};
$('manual').onclick=()=>{
  if(!current)return;
  const u=current.usage;
  function input(key,label,kind='number',options='min="0" max="100" step="any"'){
    return '<label>'+label+'<input class="field" name="'+key+'" type="'+kind+'" '+options+'></label>';
  }
  const f=form('手動更新用量',quotaNote()+'<div class="inputs">'+
    input('plan','目前方案','text','maxlength="48"')+input('weekly','每週已用（%）')+
    input('resetAt','重置日期與時間','datetime-local','')+
    input('extra','額外已用（%）')+input('remaining','剩餘 Token','number','min="0" step="1"')+'</div>',
    '儲存更新',async data=>{
      const amount=k=>data.get(k)===''?null:Number(data.get(k));
      const time=data.get('resetAt');
      const resetAt=time?(time===originalTime?u.resetAt:new Date(time).getTime()):null;
      await api('usage',{plan:data.get('plan'),weekly:amount('weekly'),extra:amount('extra'),remaining:amount('remaining'),resetAt});
      await refresh();
      toast('已儲存用量');
    });
  const originalTime=u.resetAt?date(u.resetAt).replaceAll('/','-').replace(' ','T'):'';
  for(const key of ['plan','weekly','extra','remaining','resetAt']){
    f.elements.namedItem(key).value=key==='resetAt'?originalTime:u[key]??'';
  }
};

const transfer=$('transfers');
function push(file,parent,update){
  return new Promise((resolve,reject)=>{
    const xhr=batch.xhr=new XMLHttpRequest();
    const params=new URLSearchParams({name:file.name});
    if(parent)params.set('parent',parent);
    xhr.open('POST','/api/upload?'+params);
    xhr.setRequestHeader('X-Drive','1');
    xhr.setRequestHeader('Content-Type','application/octet-stream');
    xhr.responseType='json';
    xhr.upload.onprogress=e=>update(e.loaded);
    xhr.onload=()=>xhr.status===201?resolve(xhr.response):reject(Error(xhr.response?.error||'無法儲存檔案。'));
    xhr.onerror=()=>reject(Error('無法連線，請稍後再試。'));
    xhr.onabort=()=>reject(Error('已停止上傳。'));
    xhr.send(file);
  });
}
async function upload(files) {
  if(!files.length||batch)return;
  const parent=currentFolder(),total=files.reduce((n,f)=>n+f.size,0);
  let done=0,count=0;
  const failures=[],names=[];
  batch={};
  $('upload').disabled=true;
  transfer.hidden=false;
  const meter=transfer.querySelector('progress');
  meter.value=0;
  try {
    for(const [i,file] of files.entries()){
      transfer.querySelector('span').textContent='上傳中 '+(i+1)+' / '+files.length+'　'+file.name;
      try{
        const saved=await push(file,parent,bytes=>meter.value=100*(done+bytes)/(total||1));
        count++;
        if(saved.name!==file.name)names.push(saved.name);
      }catch(err){failures.push(file.name+'　'+err.message);}
      done+=file.size;
      if(batch.stop)break;
    }
    $('query').value='';
    await refresh();
    if(failures.length)modal('已上傳 '+count+' 個檔案','<p class="hint">'+failures.map(esc).join('<br>')+'</p>');
    else toast(names.length?'已自動更名為 '+names.join('、'):'已上傳 '+count+' 個檔案');
  }catch(err){showError(err.message);}
  finally{batch=null;$('upload').disabled=false;transfer.hidden=true;}
}
transfer.querySelector('button').onclick=()=>{if(batch){batch.stop=true;batch.xhr?.abort();}};
$('upload').onclick=()=>$('picker').click();
$('picker').onchange=e=>{upload([...e.target.files]);e.target.value='';};
document.addEventListener('dragover',e=>{
  if(!e.dataTransfer.types.includes('Files'))return;
  e.preventDefault();
  if(!$('modal').open&&!batch)$('drop').hidden=false;
});
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('drop').hidden=true;});
document.addEventListener('drop',e=>{
  e.preventDefault();
  $('drop').hidden=true;
  if(!$('modal').open)upload([...e.dataTransfer.files]);
});
function initial(){
  refresh().catch(()=>showError('無法讀取工作區，請確認本機服務正在執行，再重新整理。'));
}
initial();
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&!batch&&!$('modal').open&&initialized)initial();
});
setInterval(()=>{
  if(!document.hidden&&!batch&&!$('modal').open&&$('popup').hidden&&!$('scan').disabled)initial();
},60000);
