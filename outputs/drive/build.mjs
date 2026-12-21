import { writeFile, copyFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const icons = createRequire(import.meta.url)('lucide');
const names = `RefreshCw Check CheckCheck CircleCheck Cloud CloudUpload FolderPlus Search X
  List LayoutGrid ArrowUpDown ArrowUp ArrowDown ArrowUpNarrowWide ArrowDownWideNarrow
  ChevronDown ChevronRight ChevronLeft FolderOpen HardDrive Folder Files File FileText
  FileImage Image Video Music Headphones FileArchive FileCode FileSpreadsheet FileChartColumn
  Play Sparkles Upload Download PencilLine FolderInput Trash2 Eye Ellipsis Clock3
  CircleAlert Info LoaderCircle Plus Minus ArrowLeft Maximize2 RotateCw CalendarClock
  CircleHelp Paperclip CloudCheck CloudOff Boxes Layers Settings SlidersHorizontal
  ArrowUpAz ArrowDownAz FolderClosed FolderTree FilePenLine`.split(/\s+/);
const symbols = names.map(name => {
  const paths = icons[name].map(([tag, attrs]) => {
    const props = Object.entries(attrs).map(([k,v]) => k+'="'+v+'"').join(' ');
    return '<'+tag+' '+props+'/>';
  }).join('');
  return '<symbol id="'+name+'" viewBox="0 0 24 24">'+paths+'</symbol>';
});
await writeFile('public/icons.svg','<svg xmlns="http://www.w3.org/2000/svg">'+symbols.join('\n')+'</svg>');
await copyFile('node_modules/@lobehub/icons-static-svg/icons/openai.svg','public/openai.svg');
