import { $,icon,esc,modal,size,date } from './ui.js';

export async function preview(item,type) {
  const file='/api/file/'+item.id;
  const cancel=new AbortController();
  let job;
  modal(item.name,'<div class="preview" id="viewer"></div><div class="previewFoot"><div class="subtle">'+esc(type)+' · '+size(item.size)+'<br>修改於 '+date(item.mtime)+'</div><a class="btn primary" href="/api/download/'+item.id+'" download>'+icon('Download')+'下載</a></div>',true,()=>{
    cancel.abort();
    job?.destroy();
  });
  const box=$('viewer');
  const failed=()=>{box.innerHTML='<div class="empty">'+icon('File')+'這個檔案無法在瀏覽器預覽，請下載原檔。</div>';};
  try{
    if (item.kind==='text') {
      const limit=1024*1024;
      const res=await fetch(file,{headers:item.size>limit?{Range:'bytes=0-'+(limit-1)}:{},signal:cancel.signal});
      if(!res.ok)throw Error();
      const pre=document.createElement('pre');
      const text=await res.text();
      pre.textContent=text;
      if(res.status===206)pre.textContent+='\n\n… 僅預覽前 1 MiB，請下載以查看全文。';
      if(type==='Markdown' && text.length<200000 && res.status!==206){
        const [{marked},{default:purify}]=await Promise.all([import('/vendor/marked.js'),import('/vendor/purify.js')]);
        const rendered=document.createElement('article');
        rendered.className='markdown';
        // No file-supplied links, styles, embeds or attributes enter the app.
        const safe=purify.sanitize(marked.parse(text),{
          ALLOWED_TAGS:'h1 h2 h3 h4 h5 h6 strong b i em del code pre p ul ol li hr br blockquote table thead tbody tr th td'.split(' '),
          ALLOWED_ATTR:[],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,RETURN_DOM_FRAGMENT:true
        });
        rendered.append(safe);
        const toggle=document.createElement('button');
        toggle.className='link';
        toggle.textContent='檢視原文';
        toggle.onclick=()=>{
          pre.hidden=!pre.hidden;
          rendered.hidden=!rendered.hidden;
          toggle.textContent=pre.hidden?'檢視原文':'檢視排版';
        };
        pre.hidden=true;
        box.append(toggle,rendered,pre);
      } else box.append(pre);
    } else if(item.kind==='pdf'){
      box.innerHTML='<p>正在開啟 PDF…</p>';
      const pdfjs=await import('/pdf/build/pdf.min.mjs');
      if(cancel.signal.aborted)return;
      pdfjs.GlobalWorkerOptions.workerSrc='/pdf/build/pdf.worker.min.mjs';
      job=pdfjs.getDocument({url:file, cMapUrl:'/pdf/cmaps/', cMapPacked:true,
        standardFontDataUrl:'/pdf/standard_fonts/',wasmUrl:'/pdf/wasm/',iccUrl:'/pdf/iccs/',
        isEvalSupported:false,stopAtErrors:false});
      const doc=await job.promise;
      let page=1;
      box.innerHTML='<div class="pages"><button class="iconBtn" aria-label="上一頁">'+icon('ChevronLeft')+'</button><span></span><button class="iconBtn" aria-label="下一頁">'+icon('ChevronRight')+'</button></div><div class="paper"><canvas></canvas></div>';
      const canvas=box.querySelector('canvas'), [prev,next]=box.querySelectorAll('button');
      const render=async n=>{
        page=n;
        prev.disabled=next.disabled=true;
        box.querySelector('span').textContent=page+' / '+doc.numPages;
        const p=await doc.getPage(n);
        const natural=p.getViewport({scale:1});
        const scale=Math.min(3,1800/natural.width,2400/natural.height);
        const viewport=p.getViewport({scale});
        canvas.width=viewport.width;
        canvas.height=viewport.height;
        await p.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise;
        prev.disabled=n<=1;
        next.disabled=n>=doc.numPages;
        canvas.parentElement.scrollTop=0;
      };
      prev.onclick=()=>render(page-1).catch(failed);
      next.onclick=()=>render(page+1).catch(failed);
      await render(1);
    } else if(['image','video','audio'].includes(item.kind)){
      const tag=document.createElement(item.kind==='image'?'img':item.kind);
      if(tag.tagName==='IMG')tag.alt=item.name;
      else{tag.controls=true;tag.preload='metadata';tag.playsInline=true;}
      tag.onerror=failed;
      tag.src=file;
      box.append(tag);
    } else failed();
  } catch {if(!cancel.signal.aborted)failed();}
}
