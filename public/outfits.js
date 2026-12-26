// Deterministic, catalog-only recommendations. All amounts are whole KGS.
export const occasions = [
  ['casual','На каждый день','Прогулки, встречи, город','KIP-BORDEAUX'],
  ['office','В офис','Работа и деловые встречи','KIP-HERITAGE'],
  ['date','На свидание','Ужин или вечер вдвоём','KIP-COCOA'],
  ['event','На торжество','Свадьба или праздник','KIP-TOBACCO']
];
export const styles = [
  ['classic','Классика','KIP-TOBACCO'],
  ['smart','Смарт-кэжуал','KIP-HERITAGE'],
  ['relaxed','Свободный','KIP-STONE']
];
export const palettes = [
  ['earth','Тёплые',['#bca582','#886149','#4d332b']],
  ['neutral','Нейтральные',['#dbdbd6','#898b88','#343538']],
  ['cool','Холодные',['#c8deea','#8299aa','#303f55']],
  ['accent','Акцентные',['#c98776','#822b38','#5c1927']]
];
const profile = {
  'KIP-TOBACCO':['earth',3], 'KIP-MIST':['neutral',0], 'KIP-HERITAGE':['earth',3],
  'KIP-BORDEAUX':['accent',1], 'KIP-GRAPHITE':['neutral',1], 'KIP-COCOA':['earth',2],
  'KIP-PASTELS':['cool',2], 'KIP-STONE':['earth',1]
};
function tone(item){
  const color=item.color.toLowerCase();
  if(/какао|корич|беж|шокол|песоч|табач|camel|brown/.test(color))return 'earth';
  if(/серый|графит|белый|ч[её]рн|чёрный|молоч|grey|black|white/.test(color))return 'neutral';
  if(/голуб|син|бирюз|blue|navy/.test(color))return 'cool';
  if(/борд|винн|красн|розов|оранж|жёлт|red/.test(color))return 'accent';
  return profile[item.sku]?.[0]||'other';
}
const formality=item=>profile[item.sku]?.[1]??({shirt:3,trousers:3,knit:2,outfit:2,outer:1}[item.category]??1);
const occasionsRank={
  casual:{outer:6,knit:4,shirt:2,outfit:5,trousers:4},
  office:{outer:0,knit:5,shirt:6,outfit:3,trousers:6},
  date:{outer:4,knit:6,shirt:3,outfit:6,trousers:4},
  event:{outer:0,knit:3,shirt:6,outfit:8,trousers:6}
};
// A pre-styled set already includes its own layers. Never charge twice for them.
const pairs=[['outer','shirt'],['outer','knit'],['knit','shirt'],['shirt','trousers'],['knit','trousers']];
export const lookId=items=>items.map(item=>item.sku).sort().join(',');
export const fits=(item,size)=>item.variants.some(v=>v.stock>0&&(!size||size===v.size));
export function describe(items){
  const [a,b]=items;
  if(!b)return a.detail||a.name;
  const specific={
    'KIP-COCOA,KIP-PASTELS':'Голубая рубашка контрастирует с тёмным кардиганом. Оставьте верхнюю пуговицу расстёгнутой, чтобы был виден светлый воротник.',
    'KIP-HERITAGE,KIP-PASTELS':'Светлая рубашка подчёркивает V-образный вырез жилета. Для офиса расправьте воротник и оставьте манжеты на виду.',
    'KIP-HERITAGE,KIP-STONE':'Песочная рубашка и коричневый жилет близки по тону. Закатайте рукава до локтя, чтобы открыть запястья и облегчить силуэт.',
    'KIP-BORDEAUX,KIP-STONE':'Бордовая куртка задаёт акцент, а песочная рубашка делает его мягче. Носите куртку расстёгнутой.',
    'KIP-GRAPHITE,KIP-PASTELS':'Голубой воротник выделяется на фоне графитовой куртки. Оставьте молнию чуть ниже груди, чтобы показать рубашку.',
    'KIP-COCOA,KIP-STONE':'Песочный цвет и какао хорошо смотрятся вместе. Выпустите воротник рубашки поверх тёмного трикотажа.'
  }[lookId(items)];
  if(specific)return specific;
  const styling={
    'outer-shirt':'Оставьте куртку расстёгнутой, чтобы показать воротник рубашки.',
    'outer-knit':'Наденьте трикотаж под куртку. Проверьте, удобно ли сгибать руки в двух слоях.',
    'knit-shirt':'Выпустите воротник рубашки поверх трикотажа, а манжеты оставьте чуть видимыми.',
    'shirt-trousers':'Заправьте рубашку в брюки, чтобы подчеркнуть линию пояса.',
    'knit-trousers':'Носите трикотаж навыпуск до линии пояса брюк.'
  }[a.category+'-'+b.category];
  const color= tone(a)===tone(b)&&tone(a)!=='other'?'Близкие оттенки объединяют слои, а разница фактур добавляет глубину.':
    tone(a)==='accent'?'Акцентный верх задаёт цвет всему образу.':tone(b)==='cool'?'Холодный оттенок второго слоя освежает сочетание.':
    tone(b)==='earth'?'Тёплый оттенок второго слоя смягчает контраст.':'Такое сочетание сохраняет чёткую линию силуэта.';
  return color+' '+styling;
}
export function rankLooks(catalog,{occasion,style,colors,size,budget}){
  const rank=occasionsRank[occasion]||occasionsRank.casual;
  const target={classic:3,smart:2,relaxed:0}[style];
  const score=p=>rank[p.category]-Math.abs(formality(p)-target)*2
    +(colors.includes(tone(p))?8:0)+(p.photo?1:0);
  const byType=new Map(), looks=[];
  const eligible=catalog.filter(item=>item.price<=budget&&fits(item,size)&&Object.hasOwn(rank,item.category));
  function add(items){
    const total=items.reduce((n,item)=>n+item.price,0);
    if(total>budget)return;
    const complete=items.length===2||items[0].category==='outfit';
    const formal=items.reduce((n,item)=>n+formality(item),0)/items.length;
    const palette=items.map(tone);
    const harmony=palette.includes('accent')&&palette.includes('cool')?-2:0;
    const occasionFit=items.reduce((sum,p)=>sum+({
      casual:{'KIP-BORDEAUX':2,'KIP-MIST':1},
      office:{'KIP-HERITAGE':3,'KIP-MIST':-4},
      date:{'KIP-COCOA':2,'KIP-BORDEAUX':2},
      event:{'KIP-TOBACCO':4,'KIP-MIST':-8,'KIP-HERITAGE':2}
    }[occasion]?.[p.sku]||0),0);
    const points=occasionFit+items.reduce((n,item)=>n+score(item),0)/items.length+harmony
      +(items.length===2?2:0)+(items[0].category==='outfit'&&occasion==='event'?3:0);
    looks.push({items,total,formal,complete,points,id:lookId(items),palette:palette.sort().join(',')});
  }
  for(const item of eligible){
    if(!byType.has(item.category))byType.set(item.category,[]);
    byType.get(item.category).push(item);
    add([item]);
  }
  // Bound the cross-product for large imports while keeping low-budget options.
  for(const [category,list] of byType){
    if(list.length<=36)continue;
    const top=list.sort((a,b)=>score(b)-score(a)).slice(0,24);
    const cheap=list.sort((a,b)=>a.price-b.price).slice(0,12);
    byType.set(category,[...new Set([...top,...cheap])]);
  }
  for(const [first,second] of pairs){
    for(const a of byType.get(first)||[])for(const b of byType.get(second)||[])add([a,b]);
  }
  return looks.sort((a,b)=>Number(b.complete)-Number(a.complete)||b.points-a.points||a.total-b.total);
}
export function shortlist(ranked){
  const pool=ranked.filter(look=>look.complete===ranked[0].complete);
  const picks=[],used=new Set();
  while(picks.length<3&&pool.length){
    // Prefer a different lead photo, unless it would undermine the request.
    const value=look=>look.points-3*look.items.filter(p=>used.has(p.sku)).length
      - (picks.some(p=>p.items[0].sku===look.items[0].sku)?5:0);
    const best=pool.reduce((a,b)=>value(a)>=value(b)?a:b);
    picks.push(best);
    best.items.forEach(p=>used.add(p.sku));
    pool.splice(pool.indexOf(best),1);
  }
  return picks;
}
export function alternatives(ranked,current,action){
  const slot=current.items.find(item=>item.sku===action);
  return ranked.filter(next=>{
    if(current.id===next.id||current.complete!==next.complete)return false;
    if(slot){
      return next.items.length===current.items.length&&next.items.some(p=>p.category===slot.category&&p.sku!==slot.sku)
        &&current.items.every(p=>p===slot||next.items.some(other=>other.sku===p.sku));
    }
    if(action==='cheaper')return next.total<current.total;
    if(action==='formal')return next.formal>current.formal;
    if(action==='colors')return next.palette!==current.palette;
    return false;
  });
}

// Interpret local catalog search terms only. Never persist the shopper's message.
export function parseBrief(text){
  const t=text.toLowerCase().replace(/ё/g,'е');
  const result={};
  const match=rules=>rules.find(([,pattern])=>pattern.test(t))?.[0];
  const occasion=match([['event',/свадь|свадеб|торжеств|праздник|выпускн/],['office',/офис|работ|делов|собесед|переговор/],['date',/свидан|ужин|ресторан/],['casual',/повседнев|прогул|кажд(ый|ого) день|город|кэжуал/] ]);
  if(occasion)result.occasion=occasion;
  const style=match([['classic',/классик|классич|строг/],['relaxed',/расслаб|свободн|оверсайз/],['smart',/смарт|smart/] ]);
  if(style)result.style=style;
  const colors=[['earth',/теплы|коричнев|беж|песочн|шоколад|какао/],['cool',/холодн|голуб|син(ий|юю|их|яя|его)/],['accent',/бордов|акцент|красн/],['neutral',/графит|нейтраль|черн|сер(ый|ую|ого|ая)|бел(ый|ую|ого|ая)/]].filter(([,re])=>re.test(t));
  if(colors.length)result.colors=colors.map(([id])=>id);
  const category=match([['outer',/куртк|курток/],['shirt',/рубаш|сорочк/],['knit',/трикотаж|кардиган|жилет/],['trousers',/брюк/]]);
  if(category)result.category=category;
  const size=t.match(/(?:^|[\s,:;]|размер\s*)([xх]{0,4}[lsл]|[xх]{1,2}с|[мm])(?=$|[\s,;.!])/u)?.[1]?.replaceAll('х','x').replace('м','m').replace('с','s').replace('л','l').toUpperCase()
    ||t.match(/размер[а-я]*\s*[:=-]?\s*(с)(?=$|[\s,;.!])/u)?.[1]?.replace('с','S')
    ||t.match(/(?:размер[а-я]*|р-р)\s*[:=-]?\s*(\d{2,3})(?!\d)/)?.[1];
  if(size)result.size=size;
  const amount=t.match(/(?:до|бюджет(?:ом)?|максимум|не дороже)\s*(?:в\s*)?[:=-]?\s*(\d+(?:[ \u00a0\u202f.,]\d{3})*)(?:\s*(тыс|[кk](?=\s|$|[.,])))?/u)
    ||t.match(/(\d+(?:[ \u00a0\u202f.,]\d{3})*)\s*(тыс|[кk](?=\s|$)|сом|kgs)/u)
    ||t.match(/(?:^|\s)(\d{1,3}\s\d{3}|\d{4,7})(?!\d)/);
  if(amount)result.budget=Number(amount[1].replace(/\D/g,''))*(/^(тыс|к|k)$/.test(amount[2])?1000:1);
  return result;
}
