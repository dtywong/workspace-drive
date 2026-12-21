import { $,icon,esc,size,date,format,menu,dismiss,form,api,toast } from './ui.js';
import { preview } from './preview.js';

const labels = {folder:'資料夾',image:'圖片',text:'文字檔',video:'影片',audio:'音訊',pdf:'PDF',other:'檔案'};
const colors={
  photos:['#1983fa','#6ac4ff','#2b91ff','Image'],
  files:['#ffad23','#ffda6f','#ffb936','FileText'],
  uploads:['#03ae9d','#4fe0c3','#10bca6','CloudUpload'],
  drafts:['#8561ee','#bc9fff','#976bfb','FilePenLine'],
  generated:['#ff704b','#ffae80','#ff765a','Play'],
  audio:['#ea5795','#ff9fc4','#f15e9f','Music'],
  folder:['#4381ef','#86baff','#508af6','']
};
function folderArt(item) {
  const [back,top,bottom,symbol] = colors[item.category]||colors.folder;
  const key='folder-'+item.id;
  return '<svg aria-hidden="true" viewBox="0 0 88 72" class="folder" style="--tint:'+bottom+'33">'+
    '<defs><linearGradient id="'+key+'" x1="0" y1="0" x2=".25" y2="1"><stop stop-color="'+top+'"/><stop offset="1" stop-color="'+bottom+'"/></linearGradient></defs>'+
    '<path fill="'+back+'" d="M4 58V13Q4 4 13 4H31C37 4 37 11 44 11H75Q84 11 84 20V56Q84 65 75 65H14Q4 65 4 58Z"/>'+
    '<rect x="9" y="15" rx="5" width="70" height="37" fill="white" opacity=".88"/>'+
    '<path fill="url(#'+key+')" d="M2 27Q1.5 19 10 19H78Q86.5 19 86 27L83 59Q82 68 74 68H14Q6 68 5 59Z"/>'+
    '<path fill="none" stroke="white" stroke-opacity=".42" d="M2.5 27Q2 19.5 10 19.5H78Q86 19.5 85.5 27"/></svg>'+
    (symbol ? '<span class="fIcon '+symbol+'">'+icon(symbol)+'</span>':'');
}
const extOf=item=>(item.metadata?.originalName||item.name).split('.').pop().toUpperCase();
function type(item){
  if(item.kind==='folder')return labels.folder;
  const ext=extOf(item);
  if(ext==='MD'||ext==='MARKDOWN')return 'Markdown';
  if(ext==='TXT'||!(/^[A-Z0-9]{1,6}$/.test(ext))||!item.metadata?.originalName?.includes('.'))return labels[item.kind];
  return ext + (['image','video','audio'].includes(item.kind)?' '+labels[item.kind]:'');
}
function art(item){
  const {kind,id,mtime}=item;
  if(kind==='folder')return folderArt(item);
  if(kind==='image'||kind==='video'){
    return '<img loading="lazy" decoding="async" class="mediaThumb" src="/api/thumb/'+id+'?v='+mtime+'" alt="">'+
      (kind==='video'?'<span class="play">'+icon('Play')+'</span>':'');
  }
  const ext=extOf(item);
  const symbol=kind==='audio'?'Headphones':['ZIP','RAR','7Z','TAR','GZ'].includes(ext)?'FileArchive':
    ['CSV','XLS','XLSX'].includes(ext)?'FileSpreadsheet':['pdf','text'].includes(kind)?'FileText':'File';
  return '<span class="fileIcon '+kind+'">'+icon(symbol)+'</span>';
}
const isFolder=item=>item.kind==='folder';
const order={name:'名稱',mtime:'修改日期',size:'大小',kind:'類型'};
const collator=new Intl.Collator('zh-Hant',{numeric:true,sensitivity:'base'});
const readPref=()=>{try{return JSON.parse(localStorage.getItem('drive-view'))||{};}catch{return {};}};
const pref=readPref();
let view=pref.view==='list'?'list':'grid', sort=Object.hasOwn(order,pref.sort)?pref.sort:null, direction=pref.direction===-1?-1:1;
let all=[],index=new Map(),parent=null,refresh;
const query=$('query'), list=$('items');
function save() {
  try {localStorage.setItem('drive-view',JSON.stringify({view,sort,direction}));}catch{}
  render();
}
function compare(a,b){
  if(!sort)return 0;
  const diff=sort==='kind'?collator.compare(type(a),type(b)):sort==='name'?0:a[sort]-b[sort];
  return (diff||collator.compare(a.name,b.name))*direction;
}
export const currentFolder=()=>parent;
export function updateFiles(items,reload) {
  all=items;
  index=new Map(items.map(item=>[item.id,item]));
  refresh=reload;
  if(!index.has(parent))parent=null;
  render();
}
function parents(id){
  const entries=[];
  for(let f=index.get(id); f; f=index.get(f.parent)) entries.unshift(f);
  return entries;
}
function navigate(id,remember=true) {
  parent=id&&isFolder(index.get(id)||{})?id:null;
  query.value='';
  if(remember)history.pushState(null,'',parent?'#folder/'+parent:location.pathname);
  render();
}
export function followUrl(){navigate(location.hash.split('/')[1],false);}
addEventListener('popstate',followUrl);
function render(){
  dismiss();
  const key=query.value.trim().normalize('NFKC').toLowerCase();
  const data=all.filter(item=>key?item.name.normalize('NFKC').toLowerCase().includes(key):item.parent===parent).sort(compare);
  $('title').textContent=key?'搜尋結果':index.get(parent)?.name||'全部檔案';
  $('total').textContent=format(data.length);
  const path=$('crumbs');
  path.hidden=!parent;
  if(parent){
    path.innerHTML='<button data-folder="">全部檔案</button>'+parents(parent).map(f=>icon('ChevronRight')+'<button data-folder="'+f.id+'">'+esc(f.name)+'</button>').join('');
    path.scrollLeft=path.scrollWidth;
  }
  $('grid').setAttribute('aria-pressed',view==='grid');
  $('list').setAttribute('aria-pressed',view==='list');
  $('sort').innerHTML=icon(direction===1?'ArrowUpNarrowWide':'ArrowDownWideNarrow')+(order[sort]||'排序')+icon('ChevronDown');
  list.className=view;
  list.innerHTML=data.map(item=>{
    const name=esc(item.name);
    const info=isFolder(item)?format(item.count)+' 個項目':type(item)+' · '+size(item.size);
    const visual=['image','video'].includes(item.kind);
    return '<article class="item '+(visual?'visual':'')+'" data-id="'+item.id+'">'+
      '<button class="open" title="'+name+'"><span class="art">'+art(item)+'</span>'+
      '<span class="caption"><span class="name">'+name+'</span><span class="meta">'+info+'</span></span>'+
      '<time class="mtime">'+date(item.mtime)+'</time></button>'+
      '<button class="iconBtn more" aria-haspopup="true" aria-label="'+name+' 的選單">'+icon('Ellipsis')+'</button></article>';
  }).join('')||'<div class="empty">'+icon(key?'Search':'FolderOpen')+'<b>'+(key?'找不到符合的檔案或資料夾':'這個資料夾是空的')+'</b><p>'+(key?'試試其他關鍵字':'可以上傳檔案或新建資料夾')+'</p></div>';
}
list.addEventListener('error',e=>{
  if(e.target.matches('.mediaThumb')) e.target.parentNode.innerHTML='<span class="fileIcon">'+icon('FileImage')+'</span>';
},true);
$('crumbs').onclick=e=>{const btn=e.target.closest('button');if(btn)navigate(btn.dataset.folder||null);};
query.oninput=render;
$('grid').onclick=()=>{view='grid';save();};
$('list').onclick=()=>{view='list';save();};
$('sort').onclick=()=>menu($('sort'),[
  ...Object.entries(order).map(([key,label],i)=>[label,['FileText','CalendarClock','HardDrive','Layers'][i],()=>{sort=key;save();},sort===key]),
  null,['升序','ArrowUp',()=>{sort||='name';direction=1;save();},!!sort&&direction===1],
  ['降序','ArrowDown',()=>{sort||='name';direction=-1;save();},!!sort&&direction===-1],
  null,['預設順序','FolderTree',()=>{sort=null;direction=1;save();},!sort]
]);

async function mutate(endpoint,data,msg){
  await api(endpoint,data);
  await refresh();
  toast(msg);
}
function nameForm(item){
  const folder=!item||isFolder(item);
  const f=form(item?'重新命名':'新建資料夾','<label>'+(folder?'資料夾名稱':'檔案名稱')+
    '<input class="field" name="name" maxlength="255" autocomplete="off" placeholder="輸入名稱" autofocus required></label>',
    item?'儲存':'建立',async values=>{
      const name=values.get('name').trim();
      if(!name)throw new Error('請輸入名稱。');
      if(item)await mutate('rename',{id:item.id,name},'已重新命名');
      else {query.value='';await mutate('folder',{parent,name},'已建立資料夾');}
    });
  const field=f.elements.namedItem('name');
  field.value=item?.name||'';
  const dot=field.value.lastIndexOf('.');
  field.setSelectionRange(0,!folder&&dot>0?dot:field.value.length);
}
$('new').onclick=()=>nameForm();
function move(item){
  const options=[{id:'',path:'全部檔案'},...all.filter(isFolder).filter(f=>!parents(f.id).includes(item)).map(f=>({
    id:f.id,path:'全部檔案 / '+parents(f.id).map(p=>p.name).join(' / ')
  }))];
  form('移動到','<p class="hint">移動「'+esc(item.name)+'」</p><label>目的資料夾<select class="field" name="target" required>'+
    '<option value="" selected disabled>選擇位置</option>'+options.map(o=>'<option value="'+(o.id||'root')+'" '+((item.parent||'')===o.id?'disabled':'')+'>'+esc(o.path)+((item.parent||'')===o.id?'（目前位置）':'')+'</option>').join('')+
    '</select></label>','移動',v=>mutate('move',{id:item.id,parent:v.get('target')==='root'?null:v.get('target')},'已移動'));
}
function remove(item){
  form('確認刪除','<p class="description">要從雲端硬碟刪除「'+esc(item.name)+'」'+(isFolder(item)&&item.count?'與裡面的所有項目':'')+'嗎？</p>'+
    '<p class="hint">原檔會留在工作區，重新掃描時會略過。這個操作不會釋放磁碟空間。</p>',
    '確認刪除',()=>mutate('delete',{id:item.id,confirmed:true},'已從雲端硬碟刪除'),true);
}
list.onclick=e=>{
  const el=e.target.closest('.item');
  if(!el)return;
  const item=index.get(el.dataset.id);
  const open=()=>isFolder(item)?navigate(item.id):preview(item,type(item));
  const button=e.target.closest('.more');
  if(!button)return open();
  menu(button,[
    ['預覽','Eye',open],['下載','Download','/api/download/'+item.id],
    ['重新命名','PencilLine',()=>nameForm(item)],['移動到','FolderInput',()=>move(item)],
    null,['刪除','Trash2',()=>remove(item),false,true]
  ]);
};
