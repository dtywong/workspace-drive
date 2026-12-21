export const $ = id => document.getElementById(id);
export const esc = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
export const icon = name => '<svg class="icon" aria-hidden="true"><use href="/icons.svg#'+name+'"/></svg>';
for (const el of document.querySelectorAll('[data-icon]')) el.outerHTML = icon(el.dataset.icon);

export const format = (value, digits=0) => value.toLocaleString('zh-TW',{maximumFractionDigits:digits});
export function size(value) {
  const units = ['B','KB','MB','GB','TB','PB'];
  const n = value ? Math.min(5,Math.floor(Math.log10(value)/3)) : 0;
  return format(value/1000**n,n===0?0:(value/1000**n<10?2:1))+' '+units[n];
}
export const pad = n => String(n).padStart(2,'0');
export function date(ms,year=true) {
  const d = new Date(ms);
  return (year ? d.getFullYear()+'/' : '')+pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());
}
export async function api(action, data) {
  const response = await fetch('/api/'+action, data ? {method:'POST',body:JSON.stringify(data),
    headers:{'Content-Type':'application/json','X-Drive':'1'}} : {});
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || '操作失敗。');
  return json;
}

let timer;
export function toast(message) {
  clearTimeout(timer);
  $('toast').textContent=message;
  $('toast').hidden=false;
  timer=setTimeout(() => $('toast').hidden=true,3500);
}

const pop=$('popup');
let trigger;
export function dismiss() {
  pop.hidden=true;
  trigger?.setAttribute('aria-expanded','false');
  trigger=null;
}
export function menu(button,entries) {
  if (trigger===button) return dismiss();
  dismiss();
  trigger=button;
  trigger.setAttribute('aria-expanded','true');
  pop.replaceChildren();
  for (const entry of entries) {
    if (!entry) { pop.append(document.createElement('hr')); continue; }
    const [title,name,fn,active=false,danger=false]=entry;
    const row=document.createElement(typeof fn==='string'?'a':'button');
    row.className='menuRow'+(active?' chosen':'')+(danger?' danger':'');
    row.innerHTML=icon(name)+esc(title)+(active?icon('Check'):'');
    if (typeof fn==='string') { row.href=fn; row.download=''; }
    row.onclick=()=>{dismiss(); if (typeof fn==='function') fn();};
    pop.append(row);
  }
  pop.hidden=false;
  const box=button.getBoundingClientRect();
  const {offsetWidth:w,offsetHeight:h}=pop;
  pop.style.left=Math.max(8,Math.min(innerWidth-w-8,box.right-w))+'px';
  const below=innerHeight-box.bottom;
  const y=below>h+12 || below>box.top ? box.bottom+6 : box.top-h-6;
  pop.style.top=Math.max(8,Math.min(innerHeight-h-8,y))+'px';
  pop.querySelector('.menuRow').focus({preventScroll:true});
}
document.addEventListener('pointerdown',e=>{
  if (!pop.contains(e.target)&&!trigger?.contains(e.target)) dismiss();
});
document.addEventListener('keydown',e=>{
  if (!trigger) return;
  if (e.key==='Escape'){trigger.focus({preventScroll:true});dismiss();}
  else if (e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();
    const rows=Array.from(pop.querySelectorAll('.menuRow'));
    rows[(rows.indexOf(document.activeElement)+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length].focus();
  } else if (e.key==='Tab') dismiss();
});
addEventListener('resize',dismiss);
addEventListener('scroll',dismiss);

const dialog=$('modal');
let dispose;
export function close() { dialog.close(); }
dialog.querySelector('.iconBtn').onclick=close;
dialog.addEventListener('click',e=>{
  if(e.target!==dialog)return;
  const rect=dialog.getBoundingClientRect();
  if (e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom) close();
});
dialog.onclose=()=>{
  if(dialog.open)return;
  dispose?.();
  dispose=undefined;
  $('modalBody').replaceChildren();
};
export function modal(title,html,wide=false,cleanup) {
  dispose?.();
  dispose=cleanup;
  dialog.className=wide?'wide':'';
  $('modalTitle').textContent=title;
  $('modalBody').innerHTML=html;
  dialog.showModal();
}
export function form(title,html,submit,action,danger=false){
  modal(title,'<form>'+html+'<p class="warning" role="alert"></p><div class="foot"><button type="button" class="btn white" id="cancel">取消</button><button class="btn primary '+(danger?'red':'')+'">'+submit+'</button></div></form>');
  $('cancel').onclick=close;
  const f=dialog.querySelector('form');
  const send=f.querySelector('.primary');
  f.onsubmit=async e=>{
    e.preventDefault();
    if(send.disabled)return;
    send.disabled=true;
    try {
      await action(new FormData(f));
      if(f.isConnected)close();
    } catch(err){f.querySelector('.warning').textContent=err.message;}
    finally {send.disabled=false;}
  };
  return f;
}
