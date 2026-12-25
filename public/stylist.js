import {occasions,styles,palettes,rankLooks,shortlist,alternatives,describe,parseBrief} from './outfits.js';


const arrow=`<svg aria-hidden="true" width="23" height="20" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="1.35"><path d="M1 10h21m-8-8 8 8-8 8"/></svg>`;
const choice=(list,key,def)=>list.some(([id])=>id===key)?key:def;

export async function mountStylist(ctx){
  const {catalog,session,stockSizes,layout,by,safe,money,icon,productUrl,fittingUrl,
    options,openLook,saved,api,readLookDraft,remaining}=ctx;
  const css=document.createElement('link');
  css.rel='stylesheet';
  css.href=new URL('stylist.css',import.meta.url).href;
  await new Promise((resolve,reject)=>{
    css.onload=resolve;
    css.onerror=()=>reject(new Error('Не удалось загрузить страницу стилиста.'));
    document.head.append(css);
  });
  const price=n=>money.format(n)+' сом';
  const sizes=stockSizes(catalog);
  const query=new URLSearchParams(location.search);
  const budget=Number(query.get('budget'));
  const prefs={
    occasion:choice(occasions,query.get('occasion'),'casual'),
    style:choice(styles,query.get('style'),'smart'),
    colors:palettes.map(([id])=>id).filter(id=>query.getAll('tone').includes(id)),
    size:/^(?:X{0,4}[SL]|M|\d{2,3})$/.test(query.get('size'))||sizes.includes(query.get('size'))?query.get('size'):'',
    budget:Number.isInteger(budget)&&budget>0&&budget<=2000000?budget:2000000
  };
  const defaults={occasion:'casual',style:'smart',colors:[],size:'',budget:2000000};
  const types={outer:'Куртки',shirt:'Рубашки',knit:'Трикотаж',trousers:'Брюки'};
  let category=Object.hasOwn(types,query.get('type'))?query.get('type'):'';
  let anchor=catalog.find(p=>p.sku===query.get('item'));
  let ranked=[],picks=[],working=false,undo=null;
  const buyer=session.user?.role==='buyer';
  const shelfKey='kip.outfits.device';
  const accountPath='/account/outfits';
  let accountLooks=[],loadIssue=false;
  if(buyer){
    try{accountLooks=(await api(accountPath)).looks;}
    catch{loadIssue=true;}
  }
  function shelf(){
    if(buyer)return accountLooks;
    try {
      const list=JSON.parse(localStorage.getItem(shelfKey)||'[]');
      return list.filter(look=>typeof look.id==='string'&&Array.isArray(look.colors)
        &&occasions.some(([key])=>key===look.occasion)&&styles.some(([key])=>key===look.style));
    }catch{return [];}
  }
  async function persist(look,remove=false){
    if(buyer){
      accountLooks=(await api(accountPath,{...look,remove})).looks;
      loadIssue=false;
    }else{
      const list=shelf().filter(l=>l.id!==look.id);
      if(!remove)list.unshift(look);
      localStorage.setItem(shelfKey,JSON.stringify(list));
    }
    updateShelfCount();
  }
  function updateShelfCount(){
    const count=shelf().length;
    by('my-outfits').innerHTML=icon('heart')+'Мои образы'+(count?' · '+count:'');
  }
  layout(`<section class="studio shell">
    <div class="studio-top"><h1>Стилист KiP</h1><button type="button" id="my-outfits" aria-haspopup="dialog"></button></div>
    <form id="brief">
      <input id="style-query" aria-label="Опишите нужный образ" type="search" placeholder="На свадьбу до 20 000 сом, размер M" maxlength="200" autocomplete="off">
      <button type="submit">Подобрать ${arrow}</button>
    </form>
    <div class="studio-bar">
      <div id="occasions" role="group" aria-label="Повод">${occasions.map(([id,label])=>`<button data-occasion="${id}">${id==='event'?'На свадьбу':label}</button>`).join('')}</div>
      <div class="studio-limits">
        <select id="style-size" aria-label="Размер"></select>
        <label>До <input id="style-budget" aria-label="Максимальная цена в сомах" type="number" min="1" max="2000000" inputmode="numeric" placeholder="—"> сом</label>
        <button id="style-more" aria-label="Стиль и цвет" aria-expanded="false" aria-controls="style-refinements">Стиль ＋</button>
        <button id="style-reset" class="simple">Сбросить</button>
      </div>
    </div>
    <div id="style-refinements" hidden>
      <div role="group" aria-label="Стиль">${styles.map(([id,name])=>`<button data-style="${id}">${name}</button>`).join('')}</div>
      <div role="group" aria-label="Предпочтительные оттенки">${palettes.map(([id,name,colors])=>`<button data-tone="${id}"><i aria-hidden="true" style="background:linear-gradient(90deg,${colors[0]} 33%,${colors[1]} 33% 66%,${colors[2]} 66%)"></i>${name}</button>`).join('')}</div>
    </div>
    <div id="criteria"></div>
    <p id="style-status" role="status"></p>
    <div id="style-answer"></div>
    <p class="studio-foot">Наличие и время примерки подтвердит консультант в WhatsApp.${session.demo?' Цены и остатки демонстрационные.':''}</p>
    <dialog id="studio-sheet" class="drawer" aria-labelledby="sheet-heading">
      <div class="dialog-top"><h2 id="sheet-heading"></h2><button type="button" class="icon-button" id="sheet-close" aria-label="Закрыть">×</button></div>
      <div id="sheet-content"></div><p role="status" id="sheet-message"></p>
    </dialog>
  </section>`,'Персональный стилист');
  const panel=by('style-answer'),sheet=by('studio-sheet');
  const image=(p,cls='')=>p?.photo?`<img class="${cls}" src="${safe(p.photo)}" alt="${safe(p.name)}">`:'<span class="studio-placeholder">KiP</span>';
  function showSheet(title,content){
    by('sheet-heading').textContent=title;
    by('sheet-content').innerHTML=content;
    by('sheet-message').textContent='';
    if(!sheet.open)sheet.showModal();
    sheet.scrollTop=0;
  }
  by('sheet-close').onclick=()=>sheet.close();
  sheet.onclick=e=>{if(e.target===sheet&&e.clientX<sheet.getBoundingClientRect().left)sheet.close();};
  addEventListener('pagehide',()=>sheet.close());
  function shelfView(){
    const list=shelf();
    showSheet('Мои образы',`<p class="quiet">${loadIssue?'Не удалось загрузить образы. Обновите страницу.':list.length?(buyer?'Сохранено в вашем аккаунте.':'Сохранено на этом устройстве.')+' Вещи останутся в избранном, даже если убрать образ.':'Соберите образ и нажмите на сердце на фото. Здесь можно будет вернуться к подборке.'}</p>
      ${list.map((look,i)=>{
        const products=look.id.split(',').map(sku=>catalog.find(p=>p.sku===sku)).filter(Boolean);
        return `<article class="studio-saved"><div>${products.map(p=>image(p)).join('')}</div>
        <p>${products.map(p=>safe(p.name)).join(' + ')||'Образ недоступен'}</p>
        <button type="button" class="simple" data-restore="${i}">Открыть образ ↗</button>
        <button type="button" class="simple" data-delete="${i}">Убрать</button></article>`;
      }).join('')}`);
    by('sheet-content').onclick=async e=>{
      const btn=e.target.closest('button');
      if(!btn||working)return;
      if(btn.hasAttribute('data-delete')){
        btn.disabled=true;working=true;
        try{
          await persist(list[Number(btn.dataset.delete)],true);
          if(sheet.open)shelfView();
          updateSaveButton();
        }catch{by('sheet-message').textContent='Не удалось убрать образ. Повторите ещё раз.';}
        finally{btn.disabled=false;working=false;}
        return;
      }
      const look=list[Number(btn.dataset.restore)];
      const fresh=rankLooks(catalog,look).find(l=>l.id===look.id);
      if(!fresh){
        by('sheet-message').textContent='Одна из вещей закончилась или цена превысила сохранённый бюджет. Попробуйте новый подбор.';
        return;
      }
      Object.assign(prefs,{occasion:look.occasion,style:look.style,size:look.size,budget:look.budget,colors:look.colors});
      category='';anchor=null;input.value='';sheet.close();results(look.id);
    };
  }
  by('my-outfits').onclick=shelfView;
  updateShelfCount();
  async function saveOutfit(look){
    if(working)return;
    const list=shelf();
    if(list.some(l=>l.id===look.id)){shelfView();return;}
    working=true;
    const note=panel.querySelector('[data-card="'+picks.indexOf(look)+'"] .card-note');
    panel.querySelectorAll('button').forEach(btn=>btn.disabled=true);
    by('my-outfits').disabled=true;
    try{
      if(!buyer){
        const next=new Set([...saved,...look.items.map(p=>p.sku)]);
        localStorage.setItem('kip.saved',JSON.stringify([...next]));
      }
      await persist({...prefs,id:look.id});
      look.items.forEach(p=>saved.add(p.sku));
      updateSaveButton();
      note.textContent=buyer?'Вещи добавлены в гардероб. Весь образ доступен здесь, в «Моих образах».':'Образ и избранные вещи сохранены на этом устройстве.';
    }catch(error){note.textContent=buyer?error.message:'Не удалось сохранить образ. Проверьте доступ к хранилищу устройства.';}
    finally{
      note.scrollIntoView({block:'nearest',behavior:'instant'});
      working=false;by('my-outfits').disabled=false;
      panel.querySelectorAll('button').forEach(btn=>btn.disabled=false);
    }
  }

  function refine(current,action){
    const variants=alternatives(ranked,current,action);
    const titles={cheaper:'Дешевле',formal:'Более строгий образ',colors:'Другие оттенки'};
    if(!variants.length){
      const note=panel.children[picks.indexOf(current)].querySelector('.card-note');
      note.textContent=({
        cheaper:'Это самый доступный вариант с такими параметрами.',
        formal:'Это самый строгий вариант из доступных в вашем размере и бюджете.',
        colors:'В этом размере и бюджете других сочетаний цветов пока нет.'
      })[action]||'Для этой вещи пока нет замены той же категории в рамках бюджета. Попробуйте другой образ.';
      note.scrollIntoView({block:'nearest',behavior:'instant'});
      return;
    }
    const other=current.items.find(item=>item.sku===action);
    const choices=variants.slice(0,8);
    showSheet(titles[action]||'Заменить вещь',`<p class="quiet">${other?safe(other.name)+' · '+price(other.price):'Выберите вариант, чтобы увидеть его подробнее.'}</p>
      ${choices.map((look,i)=>{
        const show=other?look.items.filter(p=>p.category===other.category):look.items;
        return `<button class="studio-option" data-select="${i}"><span>${show.map(p=>image(p)).join('')}</span>
          <span>${show.map(p=>safe(p.name)).join(' + ')}<small>Итого ${price(look.total)}${look.total<current.total?' · −'+price(current.total-look.total):''}</small></span>${arrow}</button>`;
      }).join('')}`);
    by('sheet-content').onclick=e=>{
      const option=e.target.closest('[data-select]');
      if(!option)return;
      sheet.close();
      undo=[...picks];
      const next=choices[Number(option.dataset.select)];
      const idx=picks.indexOf(current);
      if(picks.includes(next))picks[picks.indexOf(next)]=current;
      picks[idx]=next;
      drawResults();
      panel.children[idx].querySelector('.card-note').innerHTML='Образ обновлён. <button class="simple" data-undo>Вернуть</button>';
      panel.children[idx].scrollIntoView({block:'nearest',behavior:'instant'});
    };
  }
  function updateSaveButton(){
    const ids=new Set(shelf().map(l=>l.id));
    for(const btn of panel.querySelectorAll('[data-bookmark]')){
      const active=ids.has(picks[Number(btn.dataset.bookmark)].id);
      btn.setAttribute('aria-pressed',String(active));
      btn.setAttribute('aria-label',active?'Открыть мои образы':'Сохранить образ');
    }
  }
  function roomLink(items){
    const extras=new URLSearchParams();
    if(items[1])extras.set('with',items[1].sku);
    if(prefs.size){
      extras.set('size',prefs.size);
      if(items[1])extras.set('size2',prefs.size);
    }
    return fittingUrl(items[0])+(extras.size?'&'+extras:'');
  }
  function drawResults(){
    panel.innerHTML=picks.map(({items,total},i)=>{
      const title=items.map(p=>/^[a-z]+$/i.test(p.name.split(' ').at(-1))?p.name.split(' ').at(-1):p.name).join(' + ');
      return `<article data-card="${i}">
        <div class="look-images" data-lead="${safe(items[0].sku)}">
          ${items.map(p=>`<a href="${productUrl(p)}">${image(p)}</a>`).join('')}
          <button class="save-look" data-bookmark="${i}">${icon('heart')}</button>
        </div>
        <div class="look-head"><h2>${safe(title)}</h2><span>${price(total)}</span></div>
        <div class="look-pieces">${items.map(p=>`<div><a href="${productUrl(p)}">${safe(p.name)} ↗</a> ${anchor===p?'<span class="quiet">Ваш выбор</span>':`<button class="simple" data-action="${safe(p.sku)}" aria-label="Заменить ${safe(p.name)}">Заменить</button>`}</div>`).join('')}</div>
        <div class="look-actions">
          ${items.every(p=>p.photo)?`<a class="button solid" href="${roomLink(items)}">Примерить онлайн ${arrow}</a>`:''}
          <button class="button" data-request title="Записаться на примерку в магазине">В магазине ↗</button>
        </div>
        <div class="look-refine"><button data-action="cheaper">Дешевле</button><button data-action="colors">Другие цвета</button><button data-action="formal">Строже</button></div>
        <p role="status" class="card-note"></p>
        <p class="look-tip">${safe(describe(items))}</p>
      </article>`;
    }).join('')||`<div class="empty-style"><h2>Подходящих вещей пока нет</h2><p>Попробуйте другой размер или увеличьте бюджет.</p><button class="simple" data-reset>Показать все варианты</button></div>`;
    updateSaveButton();
  }
  function results(id=''){
    undo=null;
    ranked=rankLooks(catalog,prefs).filter(l=>
      (!category||l.items.some(p=>p.category===category))&&(!anchor||l.items.includes(anchor)));
    picks=shortlist(ranked);
    const first=ranked.find(l=>l.id===id);
    if(first)picks=[first,...picks.filter(l=>l!==first)].slice(0,3);
    const sizeOptions=sizes.map(s=>[s,'Размер '+s]);
    if(prefs.size&&!sizes.includes(prefs.size))sizeOptions.unshift([prefs.size,'Нет '+prefs.size]);
    by('style-size').innerHTML=options([['','Все размеры'],...sizeOptions],prefs.size);
    by('style-budget').value=prefs.budget===defaults.budget?'':prefs.budget;
    for(const button of by('occasions').children)button.setAttribute('aria-pressed',String(button.dataset.occasion===prefs.occasion));
    for(const btn of by('style-refinements').querySelectorAll('button')){
      btn.setAttribute('aria-pressed',String(btn.dataset.style===prefs.style||prefs.colors.includes(btn.dataset.tone)));
    }
    by('criteria').innerHTML=[
      ...(anchor?[['item',anchor.name]]:[]),
      ...(category?[['category',types[category]]]:[]),
      ...styles.filter(([s])=>prefs.style!==defaults.style&&s===prefs.style).map(([,name])=>['style',name]),
      ...palettes.filter(([id])=>prefs.colors.includes(id)).map(([id,name])=>[id,name+' оттенки'])
    ].map(([id,label])=>`<button data-remove="${id}">${safe(label)} ×</button>`).join('');
    const url=new URL(location.href);
    for(const key of ['occasion','style','size','budget','step','look','tone','type','item'])url.searchParams.delete(key);
    for(const key of ['occasion','style','size','budget'])if(prefs[key]!==defaults[key])url.searchParams.set(key,prefs[key]);
    if(anchor)url.searchParams.set('item',anchor.sku);
    if(category)url.searchParams.set('type',category);
    if(first)url.searchParams.set('look',first.id);
    prefs.colors.forEach(color=>url.searchParams.append('tone',color));
    history.replaceState(null,'',url);
    by('style-status').textContent=(picks[0]&&!picks[0].complete?'Под эти условия нашлись отдельные вещи. Для полного образа измените параметры.':'');
    drawResults();
    if(id&&first)panel.scrollIntoView({block:'start',behavior:'instant'});
  }
  const input=by('style-query');
  by('brief').onsubmit=e=>{
    e.preventDefault();
    const criteria=parseBrief(input.value);
    if(!Object.keys(criteria).length){
      by('style-status').textContent='Попробуйте написать «В офис до 15 000 сом, размер M» или выберите повод ниже.';
      return;
    }
    if('budget' in criteria&&!(criteria.budget>0&&criteria.budget<=defaults.budget)){
      by('style-status').textContent='Укажите бюджет от 1 до 2 000 000 сом.';return;
    }
    category=criteria.category||'';
    delete criteria.category;
    Object.assign(prefs,defaults,{budget:prefs.budget,size:prefs.size},criteria);
    input.blur();results();
  };
  const change=()=>{input.value='';results();};
  by('style-reset').onclick=()=>{category='';anchor=null;Object.assign(prefs,defaults);change();};
  by('style-size').onchange=e=>{prefs.size=e.target.value;change();};
  by('style-budget').onchange=e=>{
    if(!e.target.reportValidity())return;
    prefs.budget=Number(e.target.value)||defaults.budget;change();
  };
  by('style-budget').onkeydown=e=>{if(e.key==='Enter')e.target.blur();};
  by('occasions').onclick=e=>{
    const btn=e.target.closest('button');
    if(btn){prefs.occasion=btn.dataset.occasion;change();}
  };
  by('style-more').onclick=()=>{
    const panel=by('style-refinements');
    panel.hidden=!panel.hidden;
    by('style-more').setAttribute('aria-expanded',String(!panel.hidden));
    by('style-more').textContent='Стиль '+(panel.hidden?'＋':'−');
  };
  by('style-refinements').onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn)return;
    const {style,tone}=btn.dataset;
    if(style)prefs.style=style;
    if(tone)prefs.colors=prefs.colors.includes(tone)?prefs.colors.filter(c=>c!==tone):[...prefs.colors,tone];
    change();
  };
  by('criteria').onclick=e=>{
    const key=e.target.dataset.remove;
    if(key==='item')anchor=null;
    else if(key==='category')category='';
    else if(key==='style')prefs.style=defaults.style;
    else prefs.colors=prefs.colors.filter(id=>id!==key);
    change();
  };
  panel.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn||working)return;
    if(btn.hasAttribute('data-reset')){by('style-reset').click();return;}
    const card=btn.closest('article'),look=picks[Number(card.dataset.card)];
    if(btn.hasAttribute('data-bookmark'))saveOutfit(look);
    if(btn.dataset.action)refine(look,btn.dataset.action);
    if(btn.hasAttribute('data-undo')&&undo){picks=undo;undo=null;drawResults();}
    if(btn.hasAttribute('data-request')){
      readLookDraft();
      if(remaining(look.items)<0){
        card.querySelector('.card-note').textContent='В заявке не хватит места. Уберите лишние вещи в разделе «К примерке».';
        return;
      }
      openLook(look.items.map(item=>({sku:item.sku,size:prefs.size})));
    }
  };
  results(query.get('look'));
}
