'use strict';
const root = document.querySelector('#main');
const path = location.pathname;
const query = new URLSearchParams(location.search);
const money = new Intl.NumberFormat('ru-RU');
const plurals = new Intl.PluralRules('ru-RU');
function quantity(number,one,few,many) {
  return number+' '+({one,few,many}[plurals.select(number)]||many);
}
const dateTime = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Bishkek'});
const categories = [['outer','Куртки'],['knit','Трикотаж'],['shirt','Рубашки'],['outfit','Комплекты'],['trousers','Брюки']];
const by = id => document.getElementById(id);
const safe = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const param = value => encodeURIComponent(value);
const productUrl = product => '/product?sku='+param(product.sku);
const fittingUrl = product => '/fitting?sku='+param(product.sku);
const canUsePlus = () => session.plan !== "basic";
const preferredSizes = ['', 'XS','S','M','L','XL','XXL','46','48','50','52','54','56'];
const sampleTones = {'KIP-GRAPHITE':'graphite','KIP-STONE':'stone','KIP-TOBACCO':'tobacco'};
const categoryCovers = {outer:'KIP-GRAPHITE',shirt:'KIP-STONE',knit:'KIP-HERITAGE',outfit:'KIP-TOBACCO'};
const occasions = [['casual','На каждый день'],['office','На работу'],['event','На событие']];
const events = {view:'Карточка открыта',try:'Онлайн-примерка',request:'Заявка подготовлена',whatsapp:'Переход в WhatsApp',purchase:'Покупка подтверждена'};
const requestStatuses=[['prepared','Подготовлена'],['working','В работе'],['ready','Вещи готовы'],['closed','Завершена'],['cancelled','Отменена']];
const requestStatusLabel=value=>requestStatuses.find(([key])=>key===value)?.[1]||requestStatuses[0][1];
const whatsappUrl=text=>'https://wa.me/996705020099?text='+param(text);
let session, catalog, activeRequest, refreshBuyerRequests;
const product = sku => catalog.find(item=>item.sku===sku);
const availableSizes = item => item.variants.filter(variant=>variant.stock>0).map(variant=>variant.size);
const categoryUrl = key => '/catalog?category='+param(key);

function stockSizes(items) {
  const sizes=new Set(items.flatMap(availableSizes));
  return [...preferredSizes.filter(size=>sizes.has(size)),...Array.from(sizes).filter(size=>!preferredSizes.includes(size))];
}

function clothingGroups() {
  return categories.map(([key,label])=>({key,label,items:catalog.filter(item=>item.category===key)}))
    .filter(group=>group.items.length);
}

function mountClothingMenu() {
  const groups=clothingGroups();
  if(!groups.length)return;
  const catalogLink=document.querySelector('.nav-links a[href="/catalog"]');
  catalogLink.insertAdjacentHTML('afterend',`<details class="clothing-menu">
    <summary>Категории <span aria-hidden="true"></span></summary>
    <div class="clothing-menu-links">${groups.map(({key,label})=>`<a href="${categoryUrl(key)}">${label}<span aria-hidden="true">↗</span></a>`).join('')}</div>
  </details>`);
  const menu=catalogLink.nextElementSibling;
  menu.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||!menu.open)return;
    e.preventDefault();
    menu.open=false;
    menu.querySelector('summary').focus();
  });
  menu.addEventListener('focusout',e=>{
    if(e.relatedTarget&&!menu.contains(e.relatedTarget))menu.open=false;
  });
  document.addEventListener('click',e=>{
    if(!menu.contains(e.target))menu.open=false;
  });
  addEventListener('pagehide',()=>menu.open=false);
}

async function api(endpoint,body) {
  const response = await fetch('/api'+endpoint,body===undefined?{}:{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || 'Не удалось загрузить данные.');
  return result;
}
function status(node,message,error=false) {
  node.textContent=message;
  node.dataset.error=String(error);
}
async function busy(button,node,message,work) {
  if(button.disabled) return;
  button.disabled=true;
  status(node,message);
  try {await work();}
  catch(error) {status(node,error.message,true);}
  finally {button.disabled=false;}
}
function options(rows,value='') {
  return rows.map(([key,label])=>`<option value="${safe(key)}"${key===value?' selected':''}>${safe(label)}</option>`).join('');
}
function photo(item,className='') {
  return item.photo ? `<img src="${safe(item.photo)}" alt="${safe(item.name)}" class="${className}" loading="lazy" width="480" height="640">`
    : '<span class="empty-photo">Фото ещё не добавлено</span>';
}

const strokes={
  menu:'M2 6h20M2 12h20M2 18h14', search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5L22 22',
  bag:'M4 7h16l1 14H3L4 7Zm4 2V6a4 4 0 0 1 8 0v3',
  person:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
  heart:'M12 21 3.6 12C-1 6 7 0 12 6c5-6 13 0 8.4 6Z',
  filter:'M2 7h5m4 0h11M2 17h11m4 0h5M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  expand:'M3 10V3h7m4 0h7v7M3 14v7h7m4 0h7v-7',upload:'M12 16V3m-6 6 6-6 6 6M3 15v6h18v-6'
};
const icon=name=>`<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="${strokes[name]}"/></svg>`;
function bindDialog(trigger,dialog){
  trigger.onclick=()=>dialog.showModal();
  dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  dialog.addEventListener('click',e=>{
    if(e.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  });
  addEventListener('pagehide',()=>dialog.close());
}
let saved=new Set();
function storeHeader(account){
  const title=account.textContent.replace('↗','').trim();
  account.innerHTML=icon('person')+`<span>${safe(title)}</span>`;
  account.setAttribute('aria-label',title);
  const bag=by('open-look');
  bag.firstChild.replaceWith(Object.assign(document.createElement('span'),{textContent:'К примерке'}));
  bag.insertAdjacentHTML('afterbegin',icon('bag'));
  bag.setAttribute('aria-label','К примерке');
  const search=`<a href="/catalog?search=1" aria-label="Поиск одежды" title="Поиск">${icon('search')}</a>`;
  const favorites=`<a href="/catalog?saved=1" aria-label="Избранное" title="Избранное">${icon('heart')}</a>`;
  bag.insertAdjacentHTML('beforebegin',search+favorites);
  document.querySelector('.nav').insertAdjacentHTML('afterbegin',`<div class="compact-menu"><button id="open-menu" aria-label="Меню" aria-haspopup="dialog">${icon('menu')}</button>${search}</div>`);
  document.body.insertAdjacentHTML('beforeend',`<dialog class="drawer" id="site-menu" aria-label="Меню">
    <div class="dialog-top"><a href="/"><img src="/media/kip-logo.png" width="85" alt="KiP"></a><button data-dismiss class="icon-button" aria-label="Закрыть">×</button></div>
    <nav><a href="/catalog">Коллекция ↗</a>${clothingGroups().map(g=>`<a class="sub" href="${categoryUrl(g.key)}">${g.label}</a>`).join('')}
    <a href="/fitting">Примерочная</a><a href="/stylist">Стилист</a><a href="/catalog?saved=1">Избранное</a>
    <a href="${safe(account.getAttribute('href'))}">${safe(title)}</a></nav>
    <p class="quiet">Bishkek Park · 1-й этаж<br>Ежедневно с 10:00 до 22:00</p></dialog>`);
  bindDialog(by('open-menu'),by('site-menu'));
  if(session.user?.role!=='buyer'){
    try {saved=new Set(JSON.parse(localStorage.getItem('kip.saved')||'[]'));}catch{}
  }
  root.addEventListener('click',async e=>{
    const button=e.target.closest('[data-save]');
    if(!button||button.disabled)return;
    button.disabled=true;
    try{
      await toggleSaved(button.dataset.save);
      if(by('only-saved')?.checked)by('only-saved').dispatchEvent(new Event('change'));
    }catch(error){status(by('saved-note'),error.message,true);}
    finally{button.disabled=false;}
  });
  document.body.insertAdjacentHTML('beforeend','<p id="saved-note" role="status"></p>');
}
let savedTimer;
async function toggleSaved(sku){
  const enabled=!saved.has(sku);
  const buyer=session.user?.role==='buyer';
  if(buyer)await api('/favorites',{sku,enabled});
  else {
    const next=new Set(saved);
    enabled?next.add(sku):next.delete(sku);
    localStorage.setItem('kip.saved',JSON.stringify([...next]));
  }
  enabled?saved.add(sku):saved.delete(sku);
  document.querySelectorAll('[data-save]').forEach(btn=>btn.setAttribute('aria-pressed',String(saved.has(btn.dataset.save))));
  status(by('saved-note'),enabled?(buyer?'Сохранено в гардеробе':'В избранном на этом устройстве'):'Убрано из избранного');
  clearTimeout(savedTimer);
  savedTimer=setTimeout(()=>status(by('saved-note'),''),2400);
}
function card(item,actions='') {
  const sizes=canUsePlus()?availableSizes(item):null;
  return `<article class="item">
    ${canUsePlus()&&!actions?`<button class="save-item" type="button" data-save="${safe(item.sku)}" aria-pressed="${saved.has(item.sku)}" aria-label="В избранное · ${safe(item.name)}">${icon('heart')}</button>`:''}
    <a class="item-photo" href="${productUrl(item)}" aria-label="Открыть ${safe(item.name)}">${photo(item)}${canUsePlus()?'<span class="item-photo-action" aria-hidden="true">↗</span>':''}</a>
    <div class="item-info"><h3><a href="${productUrl(item)}">${safe(item.name)}</a></h3>
    <span>${money.format(item.price)} сом</span><span class="item-meta">${safe(item.category_label)} · ${safe(item.color)}</span>
    ${sizes?`<p class="item-availability">${sizes.length?`В наличии · ${safe(sizes.slice(0,5).join(' / '))}${sizes.length>5?` +${sizes.length-5}`:''}`:'Нет в наличии'}</p>`:''}</div>${actions}</article>`;
}
function headline(title,description='',eyebrow='') {
  return `<header class="page-head">${eyebrow?`<p class="pretitle">${eyebrow}</p>`:''}
    <h1>${title}</h1>${description?`<p class="quiet">${description}</p>`:''}</header>`;
}
function layout(html,title) {
  document.title=title+' — KiP Бишкек';
  root.innerHTML=html;
}
function event(kind,sku) {api('/event',{kind,sku}).catch(()=>{});}

function wireComparison(frame,range,property) {
  if(!frame||!range)return;
  function sync(){
    frame.style.setProperty(property,range.value+'%');
    range.setAttribute('aria-valuetext','Кадр после: '+(100-Number(range.value))+'%');
  }
  function move(point){
    const bounds=frame.getBoundingClientRect();
    range.value=String(Math.round((point.clientX-bounds.left)*100/bounds.width));
    sync();
  }
  let active;
  frame.addEventListener('pointerdown',e=>{
    if(!e.isPrimary||e.button!==0||range.closest('[hidden]'))return;
    active={id:e.pointerId,x:e.clientX,y:e.clientY,moving:e.pointerType!=='touch'};
    frame.setPointerCapture(e.pointerId);
    if(active.moving)move(e);
  });
  frame.addEventListener('pointermove',e=>{
    if(active?.id!==e.pointerId)return;
    if(Math.abs(e.clientX-active.x)>Math.max(5,Math.abs(e.clientY-active.y)))active.moving=true;
    if(active.moving)move(e);
  });
  frame.addEventListener('pointerup',e=>{
    if(active?.id!==e.pointerId)return;
    if(active.moving||Math.abs(e.clientY-active.y)<6)move(e);
    active=undefined;
  });
  frame.addEventListener('lostpointercapture',()=>active=undefined);
  range.addEventListener('input',sync);
  sync();
}

function premiumChapters() {
  const groups=clothingGroups();
  const inStock=catalog.filter(item=>availableSizes(item).length>0);
  const categoryPicks=groups.map(group=>inStock.find(item=>item.category===group.key&&item.featured)
    ||inStock.find(item=>item.category===group.key)).filter(Boolean);
  const featured=[...new Set([...categoryPicks,...inStock])].slice(0,4);
  const looks=[
    ['KIP-BORDEAUX','KIP-STONE','bordeaux','На выход','Бордовый верх','Светлая рубашка смягчает глубокий бордовый.'],
    ['KIP-HERITAGE','KIP-PASTELS','heritage','На работу','Трикотаж в два слоя','Жилет поверх светлой рубашки.'],
    ['KIP-COCOA','KIP-STONE','cocoa','На каждый день','Светлый воротник','Тёмный трикотаж и светлая рубашка у лица.']
  ].map(([sku,companion,tone,label,title,description])=>({item:product(sku),companion:product(companion),tone,label,title,description}))
    .filter(look=>look.item?.photo);
  const firstLook=looks[0];
  const samples=Object.entries(sampleTones).map(([sku,tone])=>({item:product(sku),tone}))
    .filter(sample=>sample.item?.photo);
  const firstSample=samples[0];
  const sizeOptions=stockSizes(inStock);
  return `<nav class="edition-index chapter-index" aria-label="Разделы главной">
    <div class="shell"><p>Коллекция KiP</p><div>
      <a href="#collection">Категории</a>${sizeOptions.length?'<a href="#by-size">По размеру</a>':''}${featured.length?'<a href="#in-stock">В наличии</a>':''}${firstLook?'<a href="#lookbook">Готовые образы</a>':''}
      <a href="#styling">Стилист</a>${firstSample?'<a href="#atelier">Примерочная</a>':''}<a href="#visit">Магазин</a>
    </div></div>
  </nav>
  <section id="collection" class="section shell edition-shop edition-categories" aria-labelledby="collection-title">
    <header class="section-head"><div data-chapter-reveal><h2 id="collection-title">Мужская одежда</h2></div><a href="/catalog" class="simple">Весь каталог <span aria-hidden="true">↗</span></a></header>
    ${groups.length?`<nav class="category-grid" aria-label="Категории мужской одежды" data-chapter-photos>
      ${groups.map(({key,label,items})=>{
        const cover=items.find(item=>item.sku===categoryCovers[key]&&item.photo)||items.find(item=>item.photo)||items[0];
        return `<a class="category-card" href="${categoryUrl(key)}" data-category-cover="${key}">
          <span class="category-photo" aria-hidden="true">${photo(cover)}</span>
          <span class="category-caption"><span><strong>${label}</strong><span>${quantity(items.length,'модель','модели','моделей')}</span></span><span aria-hidden="true">↗</span></span>
        </a>`;
      }).join('')}
    </nav>`:'<p class="quiet">Каталог пополняется. За наличием можно обратиться в магазин.</p>'}
  </section>
  ${sizeOptions.length?`<section class="size-edit" id="by-size" aria-labelledby="by-size-title">
    <div class="shell size-edit-inner">
      <div><h2 id="by-size-title">В вашем размере</h2><p>Откройте вещи, которые можно запросить в магазине.</p></div>
      <form action="/catalog" method="get" class="size-edit-form"><input type="hidden" name="available" value="1"><input type="hidden" name="focus" value="1">
        <label class="field">Ваш размер<select name="size" required>${options([['','Выберите размер'],...sizeOptions.map(size=>[size,size])])}</select></label>
        <button class="button pale" type="submit">Показать вещи <span aria-hidden="true">↗</span></button>
      </form>
    </div>
  </section>`:''}
  ${featured.length?`<section id="in-stock" class="edition-stock" aria-labelledby="stock-title"><div class="section shell edition-shop">
    <header class="section-head"><div data-chapter-reveal><h2 id="stock-title">В наличии</h2>${session.demo?'<p class="quiet small">Демонстрационные цены и остатки</p>':''}</div><a href="/catalog?available=1" class="simple">Все вещи в наличии <span aria-hidden="true">↗</span></a></header>
    <div class="feature-grid" data-chapter-photos>${featured.map(item=>card(item)).join('')}</div>
  </div></section>`:''}
  ${firstLook?`<section class="story-lookbook" id="lookbook" aria-labelledby="lookbook-title" data-lookbook-tone="${firstLook.tone}">
    <div class="shell lookbook-layout">
      <div class="lookbook-copy">
        <header data-chapter-reveal><p class="pretitle">Готовые образы</p><h2 id="lookbook-title">Как носить<br>коллекцию</h2></header>
        <div class="lookbook-choices" role="group" aria-label="Выберите образ">
          ${looks.map(({item,tone,label,title,description},i)=>`<button type="button" data-lookbook-choice="${i}" data-tone="${tone}" data-description="${safe(description)}" aria-pressed="${i===0}" aria-controls="lookbook-items"><img class="lookbook-thumb" src="${safe(item.photo)}" alt="" width="44" height="52" loading="lazy"><span class="lookbook-label"><strong>${title}</strong><span>${label}</span></span><span class="lookbook-arrow" aria-hidden="true">↗</span></button>`).join('')}
        </div>
        <div class="lookbook-active">
          <p id="lookbook-description" aria-live="polite">${firstLook.description}</p>
          <div id="lookbook-items" class="lookbook-items">
            ${looks.map(({item,companion},i)=>`<ul aria-label="Вещи для образа" data-lookbook-items="${i}"${i?' hidden':''}>
              ${[item,companion].filter(Boolean).map(piece=>`<li><a href="${productUrl(piece)}">${safe(piece.name)} <span aria-hidden="true">↗</span></a></li>`).join('')}
            </ul>`).join('')}
          </div>
          <button type="button" class="button pale" id="lookbook-request">Собрать образ к примерке <span aria-hidden="true">↗</span></button>
        </div>
      </div>
      <div class="lookbook-frames" data-chapter-photos>
        ${looks.map(({item},i)=>`<figure class="lookbook-frame" data-lookbook-frame="${i}"${i?' hidden':''}>${photo(item)}</figure>`).join('')}
        <span class="lookbook-caption" id="lookbook-caption">${safe(firstLook.item.name)}</span>
      </div>
    </div>
  </section>`:''}
  <section class="edition-styling" id="styling" aria-labelledby="styling-title">
    <div class="shell styling-layout">
      <div class="styling-copy">
        <header data-chapter-reveal><p class="pretitle">Стилист KiP</p><h2 id="styling-title">Что надеть?</h2></header>
        <p>Начните с повода. Стилист соберёт подборку из каталога по вашему размеру и бюджету.</p>
        <div class="styling-links" aria-label="Выбрать повод">
          ${occasions.map(([key,label])=>`<a href="/stylist?occasion=${key}">${label} <span aria-hidden="true">↗</span></a>`).join('')}
        </div>
      </div>
      <div class="styling-images" data-chapter-photos>
        <figure><img src="/media/pastels.webp" alt="Светлая рубашка KiP" width="484" height="640" loading="lazy"></figure>
        <figure><img src="/media/mist.webp" alt="Серый и оливковый слои из коллекции KiP" width="484" height="640" loading="lazy"></figure>
      </div>
    </div>
  </section>
  ${firstSample?`<section class="edition-atelier editorial-fitting" id="atelier" aria-labelledby="atelier-title">
    <div class="shell edition-atelier-grid">
      <div class="atelier-copy">
        <header data-chapter-reveal><p class="pretitle">Онлайн-примерочная</p><h2 id="atelier-title">Взгляните<br>на образ целиком</h2></header>
        <p>Выберите вещь и передвиньте разделитель на фото, чтобы сравнить два кадра на демонстрационной модели.</p>
        <div class="atelier-choices" role="group" aria-label="Вещь для демонстрации">
          ${samples.map(({item,tone},i)=>`<button type="button" data-atelier-choice="${i}" data-fitting="${fittingUrl(item)}" aria-pressed="${i===0}" aria-label="${safe(item.name)}"><span class="sample-tone ${tone}" aria-hidden="true"></span>${safe(item.name.split(' ').at(-1))}</button>`).join('')}
        </div>
        <label class="atelier-range" for="atelier-split"><span>Сравнить до и после</span><input type="range" id="atelier-split" min="0" max="100" value="50" aria-controls="atelier-compare"></label>
        <a class="button pale" id="atelier-link" href="${fittingUrl(firstSample.item)}">Открыть примерочную <span aria-hidden="true">↗</span></a>
      </div>
      <div class="atelier-demo">
        <figure class="atelier-compare" id="atelier-compare" aria-label="Демонстрация примерки до и после">
          ${samples.map(({item,tone},i)=>`<img class="atelier-after" data-atelier-frame="${i}" src="/media/try-${tone}.webp" alt="Демонстрационная примерка: ${safe(item.name)}" width="512" height="1024" loading="lazy"${i?' hidden':''}>`).join('')}
          <img class="atelier-before" src="/media/try-before.webp" alt="Исходное фото демонстрационной модели" width="512" height="1024" loading="lazy">
          <span class="atelier-divider" aria-hidden="true"></span><span class="compare-grip" aria-hidden="true"></span><span class="atelier-caption">До</span><span class="atelier-caption end">После</span>
        </figure>
      </div>
    </div>
  </section>`:''}
  <section class="edition-visit edition-close" id="visit" aria-labelledby="visit-title">
    <div class="shell visit-layout">
      <div class="visit-copy" data-chapter-reveal><p class="pretitle">Магазин KiP</p><h2 id="visit-title">Увидимся<br>в Bishkek Park</h2>
        <dl><div><dt>Адрес</dt><dd>Киевская, 148 · 1-й этаж</dd></div><div><dt>Время</dt><dd>Ежедневно, 10:00–22:00</dd></div></dl>
        <div class="hero-links"><a class="button pale" href="https://yandex.com/maps/org/bishkek_park/1781824702/" target="_blank" rel="noopener">Bishkek Park на карте <span aria-hidden="true">↗</span></a><a class="simple" href="https://wa.me/996705020099" target="_blank" rel="noopener">Написать в WhatsApp <span aria-hidden="true">↗</span></a></div>
      </div>
      <figure class="visit-photo" data-chapter-photos><img src="/media/cocoa.webp" alt="Тёмный кардиган из коллекции KiP" width="484" height="640" loading="lazy">${product('KIP-COCOA')?`<figcaption><a href="${productUrl(product('KIP-COCOA'))}">Кардиган Cocoa <span aria-hidden="true">↗</span></a></figcaption>`:''}</figure>
    </div>
  </section>`;
}

function premiumHome() {
  const ordered=["KIP-TOBACCO","KIP-GRAPHITE","KIP-STONE"].map(product);
  layout(`<section class="edition" id="edition" aria-labelledby="edition-title" data-skus="${safe(ordered.map(item=>item?.sku||'').join(','))}">
    <div class="edition-stage">
      <p class="edition-label">KiP · Мужская коллекция · Бишкек</p>
      <div class="edition-images" aria-hidden="true">
        <figure class="edition-plate plate-extra"><img src="/media/bordeaux.webp" alt="" width="484" height="640"></figure>
        <figure class="edition-plate plate-tobacco"><img src="/media/tobacco.webp" alt="" fetchpriority="high" width="480" height="640"></figure>
        <figure class="edition-plate plate-stone"><img src="/media/stone.webp" alt="" width="480" height="640"></figure>
        <figure class="edition-plate plate-graphite"><img src="/media/graphite.webp" alt="" width="640" height="640"></figure>
        <figure class="edition-plate plate-heritage"><img src="/media/heritage.webp" alt="" width="484" height="640"></figure>
        <figure class="edition-plate plate-detail"><img src="/media/stone.webp" alt="" width="480" height="640"></figure>
      </div>
      <div class="edition-copy">
        <div class="edition-head edition-in" data-editorial="0">
          <h1 id="edition-title"><span>Форма</span><span>в движении</span></h1>
          <p>Выберите свой образ. Подготовим вещи к примерке в Bishkek&nbsp;Park.</p>
        </div>
        <div class="edition-head" data-editorial="1" hidden>
          <h2><span>Городской</span><span>характер</span></h2>
          <p>Тёмная куртка на молнии и прямые брюки.</p>
        </div>
        <div class="edition-head" data-editorial="2" hidden>
          <h2><span>Важна</span><span>фактура</span></h2>
          <p>Песочный оттенок и мягкая вельветовая фактура.</p>
        </div>
      </div>
      <div class="edition-actions edition-in">
        <a class="edition-cta" href="/catalog">В каталог <span aria-hidden="true">↗</span></a>
        <a class="edition-try" id="edition-try" href="${ordered[0]?fittingUrl(ordered[0]):'/fitting'}">Примерить этот образ <span aria-hidden="true">↗</span></a>
      </div>
      <div class="edition-footer">
        <div class="edition-count"><span id="edition-count">01 / 03</span><span class="edition-track" aria-hidden="true"></span></div>
        <div class="edition-scenes" role="group" aria-label="Перейти к другому образу">
          <button type="button" aria-pressed="true" data-edition-jump="0" aria-label="Образ Tobacco">Tobacco</button>
          <button type="button" aria-pressed="false" data-edition-jump="1" aria-label="Образ Graphite">Graphite</button>
          <button type="button" aria-pressed="false" data-edition-jump="2" aria-label="Образ Stone">Stone</button>
        </div>
        <a class="edition-item-link" id="edition-item" href="${ordered[0]?productUrl(ordered[0]):'/catalog'}">Открыть образ <span aria-hidden="true">↗</span></a>
      </div>
    </div>
  </section>
  ${premiumChapters()}`,'Коллекция');
  document.body.classList.add('editorial-home');
  const chapter=by(location.hash.slice(1));
  if(chapter&&root.contains(chapter)) requestAnimationFrame(()=>chapter.scrollIntoView({behavior:'instant'}));
  document.querySelectorAll('[data-lookbook-choice]').forEach(button=>button.addEventListener('click',()=>{
    if(button.getAttribute('aria-pressed')==='true')return;
    const index=button.dataset.lookbookChoice;
    const frame=root.querySelector(`[data-lookbook-frame="${index}"]`);
    root.querySelectorAll('[data-lookbook-frame]').forEach(node=>node.hidden=node!==frame);
    root.querySelectorAll('[data-lookbook-choice]').forEach(node=>node.setAttribute('aria-pressed',String(node===button)));
    by('lookbook').dataset.lookbookTone=button.dataset.tone;
    by('lookbook-caption').textContent=frame.querySelector('img').alt;
    by('lookbook-description').textContent=button.dataset.description;
    root.querySelectorAll('[data-lookbook-items]').forEach(node=>node.hidden=node.dataset.lookbookItems!==index);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      frame.animate([{opacity:.48,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}],
        {duration:460,easing:'cubic-bezier(.16,1,.3,1)'});
    }
  }));
  document.querySelectorAll('[data-atelier-choice]').forEach(button=>button.addEventListener('click',()=>{
    const index=button.dataset.atelierChoice;
    root.querySelectorAll('[data-atelier-frame]').forEach(node=>node.hidden=node.dataset.atelierFrame!==index);
    root.querySelectorAll('[data-atelier-choice]').forEach(node=>node.setAttribute('aria-pressed',String(node===button)));
    by('atelier-link').href=button.dataset.fitting;
  }));
  by('lookbook-request')?.addEventListener('click',()=>{
    const items=[...root.querySelectorAll('[data-lookbook-items]:not([hidden]) a')]
      .map(link=>product(new URL(link.href).searchParams.get('sku'))).filter(Boolean);
    openLook(items.map(item=>({sku:item.sku,size:''})));
  });
  wireComparison(by('atelier-compare'),by('atelier-split'),'--compare');
  import('/plus-motion.js').then(module=>{
    module.mountEdition(by('edition'));
    module.mountChapters(root);
  }).catch(()=>{
    by('edition').classList.add('edition-static');
    document.querySelector('.edition-scenes').hidden=true;
  });
}

function home() {
  if(canUsePlus()) return premiumHome();
  const featured=catalog.filter(p=>p.featured).slice(0,3);
  layout(`<section class="hero" aria-labelledby="hero-title">
    <div class="hero-copy">
      <p class="hero-micro">Мужская коллекция · Бишкек</p>
      <h1 id="hero-title">Городская <span>форма</span></h1>
      <p class="hero-summary">Одежда на каждый день и для вечеров, которые хочется запомнить.</p>
      <div class="hero-links"><a class="button pale" href="/catalog">Смотреть коллекцию <span aria-hidden="true">↗</span></a>${canUsePlus()?'<a class="simple" href="/fitting">Примерить онлайн</a>':''}</div>
      <p class="hero-mast">KiP · Bishkek Park</p>
    </div>
    <div class="hero-visual"><img src="/media/tobacco.webp" alt="Коричневый комплект из коллекции KiP" fetchpriority="high" width="480" height="640"><img src="/media/stone.webp" alt="" width="480" height="640">
    ${product('KIP-TOBACCO')?'<a class="hero-credit" href="/product?sku=KIP-TOBACCO">Комплект Tobacco ↗</a>':''}</div>
  </section>
  <section class="storyline"><div class="shell"><a href="/catalog?category=outer">Куртки</a><a href="/catalog?category=shirt">Рубашки</a><a href="/catalog?category=knit">Трикотаж</a><a href="/catalog?category=outfit">Готовые комплекты</a></div></section>
  <section class="section shell" data-reveal>
    <div class="section-head"><div><p class="pretitle">Из коллекции</p><h2>Вещи с характером</h2></div><a href="/catalog" class="simple">Весь каталог ↗</a></div>
    <div class="feature-grid">${featured.map(item=>card(item)).join('')}</div>
  </section>
  ${canUsePlus()?`<section class="section promo"><div class="shell" data-reveal>
    <div class="promo-photo"><img src="/media/try-graphite.webp" alt="Пример виртуальной примерки тёмной куртки на демонстрационной модели" width="510" height="1020" loading="lazy"></div>
    <div class="promo-copy"><p class="pretitle">Онлайн-примерочная</p><h2>Увидеть на себе</h2><p>Откройте примерку, сравните внешний вид и проверьте размер по собственным меркам.</p><a class="button solid" href="/fitting">Открыть примерочную ↗</a></div>
  </div></section>`:''}
  <section class="store-editorial brand-field" aria-labelledby="store-title">
    <img src="/media/cocoa.webp" alt="Образ KiP в приглушённых коричневых тонах" width="484" height="640" loading="lazy">
    <div class="store-copy" data-reveal><p class="pretitle">Быстрая примерка в магазине</p><h2 id="store-title">Увидимся<br>в Bishkek Park</h2>
      <p>1-й этаж · ежедневно с 10:00 до 22:00<br>Бишкек</p>
      <a class="button pale" href="https://www.bishkekpark.kg/shops/kip/" target="_blank" rel="noopener">Как найти магазин ↗</a>
    </div>
  </section>`,'Коллекция');
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const frame=document.querySelector('.hero-visual');
    let scheduled=false;
    addEventListener('scroll',()=>{
      if(scheduled||scrollY>frame.offsetHeight+120) return;
      scheduled=true;
      requestAnimationFrame(()=>{
        frame.style.setProperty('--pan',Math.min(scrollY*.12,65)+'px');
        scheduled=false;
      });
    },{passive:true});
  }
}

function catalogPage() {
  const chosen=query.get('category');
  const categoryList=canUsePlus()?clothingGroups().map(({key,label})=>[key,label]):categories;
  let category=categoryList.some(([key])=>key===chosen)?chosen:'';
  const sizeList=canUsePlus()?['',...stockSizes(catalog)]:preferredSizes;
  const chosenSize=canUsePlus()&&sizeList.includes(query.get('size'))?query.get('size'):'';
  const bodyFocus=canUsePlus()&&query.get('focus')==='1';
  const plus=canUsePlus();
  const colors=[...new Set(catalog.map(item=>item.color).filter(Boolean))].sort();
  const heading=plus
    ? `<header class="collection-title"><h1>Коллекция</h1><label>${icon('search')}<input type="search" id="catalog-search" aria-label="Поиск в коллекции" placeholder="Название, цвет или артикул" maxlength="120" value="${safe(query.get('q'))}"></label></header>`
    : headline('Коллекция','Выберите модель и размер. Наличие можно подтвердить у консультанта.');
  layout(`<section class="shell section catalog-shell">
    ${heading}
    <div class="tools" id="catalog-filters">
      <div class="chips" role="group" aria-label="Категория">${[['','Все'],...categoryList].map(([key,label])=>
      `<button type="button" class="chip" data-category="${key}" aria-pressed="${key===category}">${label}</button>`).join('')}</div>
      ${plus?`<div class="catalog-order"><button id="open-filter" aria-haspopup="dialog">${icon('filter')}<span>Фильтры</span></button>
        <select id="catalog-sort" aria-label="Сортировка">${options([['','Сортировка'],['price','Сначала дешевле'],['price-desc','Сначала дороже']],query.get('sort'))}</select></div>
        <dialog id="filter-dialog" class="drawer" aria-labelledby="filters-title">
          <div class="dialog-top"><h2 id="filters-title">Фильтры</h2><button class="icon-button" data-dismiss aria-label="Закрыть">×</button></div>
          <label class="field">Размер в наличии<select id="catalog-size">${options(sizeList.map(v=>[v,v||'Любой']),chosenSize)}</select></label>
          <label class="field">Цвет<select id="catalog-color">${options([['','Любой'],...colors.map(v=>[v,v])],query.get('color'))}</select></label>
          <div class="prices">${[['min','от'],['max','до']].map(([id,label])=>`<label class="field">Цена ${label}, сом<input id="catalog-${id}" inputmode="numeric" type="number" min="0" placeholder="${id==='min'?'0':'Без лимита'}" value="${safe(query.get(id))}"></label>`).join('')}</div>
          <label class="catalog-available"><input type="checkbox" id="catalog-available"${query.get('available')==='1'?' checked':''}> Только в наличии</label>
          <label class="catalog-available"><input type="checkbox" id="only-saved"${query.get('saved')==='1'?' checked':''}> Только избранное</label>
          <button class="button solid" id="apply-filters"></button><button class="simple" id="clear-filter">Сбросить фильтры</button>
        </dialog>`:`<div class="input-tools"><label class="field">Поиск<input type="search" id="catalog-search" name="search" autocomplete="off" placeholder="Название или артикул"></label>
        <label class="field">Размер в наличии<select id="catalog-size">${options(sizeList.map(v=>[v,v||'Любой']))}</select></label>
        <label class="field">Сортировка<select id="catalog-sort">${options([['','По умолчанию'],['price','Сначала дешевле']])}</select></label></div>`}
    </div>
    <div class="result-row"><p class="results-info" id="product-count" role="status"></p>${plus?'<div id="active-filters"></div>':''}</div><div class="products" id="product-grid"></div>
    <div id="catalog-empty" class="panel-empty" hidden><p>По этим условиям ничего не нашлось.</p>
    ${canUsePlus()?'<button type="button" class="simple" id="catalog-reset">Сбросить фильтры</button>':'<p>Измените фильтр или запрос.</p>'}</div>
  </section>`,'Каталог');
  const stockFilter=by('catalog-available');
  function update(){
    const text=by('catalog-search').value.trim().toLowerCase();
    const size=by('catalog-size').value;
    const filters=plus?{color:by('catalog-color').value,min:by('catalog-min').value,max:by('catalog-max').value,saved:by('only-saved').checked}:{};
    const hits=catalog.filter(p=>(!category||p.category===category)
      &&(!(stockFilter?.checked||size)||p.variants.some(v=>v.stock>0&&(!size||v.size===size)))
      &&(!filters.color||p.color===filters.color)&&(!filters.min||p.price>=Number(filters.min))
      &&(!filters.max||p.price<=Number(filters.max))&&(!filters.saved||saved.has(p.sku))
      &&[p.name,p.sku,p.color,p.category_label].join(' ').toLowerCase().includes(text));
    if(by('catalog-sort').value==='price') hits.sort((a,b)=>a.price-b.price);
    if(by('catalog-sort').value==='price-desc') hits.sort((a,b)=>b.price-a.price);
    by('product-grid').innerHTML=hits.map(item=>card(item)).join('');
    by('product-count').textContent=quantity(hits.length,'модель','модели','моделей')+(session.demo?' · демонстрационные цены и остатки':'');
    by('catalog-empty').hidden=!!hits.length;
    if(plus){
      const tags=[['catalog-size',size],['catalog-color',filters.color],['catalog-min',filters.min&&'от '+filters.min],['catalog-max',filters.max&&'до '+filters.max],['catalog-available',stockFilter.checked&&'В наличии'],['only-saved',filters.saved&&'Избранное']].filter(([,v])=>v);
      by('active-filters').innerHTML=tags.map(([id,v])=>`<button data-clear="${id}" aria-label="Убрать фильтр ${safe(v)}">${safe(v)} ×</button>`).join('');
      by('open-filter').querySelector('span').textContent='Фильтры'+(tags.length?' ('+tags.length+')':'');
      by('apply-filters').textContent=hits.length?'Показать '+quantity(hits.length,'модель','модели','моделей'):'Нет совпадений · закрыть';
      by('catalog-empty').querySelector('p').textContent=filters.saved&&!saved.size?'В избранном пока пусто. Нажмите на сердце у понравившейся модели.':'По этим условиям ничего не нашлось.';
    }
  }
  function syncFilters(){
    const url=new URL(location.href);
    if(category) url.searchParams.set('category',category);
    else url.searchParams.delete('category');
    if(stockFilter?.checked)url.searchParams.set('available','1');
    else if(stockFilter)url.searchParams.delete('available');
    if(canUsePlus()){
      url.searchParams.delete('search');
      const filters={color:by('catalog-color').value,min:by('catalog-min').value,max:by('catalog-max').value,saved:by('only-saved').checked?'1':'',size:by('catalog-size').value,q:by('catalog-search').value.trim().slice(0,120),sort:by('catalog-sort').value};
      for(const [key,value] of Object.entries(filters)){
        if(value)url.searchParams.set(key,value);
        else url.searchParams.delete(key);
      }
    }
    history.replaceState(null,'',url);
    update();
  }
  document.querySelectorAll('[data-category]').forEach(button=>button.addEventListener('click',()=>{
    category=button.dataset.category;
    document.querySelectorAll('[data-category]').forEach(node=>node.setAttribute('aria-pressed',String(node===button)));
    syncFilters();
  }));
  stockFilter?.addEventListener('change',syncFilters);
  ['catalog-search','catalog-size','catalog-sort'].forEach(id=>by(id).addEventListener('input',canUsePlus()?syncFilters:update));
  by('catalog-reset')?.addEventListener('click',()=>{
    ['catalog-search','catalog-size','catalog-sort'].forEach(id=>by(id).value='');
    stockFilter.checked=by('only-saved').checked=false;
    for(const id of ['catalog-color','catalog-min','catalog-max'])by(id).value='';
    const all=root.querySelector('[data-category=""]');
    all.click();
    all.focus();
  });
  update();
  if(plus){
    bindDialog(by('open-filter'),by('filter-dialog'));
    by('apply-filters').onclick=()=>by('filter-dialog').close();
    by('clear-filter').onclick=()=>by('catalog-reset').click();
    by('active-filters').onclick=e=>{
      const field=by(e.target.dataset.clear);
      if(!field)return;
      if(field.type==='checkbox')field.checked=false;else field.value='';
      syncFilters();
      by('open-filter').focus();
    };
    for(const id of ['catalog-color','catalog-min','catalog-max'])by(id).addEventListener('input',syncFilters);
    by('only-saved').addEventListener('change',syncFilters);
    if(query.get('search')==='1')by('catalog-search').focus();
    const active=root.querySelector('[data-category][aria-pressed=true]');
    active.parentNode.scrollLeft=active.offsetLeft-active.parentNode.offsetLeft;
  }
  if(bodyFocus)requestAnimationFrame(()=>by('catalog-filters').scrollIntoView({behavior:'instant'}));
}

async function productPage() {
  const item=product(query.get('sku'));
  if(!item) return layout('<section class="shell section"><h1>Модель не найдена</h1><p><a class="simple" href="/catalog">Вернуться в каталог</a></p></section>','Карточка');
  event('view',item.sku);
  const variants=item.variants.filter(v=>v.stock>0);

  const bottom=item.category==='trousers';
  const measurement=bottom?'waist':'chest';
  const sizes=item.variants.filter(v=>v[measurement]);
  const related=canUsePlus()?catalog.filter(other=>other.category!==item.category&&availableSizes(other).length)
    .sort((a,b)=>Number(b.category===(bottom?'shirt':'trousers'))-Number(a.category===(bottom?'shirt':'trousers')))
    .filter(other=>other.sku!==item.sku&&other.photo).slice(0,3):[];
  layout(`<section class="shell section">
    <nav class="route-links" aria-label="Путь до товара"><a href="/">Главная</a><a href="/catalog">Коллекция</a><span>${safe(item.sku)}</span></nav>
    <div class="detail"><figure class="detail-photo">${photo(item)}
      ${canUsePlus()&&item.photo?`<button id="zoom-photo" aria-label="Увеличить фото"><span>${icon('expand')}</span></button>
      <dialog class="gallery" id="gallery" aria-label="${safe(item.name)}">
        <button class="icon-button" data-dismiss aria-label="Закрыть">×</button>
        <button class="enlarge" aria-label="Рассмотреть детали" aria-pressed="false">${photo(item)}</button>
      </dialog>`:''}</figure>
      <div class="detail-copy"><p class="pretitle">${safe(item.category_label)} · ${safe(item.color)}</p><h1>${safe(item.name)}</h1>
        <p class="detail-price">${money.format(item.price)} сом ${item.demo?'<span class="quiet small">· пример цены</span>':''}</p>
        ${canUsePlus()?`<section class="size-selector"><div>Размер ${item.photo?`<a id="measure-product" href="${fittingUrl(item)}#fit-size" class="simple">Подобрать по меркам</a>`:''}</div>
        <div class="size-buttons" role="group" aria-label="Размер">${item.variants.map(v=>`<button data-size="${safe(v.size)}" aria-pressed="false" ${v.stock?'':'disabled'}>${safe(v.size)}</button>`).join('')}</div>
        <p class="small quiet" role="status" id="size-tip">${variants.length?'Если сомневаетесь, оставьте выбор консультанту.':'Нет в наличии. Уточните срок поступления у консультанта.'}</p>
        ${sizes.length?`<details><summary>Мерки изделия</summary><table><thead><tr><th>Размер</th><th>Обхват ${bottom?'талии':'груди'}, см</th></tr></thead><tbody>${sizes.map(v=>`<tr><td>${safe(v.size)}</td><td>${safe(v[measurement])}</td></tr>`).join('')}</tbody></table></details>`:''}</section>`:''}
        <label class="field detail-size" ${canUsePlus()?'hidden':''}>Размер<select id="detail-size">${options([['','Уточнить у консультанта'],...variants.map(v=>[v.size,v.size])])}</select></label>
        <div class="detail-actions"><button class="button solid" type="button" id="detail-request">${canUsePlus()?(variants.length?"Примерить в магазине ↗":"Уточнить наличие ↗"):"Собрать к примерке ↗"}</button>
        ${canUsePlus()&&item.photo?`<a class="button" id="try-product" href="${fittingUrl(item)}">Примерить на себе</a>`:''}</div>
        <p class="quiet">${safe(item.detail)}</p>
        <div class="detail-secondary"><button id="favorite" class="simple" type="button" aria-pressed="false">Сохранить в гардероб</button>
        ${canUsePlus()?'<a class="simple" id="style-product" href="/stylist?item='+param(item.sku)+'">Подобрать образ со стилистом <span aria-hidden="true">↗</span></a>':''}</div>
        <p class="inline-status" id="favorite-status" role="status"></p>
        ${item.source?`<a class="simple small" href="${safe(item.source)}" target="_blank" rel="noopener">Исходное фото KiP ↗</a>`:''}
      </div></div>
    ${related.length?`<section class="detail-related" aria-labelledby="related-title"><header class="section-head"><h2 id="related-title">С чем носить</h2><a class="simple" href="/catalog">Весь каталог <span aria-hidden="true">↗</span></a></header><div class="products">${related.map(item=>card(item)).join('')}</div></section>`:''}
    </section>`,item.name);
  by('detail-request').addEventListener('click',()=>openRequest(item,by('detail-size').value));
  if(canUsePlus()&&variants.length){
    const action=by('detail-request');
    root.insertAdjacentHTML('beforeend',`<div class="quick-fitting" hidden><span>${money.format(item.price)} сом</span><button class="button solid">К примерке ↗</button></div>`);
    const shortcut=root.querySelector('.quick-fitting');
    shortcut.querySelector('button').onclick=()=>openRequest(item,by('detail-size').value);
    const visibility=new IntersectionObserver(([entry])=>{
      shortcut.hidden=!entry.rootBounds||entry.boundingClientRect.bottom<=entry.rootBounds.bottom;
    },{threshold:1});
    visibility.observe(action);
  }
  if(by('zoom-photo')){
    const dialog=by('gallery'),zoom=dialog.querySelector('.enlarge');
    bindDialog(by('zoom-photo'),dialog);
    zoom.onclick=e=>{
      const rect=zoom.getBoundingClientRect();
      const large=zoom.getAttribute('aria-pressed')==='true';
      zoom.setAttribute('aria-pressed',String(!large));
      if(!large)dialog.scrollTo(e.detail?(e.clientX-rect.left)*2-dialog.clientWidth/2:dialog.clientWidth/2,e.detail?(e.clientY-rect.top)*2-dialog.clientHeight/2:dialog.clientHeight/2);
    };
    dialog.onclose=()=>zoom.setAttribute('aria-pressed','false');
  }
  const selector=by('detail-size');
  root.querySelectorAll('[data-size]').forEach(btn=>btn.onclick=()=>{
    selector.value=selector.value===btn.dataset.size?'':btn.dataset.size;
    const sizeQuery=selector.value?'&size='+param(selector.value):'';
    if(by('try-product')){
      by('try-product').href=fittingUrl(item)+sizeQuery;
      by('measure-product').href=fittingUrl(item)+sizeQuery+'#fit-size';
    }
    by('style-product').href='/stylist?item='+param(item.sku)+sizeQuery;
    root.querySelector('.quick-fitting button').textContent='К примерке '+(selector.value?selector.value+' ':'')+'↗';
    root.querySelectorAll('[data-size]').forEach(b=>b.setAttribute('aria-pressed',String(selector.value===b.dataset.size)));
    by('size-tip').textContent=selector.value?'Размер '+selector.value+' в наличии':'Если сомневаетесь, оставьте выбор консультанту.';
  });
  const favor=by('favorite');
  if(canUsePlus()){
    const render=()=>{
      const active=saved.has(item.sku);
      favor.setAttribute('aria-pressed',String(active));
      favor.innerHTML=icon('heart')+(active?'Убрать из избранного':'В избранное');
    };
    render();
    favor.onclick=()=>busy(favor,by('favorite-status'),'',async()=>{await toggleSaved(item.sku);render();});
    return;
  }
  if(session.user?.role==='buyer'){
    const result=await api('/favorites');
    setFavorite(result.skus.includes(item.sku));
  }
  function setFavorite(pressed) {
    favor.setAttribute('aria-pressed',String(pressed));
    favor.textContent=pressed?'Убрать из гардероба':'Сохранить в гардероб';
  }
  favor.addEventListener('click',()=>{
    if(!session.user || session.user.role!=='buyer'){
      location.href='/login?next='+param(location.pathname+location.search);
      return;
    }
    busy(favor,by('favorite-status'),'Сохраняем…',async()=>{
      const enabled=favor.getAttribute('aria-pressed')==='false';
      await api('/favorites',{sku:item.sku,enabled});
      setFavorite(enabled);
      status(by('favorite-status'),enabled?'Вещь сохранена в гардеробе.':'Вещь убрана из гардероба.');
    });
  });
}

function encodeFile(file,maxSize) {
  if(!file?.size||file.size>maxSize) return Promise.reject(new Error('Проверьте, что файл не пустой и укладывается в лимит.'));
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Не удалось прочитать файл.'));
    reader.onload=()=>resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}

async function fittingPage(){
  const {mountFitting}=await import('./fitting.js');
  await mountFitting({catalog,session,layout,by,safe,money,icon,productUrl,sampleTones,openLook,api,wireComparison,encodeFile});
}

async function stylistPage(){
  const {mountStylist}=await import('./stylist.js');
  await mountStylist({catalog,session,stockSizes,layout,by,safe,money,icon,productUrl,fittingUrl,
    openLook,saved,api,options,readLookDraft,remaining:items=>{
      const combined=new Set([...lookDraft.map(line=>line.sku),...items.map(item=>item.sku)]);
      return lookLimit-combined.size;
    }});
}

function nextAfterLogin(role) {
  const fallback=role==='staff'?'/team':'/account';
  const value=query.get('next');
  if(role!=='buyer'||!value) return fallback;
  try {
    const requested=new URL(value,location.origin);
    return requested.origin===location.origin&&['/catalog','/product','/fitting','/stylist','/account'].includes(requested.pathname)
      ?requested.pathname+requested.search:fallback;
  } catch { return fallback; }
}
function loginPage() {
  let mode=query.get('mode')==='staff'?'staff':'buyer';
  let register=false;
  layout(`<section class="auth">
    <div class="auth-pic" role="img" aria-label="${canUsePlus()?'Рубашка Stone':'Бордовая куртка'} из коллекции KiP"><div class="auth-note"><img src="/media/kip-logo-light.png" width="105" height="30" alt="KiP"></div></div>
    <div class="auth-pane"><div class="auth-form-box">
      <p class="pretitle">KiP · Бишкек</p><h1 id="auth-title">Ваш гардероб</h1><p class="quiet" id="auth-hint"></p>
      <div class="chips" role="group" aria-label="Кому нужен вход"><button class="chip" type="button" data-login="buyer">Покупателям</button><button class="chip" type="button" data-login="staff">Команде KiP</button></div>
      <form id="auth-form" class="flow">
        <label id="name-field" class="field" hidden>Имя<input name="name" autocomplete="name" maxlength="60"></label>
        <label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
        <label class="field">Пароль<span class="password-field"><input id="auth-password" type="password" name="password" autocomplete="current-password" minlength="10" maxlength="128" required><button type="button" class="simple" id="show-password" aria-controls="auth-password">Показать</button></span><span id="password-hint" hidden>Не менее 10 символов</span></label>
        <button type="submit" id="auth-submit" class="button solid">Войти ↗</button>
      </form>
      <button type="button" id="auth-change" class="simple">Создать аккаунт</button>
      <p id="auth-help" class="quiet small"><a class="simple" href="${safe(whatsappUrl('Здравствуйте, KiP! Помогите восстановить доступ к гардеробу на сайте.'))}" target="_blank" rel="noopener">Забыли пароль? Напишите нам ↗</a></p>
      <p id="auth-consent" class="quiet small" hidden>Создавая аккаунт, вы соглашаетесь с <a href="/privacy">обработкой персональных данных</a>.</p>
      ${session.demo?`<div class="auth-demo"><p class="quiet">Локальное демо, пароль не нужен.</p><button class="button" id="demo-login" type="button">Войти в демо ↗</button></div>`:''}
      <p id="auth-status" class="inline-status" role="status"></p>
    </div></div></section>`,'Вход');
  by('show-password').onclick=()=>{
    const reveal=by('auth-password').type==='password';
    by('auth-password').type=reveal?'text':'password';
    by('show-password').textContent=reveal?'Скрыть':'Показать';
  };
  function change(){
    by('password-hint').hidden=!register;
    by('auth-password').type='password';
    by('show-password').textContent='Показать';
    document.querySelectorAll('[data-login]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.login===mode)));
    const staff=mode==='staff';
    by('auth-title').textContent=staff?'Кабинет KiP':register?'Создать гардероб':'Ваш гардероб';
    by('auth-hint').textContent=staff?'Товары, импорт поставок и журнал спроса.':'Избранные вещи и быстрый переход к примерке.';
    by('name-field').hidden=!register;
    by('name-field').querySelector('input').required=register;
    by('auth-password').autocomplete=register?'new-password':'current-password';
    by('auth-submit').textContent=register?'Создать аккаунт ↗':'Войти ↗';
    by('auth-change').hidden=staff;
    by('auth-help').hidden=staff||register;
    by('auth-consent').hidden=!register;
    by('auth-change').textContent=register?'Уже есть аккаунт':'Создать аккаунт';
    if(by('demo-login')) by('demo-login').textContent=staff?'Открыть демо команды ↗':'Открыть демо покупателя ↗';
    status(by('auth-status'),'');
  }
  document.querySelectorAll('[data-login]').forEach(button=>button.addEventListener('click',()=>{
    mode=button.dataset.login;
    register=false;
    change();
  }));
  by('auth-change').addEventListener('click',()=>{register=!register;change();});
  by('auth-form').addEventListener('submit',e=>{
    e.preventDefault();
    busy(e.submitter,by('auth-status'),'Входим…',async()=>{
      const result=await api(register?'/register':'/login',{...Object.fromEntries(new FormData(e.target)),role:mode});
      location.href=nextAfterLogin(result.user.role);
    });
  });
  by('demo-login')?.addEventListener('click',e=>busy(e.currentTarget,by('auth-status'),'Открываем…',async()=>{
    const result=await api('/demo',{role:mode});
    location.href=nextAfterLogin(result.user.role);
  }));
  change();
}
// Demonstration accounts have no password of their own.
const passwordButton=()=>session.user.email.endsWith('@kip.invalid')?'':
  '<button class="simple" type="button" data-password aria-haspopup="dialog">Сменить пароль</button>';
function mountPasswordDialog(trigger){
  document.body.insertAdjacentHTML('beforeend',`<dialog id="password-dialog" aria-labelledby="password-title">
    <div class="dialog-top"><h2 id="password-title">Сменить пароль</h2><button data-dismiss class="icon-button" type="button" aria-label="Закрыть">×</button></div>
    <form id="password-form" class="flow">
      <input type="email" name="email" autocomplete="username" value="${safe(session.user.email)}" hidden>
      <label class="field">Текущий пароль<input type="password" name="current" autocomplete="current-password" maxlength="128" required></label>
      <label class="field">Новый пароль, не менее 10 символов<input type="password" name="password" autocomplete="new-password" minlength="10" maxlength="128" required></label>
      <button class="button solid" type="submit">Сохранить пароль</button>
      <p id="password-status" class="inline-status" role="status"></p>
    </form></dialog>`);
  const form=by('password-form');
  bindDialog(trigger,by('password-dialog'));
  by('password-dialog').addEventListener('close',()=>{form.reset();status(by('password-status'),'');});
  form.addEventListener('submit',e=>{
    e.preventDefault();
    busy(e.submitter,by('password-status'),'Сохраняем…',async()=>{
      await api('/password',{current:form.elements.current.value,password:form.elements.password.value});
      form.reset();
      status(by('password-status'),'Пароль изменён. На других устройствах нужно войти заново.');
    });
  });
}
async function accountPage() {
  if(!session.user) { location.replace('/login?next=/account');return;}
  if(session.user.role==='staff') {location.replace('/team');return;}
  const favorites=canUsePlus()?null:await api('/favorites');
  const wardrobe=catalog.filter(item=>favorites?favorites.skus.includes(item.sku):saved.has(item.sku));
  if(!canUsePlus()){
    layout(`<section class="shell section wardrobe-page">${headline('Ваш гардероб',wardrobe.length?quantity(wardrobe.length,'сохранённая вещь','сохранённые вещи','сохранённых вещей'):'',safe(session.user.name))}
      <div class="wardrobe-tools"><a href="/catalog" class="simple">Вернуться в коллекцию ↗</a>${passwordButton()}<button type="button" data-logout class="simple">Выйти</button></div>
      ${wardrobe.length?`<div class="products">${wardrobe.map(item=>card(item)).join('')}</div>`:'<p class="panel-empty">Пока пусто. Откройте вещь в каталоге и сохраните её здесь.</p>'}</section>`,'Гардероб');
    return;
  }
  layout(`<section class="shell section wardrobe-page wardrobe-plus">
    <header class="page-head wardrobe-heading"><div><p class="pretitle">${safe(session.user.name)}</p><h1>Ваш гардероб</h1></div>
      <div><a class="simple" href="#buyer-history">История заявок</a><a class="button" href="/catalog" id="wardrobe-collection">Открыть каталог</a>${passwordButton()}<button class="simple" type="button" data-logout>Выйти</button></div>
    </header>
    <div class="wardrobe-layout">
      <section class="wardrobe-fitting" aria-labelledby="wardrobe-fitting-title"><header><h2 id="wardrobe-fitting-title">К примерке</h2><span id="wardrobe-look-count"></span></header>
        <div id="wardrobe-look"></div><button class="button solid" id="wardrobe-request" type="button" aria-haspopup="dialog" hidden>Продолжить к заявке <span aria-hidden="true">↗</span></button>
      </section>
      <section class="wardrobe-saved" aria-labelledby="wardrobe-saved-title"><header><h2 id="wardrobe-saved-title">Сохранённые вещи</h2><span id="wardrobe-saved-count"></span></header>
        <p class="inline-status" id="wardrobe-status" role="status" tabindex="-1"></p><div id="wardrobe-saved-items"></div>
      </section>
    </div>
    <section class="buyer-history" id="buyer-history" aria-labelledby="buyer-history-title">
      <header class="section-head"><h2 id="buyer-history-title">История заявок</h2><button class="simple" type="button" id="buyer-history-refresh">Обновить</button></header>
      <p class="inline-status" role="status" id="buyer-history-note"></p><div id="buyer-history-list" class="buyer-history-list"></div>
      <button class="button" id="buyer-history-more" type="button" hidden>Показать ещё</button>
    </section>
    </section>`,'Гардероб');
  function renderSaved(){
    by('wardrobe-saved-count').textContent=String(wardrobe.length);
    by('wardrobe-saved-items').innerHTML=wardrobe.length?`<div class="products">${wardrobe.map(item=>card(item,`<div class="wardrobe-actions"><button class="button" type="button" data-wardrobe-add="${safe(item.sku)}" aria-label="Добавить к примерке: ${safe(item.name)}">К примерке</button><button class="simple" type="button" data-wardrobe-remove="${safe(item.sku)}" aria-label="Убрать из сохранённых: ${safe(item.name)}">Убрать</button></div>`)).join('')}</div>`:
      `<div class="wardrobe-welcome"><p>Здесь появятся вещи, которые вы сохраните в каталоге.</p><a class="simple" href="/catalog">Найти одежду <span aria-hidden="true">↗</span></a></div>`;
  }
  by('wardrobe-saved-items').addEventListener('click',e=>{
    const add=e.target.closest('[data-wardrobe-add]');
    if(add){openLook([{sku:add.dataset.wardrobeAdd,size:''}]);return;}
    const remove=e.target.closest('[data-wardrobe-remove]');
    if(!remove)return;
    busy(remove,by('wardrobe-status'),'Обновляем гардероб…',async()=>{
      const sku=remove.dataset.wardrobeRemove;
      await api('/favorites',{sku,enabled:false});
      saved.delete(sku);
      const index=wardrobe.findIndex(item=>item.sku===sku);
      if(index!==-1)wardrobe.splice(index,1);
      renderSaved();
      status(by('wardrobe-status'),'Вещь убрана из сохранённых.');
      (by('wardrobe-saved-items').querySelectorAll('[data-wardrobe-remove]')[index]||by('wardrobe-status')).focus();
    });
  });
  by('wardrobe-request').addEventListener('click',()=>openLook());
  renderSaved();
  renderWardrobeLook();
  mountBuyerHistory();
  if(location.hash==='#buyer-history')requestAnimationFrame(()=>by('buyer-history').scrollIntoView({behavior:'instant'}));
}

function mountBuyerHistory(){
  const list=by('buyer-history-list');
  const note=by('buyer-history-note');
  const more=by('buyer-history-more');
  const refresh=by('buyer-history-refresh');
  let cursor=null, latest=0;
  async function load(append=false){
    const call=++latest;
    refresh.disabled=more.disabled=true;
    status(note,'Обновляем историю…');
    try {
      const history=await api('/account/requests'+(append&&cursor?'?before='+param(cursor):''));
      if(call!==latest)return;
      const cards=history.requests.map(request=>`<article class="buyer-history-card">
        <header><div><h3>${safe(request.code)}</h3><p class="quiet small">${dateTime.format(request.created*1000)}</p>${request.status_updated>request.created?`<p class="quiet small">Статус обновлён ${dateTime.format(request.status_updated*1000)}</p>`:''}</div>
          <span class="request-state" data-request-state="${safe(request.status)}">${requestStatusLabel(request.status)}</span></header>
        ${request.status==='cancelled'?'<p class="quiet">Заявка отменена. Если планы изменились, соберите новую.</p>':`<ol class="progress-line">${requestStatuses.slice(0,4).map(([key,label],index)=>`<li class="${index<=requestStatuses.findIndex(([k])=>k===request.status)?'reached':''}" ${request.status===key?'aria-current="step"':''}>${label}</li>`).join('')}</ol>`}
        ${request.status==='prepared'?'<p class="quiet small">Отправьте сообщение в WhatsApp, если ещё не отправили. Консультант подтвердит наличие.</p>':''}
        <ul>${request.items.map(item=>`<li><span class="look-product">${product(item.sku)?.photo?photo(product(item.sku)):''}${safe(item.name)}</span><span class="quiet">${item.size?'Размер '+safe(item.size):'Размер уточняется'}</span></li>`).join('')}</ul>
        <a class="button" href="${safe(whatsappUrl(request.text))}" data-history-whatsapp="${safe(request.code)}" target="_blank" rel="noopener">Открыть в WhatsApp <span aria-hidden="true">↗</span></a>
      </article>`).join('');
      if(append)list.insertAdjacentHTML('beforeend',cards);
      else list.innerHTML=cards||'<p class="wardrobe-welcome">Здесь появятся заявки, которые вы подготовите из этого аккаунта.</p>';
      cursor=history.next;
      more.hidden=!cursor;
      status(note,'');
    } catch(error){if(call===latest)status(note,error.message+' Нажмите «Обновить», чтобы повторить.',true);}
    finally{if(call===latest)refresh.disabled=more.disabled=false;}
  }
  list.addEventListener('click',event=>{
    const link=event.target.closest('[data-history-whatsapp]');
    if(link)trackWhatsApp(link.dataset.historyWhatsapp);
  });
  refreshBuyerRequests=()=>load();
  refresh.addEventListener('click',refreshBuyerRequests);
  more.addEventListener('click',()=>load(true));
  addEventListener('focus',refreshBuyerRequests);
  load();
}

function renderWardrobeLook(){
  const list=by('wardrobe-look');
  if(!list)return;
  by('wardrobe-look-count').textContent=String(lookDraft.length);
  by('wardrobe-request').hidden=!lookDraft.length;
  list.innerHTML=lookDraft.length?lookDraft.map(({sku,size},index)=>{
    const item=product(sku);
    const choices=availableSizes(item);
    const stale=size&&!choices.includes(size);
    return `<article class="wardrobe-look-line">
      <a class="wardrobe-thumb" href="${productUrl(item)}" aria-label="Открыть ${safe(item.name)}">${item.photo?`<img src="${safe(item.photo)}" alt="" width="48" height="58">`:''}</a>
      <div class="wardrobe-look-body"><a href="${productUrl(item)}"><strong>${safe(item.name)}</strong></a>
        <label class="field">Размер<select data-wardrobe-size="${index}" aria-label="Размер для ${safe(item.name)}">${options([['','Уточню'],...choices.map(value=>[value,value])],size)}${stale?`<option value="${safe(size)}" selected disabled>${safe(size)} · закончился</option>`:''}</select></label>
        <button class="simple" type="button" data-wardrobe-drop="${index}" aria-label="Убрать из примерки: ${safe(item.name)}">Убрать</button>
      </div></article>`;
  }).join(''):'<p class="quiet">Добавьте вещи, чтобы подготовить одну заявку на примерку или доставку.</p>';
  list.querySelectorAll('[data-wardrobe-size]').forEach(select=>select.addEventListener('change',()=>{
    const index=Number(select.dataset.wardrobeSize);
    lookDraft[index].size=select.value;
    saveLookDraft();
    renderLookDraft();
    list.querySelectorAll('[data-wardrobe-size]')[index]?.focus();
  }));
  list.querySelectorAll('[data-wardrobe-drop]').forEach(button=>button.addEventListener('click',()=>{
    const index=Number(button.dataset.wardrobeDrop);
    lookDraft.splice(index,1);
    saveLookDraft();
    renderLookDraft();
    (list.querySelectorAll('[data-wardrobe-drop]')[index]||list.querySelector('[data-wardrobe-drop]')||by('wardrobe-collection')).focus();
  }));
}

function teamPage() {
  if(session.user?.role!=='staff'){location.replace('/login?mode=staff');return;}
  const plus=canUsePlus();
  const menu=plus?[['requests','Заявки'],['products','Товары'],['import','Поставки'],['overview','Показатели']]:
    [['overview','Показатели'],['products','Товары'],['import','Импорт поставки']];
  const current=menu.some(([key])=>key===query.get('view'))?query.get('view'):(plus?'requests':'overview');
  const heading={requests:'Заявки',overview:'Спрос в магазине',products:plus?'Товары и остатки':'Каталог магазина',import:'Импорт поставки'}[current];
  layout(`<section class="team-shell${plus?' team-shell-plus':''}">
    <nav class="team-nav" aria-label="Кабинет магазина">
      <img src="/media/kip-logo-light.png" alt="KiP" width="91" height="26"><p>Управление магазином</p>
      ${menu.map(([key,label])=>`<a href="/team?view=${key}"${current===key?' aria-current="page"':''}>${label}</a>`).join('')}
      <a href="/catalog">Открыть витрину ↗</a>${passwordButton()}<button type="button" class="simple" data-logout>Выйти</button>
    </nav>
    <div class="team-content">
      <header class="team-head"><div><p class="pretitle">${session.demo?'Кабинет KiP · локальное демо':'Кабинет KiP'}</p><h1>${heading}</h1>
        <p class="quiet">${({requests:'Найдите заявку по коду из WhatsApp и отметьте купленные вещи.',overview:'Карточки, примерки, заявки и покупки, подтверждённые командой.',products:'Редактирование цены, размеров и остатков по артикулу.',import:'Таблица → проверка строк → публикация.'})[current]}</p></div>
        ${['overview','products'].includes(current)?'<a class="button solid" href="/team?view=import">Импортировать поставку ↗</a>':''}
      </header>
      <div id="workspace"></div>
    </div>
  </section>`,heading);
  if(current==='requests') teamRequests();
  if(current==='overview') metrics();
  if(current==='products') manual();
  if(current==='import') intakePage();
}

function teamRequests(){
  const states=[['all','Все заявки'],...requestStatuses];
  const stateFromUrl=query.get('state');
  let state=states.some(([key])=>key===stateFromUrl)?stateFromUrl:'all';
  let code=(query.get('code')||'').trim().toUpperCase().slice(0,30);
  by('workspace').innerHTML=`<form class="team-request-tools" id="team-request-filter">
    <label class="field">Код заявки<input name="code" type="search" autocomplete="off" placeholder="KIP-…" maxlength="30" value="${safe(code)}"></label>
    <button class="button solid" type="submit">Найти заявку</button>
    <label class="field">Статус<select name="state">${options(states,state)}</select></label>
    <button class="simple" id="team-request-reset" type="button">Сбросить</button></form>
    <p class="inline-status" id="team-request-status" role="status" tabindex="-1"></p>
    <div class="team-request-list" id="team-request-list"></div>
    <button class="button" id="team-request-next" type="button" hidden>Показать ещё</button>`;
  const form=by('team-request-filter');
  const list=by('team-request-list');
  const feedback=by('team-request-status');
  const more=by('team-request-next');
  let next=null,latest=0;

  function requestCard(request){
    const purchased=request.items.filter(item=>item.purchased).length;
    const stamp=dateTime.format(request.created*1000);
    const id='team-request-'+request.id;
    const label=request.purchased?`Куплено ${purchased} из ${request.items.length}`:request.whatsapp?'Открывали WhatsApp':'Сообщение подготовлено';
    const items=request.items.map(item=>{
      const copy=`${product(item.sku)?.photo?photo(product(item.sku),'staff-thumb'):''}<span class="team-request-item-copy"><strong>${safe(item.name)}</strong><span>${safe(item.sku)}</span><span>${item.size?'Размер '+safe(item.size):'Размер уточнит покупатель'}</span></span>`;
      return request.purchased?`<li class="team-request-item">${copy}<span class="request-item-status">${item.purchased?'Куплено':'Без отметки'}</span></li>`:
        `<li><label class="team-request-item"><input type="checkbox" name="sku" value="${safe(item.sku)}">${copy}</label></li>`;
    }).join('');
    return `<article class="team-request" id="${id}">
      <header><div><h2 tabindex="-1" data-request-heading="${safe(request.code)}">${safe(request.code)}</h2><p class="quiet small">${stamp}</p></div>
        <div class="team-request-badges"><span class="request-state" data-request-state="${safe(request.status)}">${requestStatusLabel(request.status)}</span>
        <span class="quiet small">${label}</span></div></header>
      <form class="team-status-form" data-team-status="${safe(request.code)}">
        <label class="field">Статус заявки<select name="status" data-current="${safe(request.status)}">${options(requestStatuses,request.status)}</select></label>
        <button class="button" type="submit" disabled>Сохранить статус</button><p class="inline-status" role="status"></p>
      </form>
      ${request.purchased?`<ul class="team-request-items">${items}</ul>`:`<form data-request-receipt="${safe(request.code)}">
        <fieldset><legend>Какие вещи купили?</legend><ul class="team-request-items">${items}</ul></fieldset>
        <div class="team-request-submit"><button class="button" type="submit">Отметить покупку</button><p class="inline-status" role="status"></p></div>
      </form>`}</article>`;
  }

  async function load({append=false,confirmed='',feedbackText=''}={}){
    const call=++latest;
    more.disabled=true;
    if(!append)list.replaceChildren();
    status(feedback,'Загружаем заявки…');
    const filters=new URLSearchParams({state,code});
    if(append&&next)filters.set('before',next);
    try {
      const data=await api('/team/requests?'+filters);
      if(call!==latest)return;
      const newCards=data.requests.map(requestCard).join('');
      if(append)list.insertAdjacentHTML('beforeend',newCards);
      else list.innerHTML=newCards||`<section class="team-request-empty"><h2>${code?'Заявка не найдена':state==='all'?'Заявок пока нет':'Заявок с таким статусом нет'}</h2><p>${code?'Проверьте код из сообщения WhatsApp.':state==='all'?'Здесь появятся заявки, которые покупатели подготовят на сайте.':'Выберите «Все заявки», чтобы посмотреть полный список.'}</p></section>`;
      next=data.next;
      more.hidden=!next;
      status(feedback,feedbackText||(confirmed?'Покупка отмечена.':append?`Загружено: ${data.requests.length}.`:''));
      if(confirmed){
        const heading=[...list.querySelectorAll('[data-request-heading]')].find(node=>node.dataset.requestHeading===confirmed);
        (heading||feedback).focus();
      }
    } catch(error) {
      if(call===latest){status(feedback,(confirmed?'Изменение сохранено. ':'')+error.message+' Нажмите «Найти заявку», чтобы повторить.',true);if(!append)more.hidden=true;}
    } finally {if(call===latest)more.disabled=false;}
  }
  function applyFilters(){
    const url=new URL(location.href);
    url.searchParams.set('view','requests');
    if(code)url.searchParams.set('code',code);else url.searchParams.delete('code');
    if(state!=='all')url.searchParams.set('state',state);else url.searchParams.delete('state');
    history.replaceState(null,'',url);
    load();
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();
    code=form.elements.code.value.trim().toUpperCase();
    form.elements.code.value=code;
    if(code)state=form.elements.state.value='all';
    applyFilters();
  });
  form.elements.state.addEventListener('change',()=>{state=form.elements.state.value;applyFilters();});
  by('team-request-reset').addEventListener('click',()=>{
    code=form.elements.code.value='';
    state=form.elements.state.value='all';
    applyFilters();
    form.elements.code.focus();
  });
  more.addEventListener('click',()=>load({append:true}));
  list.addEventListener('change',e=>{
    const editor=e.target.closest('form');
    const message=editor?.querySelector('[data-error="true"]');
    if(message)status(message,'');
    if(editor?.matches('[data-team-status]'))editor.querySelector('button').disabled=e.target.value===e.target.dataset.current;
  });
  list.addEventListener('submit',e=>{
    e.preventDefault();
    const receipt=e.target;
    const message=receipt.querySelector('[role="status"]');
    if(receipt.matches('[data-team-status]')){
      const code=receipt.dataset.teamStatus;
      const field=receipt.elements.status;
      const value=field.value;
      busy(e.submitter,message,'Сохраняем статус…',async()=>{
        field.disabled=true;
        try {
          await api('/team/request-status',{code,status:value});
          await load({confirmed:code,feedbackText:'Статус заявки обновлён.'});
        } finally {field.disabled=false;}
      });
      return;
    }
    const skus=new FormData(receipt).getAll('sku');
    if(!skus.length){status(message,'Отметьте купленные вещи.',true);return;}
    busy(e.submitter,message,'Сохраняем…',async()=>{
      await api('/team/purchase',{code:receipt.dataset.requestReceipt,skus});
      await load({confirmed:receipt.dataset.requestReceipt});
    });
  });
  load();
}

function demandOverview(rows){
  const popular=rows.filter(row=>row.requests>0).slice(0,5);
  if(!popular.length)return '<p class="panel-empty">Рейтинг моделей и размеров появится после первых заявок за выбранный период.</p>';
  const counts=new Map(),low=[];
  for(const row of rows){
    for(const [size,count] of Object.entries(row.sizes)){
      counts.set(size,(counts.get(size)||0)+count);
      const stock=product(row.sku)?.variants.find(v=>v.size===size)?.stock;
      if(stock!=null&&stock<=1)low.push({name:row.name,size,stock,count});
    }
  }
  const bars=entries=>entries.map(([label,n])=>`<div class="demand-bar"><span>${safe(label)}</span><strong>${n}</strong><i style="width:${100*n/entries[0][1]}%"></i></div>`).join('');
  return `<section class="team-panel demand"><div><h2>Модели в заявках</h2>${bars(popular.map(row=>[row.name,row.requests]))}</div>
    <div><h2>Размеры в заявках</h2>${bars([...counts].sort((a,b)=>b[1]-a[1]).slice(0,5))||'<p>Пока без указания размера</p>'}</div>
    ${low.length?`<div class="low-stock"><h3>Проверить остатки</h3>${low.sort((a,b)=>b.count-a.count).slice(0,5).map(item=>`<p>${safe(item.name)} · размер ${safe(item.size)} · ${quantity(item.count,'заявка','заявки','заявок')} · остаток ${item.stock} шт.</p>`).join('')}</div>`:''}</section>`;
}
function metrics() {
  const stage=by('workspace');
  const plus=canUsePlus();
  stage.innerHTML=`<div class="tools"><div class="chips" role="group" aria-label="Период">
      <button type="button" class="chip" data-days="7" aria-pressed="true">7 дней</button><button type="button" class="chip" data-days="30" aria-pressed="false">30 дней</button>
    </div><p class="inline-status" id="metrics-status" role="status"></p></div>
    ${plus?`<form id="request-search" class="request-search"><label class="field">Код заявки<input name="code" type="search" autocomplete="off" maxlength="30" placeholder="KIP-…"></label>
      <button type="submit" class="button">Найти в журнале</button><button type="reset" class="simple">Сбросить</button></form>`:''}
    <div id="metrics-body"></div>`;
  let latest=0;
  let days='7',code='';
  async function load(){
    const call=++latest;
    status(by('metrics-status'),'Собираем события…');
    try {
      const data=await api('/team/metrics?days='+days+(code?'&code='+param(code):''));
      if(call!==latest) return;
      const index=[['view','Открытия карточек'],['try','Примерки'],['request',plus?'Подготовленные заявки':'Заявки'],
        ...(plus?[['whatsapp','Переходы в WhatsApp']]:[]),['purchase','Покупки']];
      by('metrics-body').innerHTML=`<div class="kpis${plus?' plus-kpis':''}">${index.map(([key,label])=>`<div><span>${label}</span><strong data-total="${key}">${money.format(data.totals[key]||0)}</strong></div>`).join('')}</div>
        ${plus?demandOverview(data.products):''}
        <section class="team-panel"><h2>Интерес к моделям</h2><div class="table-wrap"><table>
        <thead><tr><th>Модель</th><th class="num">Просмотры</th><th class="num">Заявки</th><th>${plus?'Размеры в заявках':'Размер'}</th><th class="num">Остаток</th><th class="num">Покупки</th></tr></thead>
        <tbody>${data.products.map(row=>{
          const sizes=plus?Object.entries(row.sizes).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([size,count])=>`${size} × ${count}`).join(' · '):row.size;
          return `<tr><td>${safe(row.name)}</td><td class="num">${row.views}</td><td class="num">${row.requests}</td><td>${safe(sizes||'—')}</td><td class="num">${row.stock??'—'}</td><td class="num">${row.sales}</td></tr>`;
        }).join('')}
        </tbody></table></div><p class="quiet small">${plus?'В колонке «Остаток» показано количество вещей самого запрашиваемого размера.':'Размер в таблице — самый частый в подготовленных заявках по этой модели.'}</p></section>
        <section class="team-panel"><h2>Журнал магазина</h2>
        ${data.recent.length?`<div class="table-wrap"><table><thead><tr><th>Время</th><th>Событие</th><th>Модель</th><th>Код</th><th>Действие</th></tr></thead>
        <tbody>${data.recent.map(row=>{
          const items=row.items||[];
          const sold=items.filter(item=>item.purchased);
          const shown=row.kind==='purchase'?sold:items;
          const names=shown.length?shown.map(item=>`${safe(item.name)}${item.size?' · '+safe(item.size):''}`).join('<br>'):`${safe(row.name||'—')}${row.size?' · '+safe(row.size):''}`;
          let action='—';
          if(row.kind==='request'){
            if(row.purchased)action=items.length>1?`Куплено ${sold.length} из ${items.length}`:'Подтверждено';
            else if(items.length>1)action=`<details class="purchase-choices"><summary>Отметить покупку</summary>
              <form data-purchase-form="${safe(row.code)}"><fieldset><legend>Какие вещи купили?</legend>
              ${items.map(item=>`<label><input type="checkbox" name="sku" value="${safe(item.sku)}">${safe(item.name)}${item.size?' · '+safe(item.size):''}</label>`).join('')}
              <button type="submit" class="button solid">Подтвердить покупку</button></fieldset></form></details>`;
            else action=`<button type="button" class="edit-button" data-confirm="${safe(row.code)}">Отметить покупку</button>`;
          }
          return `<tr>
        <td>${dateTime.format(row.created*1000)}</td><td>${events[row.kind]||safe(row.kind)}</td>
        <td>${names}</td><td>${safe(row.code||'—')}</td><td>${action}</td></tr>`;
        }).join('')}</tbody>
        </table></div>`:code?'<p class="quiet">Заявка с таким кодом не найдена.</p>':'<p class="quiet">Журнал пуст. Откройте карточку на витрине или подготовьте заявку, чтобы увидеть первое событие.</p>'}
        <p class="quiet small">${plus?'Переход учитывается при нажатии на WhatsApp. Покупку по коду заявки подтверждает сотрудник.':'Заявка учитывается после подготовки сообщения. Покупку подтверждает сотрудник.'}</p></section>`;
      status(by('metrics-status'),'');
      document.querySelectorAll('[data-confirm]').forEach(button=>button.addEventListener('click',()=>{
        busy(button,by('metrics-status'),'Сохраняем…',async()=>{
          await api('/team/purchase',{code:button.dataset.confirm});
          await load();
        });
      }));
      stage.querySelectorAll('[data-purchase-form]').forEach(form=>form.addEventListener('submit',e=>{
        e.preventDefault();
        const skus=new FormData(form).getAll('sku');
        if(!skus.length){status(by('metrics-status'),'Отметьте хотя бы одну купленную вещь.',true);return;}
        busy(e.submitter,by('metrics-status'),'Сохраняем…',async()=>{
          await api('/team/purchase',{code:form.dataset.purchaseForm,skus});
          await load();
        });
      }));
    } catch(error) {if(call===latest)status(by('metrics-status'),error.message,true);}
  }
  document.querySelectorAll('[data-days]').forEach(button=>button.addEventListener('click',()=>{
    document.querySelectorAll('[data-days]').forEach(other=>other.setAttribute('aria-pressed',String(button===other)));
    days=button.dataset.days;
    load();
  }));
  by('request-search')?.addEventListener('submit',e=>{
    e.preventDefault();
    code=e.currentTarget.elements.code.value.trim().toUpperCase();
    load();
  });
  by('request-search')?.addEventListener('reset',()=>{
    code='';
    load();
  });
  load();
}

function manual(){
  by('workspace').innerHTML=`<div class="admin-grid">
    <section class="team-panel"><div class="section-head"><h2>Товары и размеры</h2><button id="new-product" type="button" class="button">Добавить товар</button></div>
     ${canUsePlus()?'<label class="field staff-product-search">Поиск товара<input type="search" id="staff-product-search" placeholder="Название или артикул" maxlength="120"></label><p class="quiet small staff-product-count" id="staff-product-count" role="status"></p>':''}
     <div class="table-wrap"><table class="staff-product-table"><thead><tr><th>Артикул / модель</th><th>Категория</th><th class="num">Цена</th><th>В наличии</th><th>Правка</th></tr></thead>
       <tbody id="admin-items"></tbody></table></div><p class="inline-status" id="visibility-status" role="status"></p></section>
    <section class="team-panel admin-form" id="manual-panel" hidden><h2 id="manual-heading">Карточка товара</h2>
      <form id="manual-form" class="flow">
        <div class="two"><label class="field">Артикул<input name="sku" maxlength="40" required></label><label class="field">Название<input name="name" maxlength="100" required></label></div>
        <div class="two"><label class="field">Категория<select name="category" required><option value="" disabled>Выберите категорию</option>${options(categories)}</select></label><label class="field">Цвет<input name="color" maxlength="50" required></label></div>
        <div class="two"><label class="field">Цена, сом<input name="price" type="number" min="1" max="2000000" required></label>
          <label class="field">Выбрать сохранённый размер<select id="variant-chooser"></select></label></div>
        <div class="two"><label class="field">Размер<input name="size" maxlength="12" required></label><label class="field">Остаток<input name="stock" type="number" min="0" max="100000" required></label></div>
        <div class="two"><label class="field">Обхват груди изделия, см<input name="chest_cm" type="number" step="0.1" min="45" max="230"></label>
          <label class="field">Обхват талии изделия, см<input name="waist_cm" type="number" step="0.1" min="45" max="230"></label></div>
        <label class="field">Описание<textarea name="description" maxlength="450"></textarea></label>
        <label class="field">Фото вещи, если хотите добавить или заменить<input name="photo" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <div class="batch-actions"><button type="submit" class="button solid">Сохранить товар</button><button id="cancel-edit" type="button" class="simple">Свернуть форму</button></div>
        <p id="manual-status" class="inline-status" role="status"></p>
      </form></section></div>`;
  const form=by('manual-form');
  const selected=by('variant-chooser');
  let selectedItem=null;
  function rows(){
    const phrase=(by('staff-product-search')?.value||'').trim().toLowerCase();
    const visible=catalog.filter(item=>(item.name+' '+item.sku).toLowerCase().includes(phrase));
    if(by('staff-product-count'))by('staff-product-count').textContent=quantity(visible.length,'товар','товара','товаров');
    by('admin-items').innerHTML=visible.map(item=>`<tr><td><strong>${safe(item.name)}</strong><br><span class="dim">${safe(item.sku)}${item.hidden?' · снят с витрины':''}</span></td><td>${safe(item.category_label)}</td>
      <td class="num">${money.format(item.price)} сом</td><td><span class="stock-label">В наличии</span>${item.variants.map(v=>safe(v.size)+': '+v.stock).join(' · ')}</td><td><button class="edit-button" type="button" data-edit="${safe(item.sku)}">Изменить</button>
        <button class="edit-button" type="button" data-visibility="${safe(item.sku)}" aria-label="${item.hidden?'Вернуть на витрину':'Снять с витрины'}: ${safe(item.name)}">${item.hidden?'Вернуть на витрину':'Снять с витрины'}</button></td></tr>`).join('');
  }
  function variant(size) {
    const match=selectedItem?.variants.find(v=>v.size===size);
    for(const [name,value] of Object.entries({size:match?.size||'',stock:match?.stock??0,chest_cm:match?.chest??'',waist_cm:match?.waist??''})){
      form.elements[name].value=value;
    }
  }
  function edit(item){
    selectedItem=item;
    if(by('quick-product-panel')){by('quick-product-panel').hidden=true;by('new-product').setAttribute('aria-expanded','false');}
    form.reset();
    by('manual-panel').hidden=false;
    status(by('manual-status'),'');
    by('manual-heading').textContent=item?item.name:'Новый товар';
    const fields={sku:item?.sku||'',name:item?.name||'',category:item?item.category:'outer',color:item?.color||'',price:item?.price||'',description:item?.detail||''};
    for(const [name,value] of Object.entries(fields))form.elements[name].value=value;
    form.elements.sku.readOnly=!!item;
    selected.innerHTML=options([...(item?.variants||[]).map(v=>[v.size,v.size]),['','Новый размер']],item?.variants[0]?.size||'');
    variant(selected.value);
    by('manual-panel').scrollIntoView({block:'nearest'});
  }
  by('staff-product-search')?.addEventListener('input',rows);
  if(canUsePlus())mountQuickProduct(rows);
  else by('new-product').addEventListener('click',()=>edit(null));
  by('admin-items').addEventListener('click',e=>{
    const button=e.target.closest('[data-edit]');
    if(button){edit(product(button.dataset.edit));return;}
    const toggle=e.target.closest('[data-visibility]');
    if(!toggle)return;
    const note=by('visibility-status');
    busy(toggle,note,'Сохраняем…',async()=>{
      const item=product(toggle.dataset.visibility);
      item.hidden=(await api('/team/visibility',{sku:item.sku,hidden:!item.hidden})).hidden;
      rows();
      by('admin-items').querySelector(`[data-visibility="${CSS.escape(item.sku)}"]`)?.focus();
      status(note,item.hidden?`«${item.name}» больше не видна покупателям. История заявок сохранена.`:`«${item.name}» снова на витрине.`);
    });
  });
  by('cancel-edit').addEventListener('click',()=>{by('manual-panel').hidden=true;});
  selected.addEventListener('change',()=>variant(selected.value));
  form.addEventListener('submit',e=>{
    e.preventDefault();
    busy(e.submitter,by('manual-status'),'Сохраняем…',async()=>{
      const data=Object.fromEntries(new FormData(form));
      const file=form.elements.photo.files[0];
      delete data.photo;
      if(file)data.photo=await encodeFile(file,5*1024*1024);
      const saved=await api('/team/save',data);
      catalog=(await api('/catalog')).products;
      rows();
      edit(product(saved.sku));
      selected.value=data.size.toUpperCase();
      variant(selected.value);
      status(by('manual-status'),'Карточка и остаток сохранены.');
    });
  });
  rows();
}

function mountQuickProduct(updateProducts){
  const trigger=by('new-product');
  trigger.setAttribute('aria-controls','quick-product-panel');
  trigger.setAttribute('aria-expanded','false');
  by('workspace').insertAdjacentHTML('afterbegin',`<section id="quick-product-panel" class="team-panel quick-product" aria-labelledby="quick-product-title" hidden>
    <header class="section-head"><div><h2 id="quick-product-title">Новая модель</h2><p class="quiet">Одна карточка для всех размеров.</p></div><button type="button" class="simple" id="quick-close">Свернуть форму</button></header>
    <form id="quick-product-form" class="flow">
      <div class="quick-product-main">
        <div class="quick-photo" id="quick-photo-drop"><img id="quick-photo-preview" alt="Предпросмотр фото новой модели" hidden>
          <label class="field">Главное фото<input id="quick-photo" type="file" accept="image/png,image/jpeg,image/webp"></label>
          <p class="small quiet" id="quick-photo-note" role="status">Перетащите фото сюда или выберите файл.</p>
          <button type="button" class="simple small" id="quick-photo-remove" hidden>Убрать фото</button>
        </div>
        <div class="two quick-product-fields">
          <label class="field">Название<input name="name" maxlength="100" required></label>
          <label class="field">Артикул<input name="sku" maxlength="40" minlength="2" autocomplete="off" required></label>
          <label class="field">Категория<select name="category">${options(categories)}</select></label>
          <label class="field">Цвет<input name="color" maxlength="50" required></label>
          <label class="field">Цена, сом<input name="price" type="number" min="1" max="2000000" required></label>
        </div>
      </div>
      <fieldset class="quick-size-block"><legend>Размеры и остатки</legend>
        <div class="chips quick-size-buttons" role="group" aria-label="Выберите размеры">${preferredSizes.filter(Boolean).map(size=>`<button class="chip" type="button" data-quick-size="${size}" aria-pressed="false">${size}</button>`).join('')}</div>
        <div class="quick-custom"><label class="field">Другой размер<input id="quick-custom-size" maxlength="12" placeholder="Например, 58"></label><button class="button" type="button" id="quick-add-size">Добавить</button></div>
        <p id="quick-size-alert" class="inline-status" role="status"></p><div class="quick-stock-grid" id="quick-stock-grid"></div>
        <details id="quick-measurements" hidden><summary>Добавить мерки изделий</summary><div id="quick-measurement-grid"></div></details>
      </fieldset>
      <label class="field">Описание, если есть<textarea name="description" maxlength="450"></textarea></label>
      <div class="batch-actions"><button class="button solid" id="quick-publish" type="submit">Опубликовать товар</button><a class="simple" id="quick-product-link" target="_blank" rel="noopener" hidden>Открыть карточку ↗</a></div>
      <p class="inline-status" id="quick-product-status" role="status"></p>
    </form></section>`);
  const panel=by('quick-product-panel');
  const form=by('quick-product-form');
  const feedback=by('quick-product-status');
  const custom=by('quick-custom-size');
  const sizeAlert=by('quick-size-alert');
  const sizes=new Map();
  let photo,previewUrl;
  function close(){
    panel.hidden=true;
    trigger.setAttribute('aria-expanded','false');
    trigger.focus();
  }
  trigger.addEventListener('click',()=>{
    by('manual-panel').hidden=true;
    panel.hidden=false;
    trigger.setAttribute('aria-expanded','true');
    form.elements.name.focus({preventScroll:true});
    panel.scrollIntoView({block:'start',behavior:'instant'});
  });
  by('quick-close').addEventListener('click',close);
  function attachPhoto(file){
    const note=by('quick-photo-note');
    if(file&&(file.size>5*1024*1024||!file.size||(file.type&&!['image/jpeg','image/png','image/webp'].includes(file.type)))){
      status(note,'Выберите фото JPG, PNG или WebP до 5 МБ.',true);
      by('quick-photo').value='';
      return;
    }
    if(previewUrl)URL.revokeObjectURL(previewUrl);
    photo=file;
    previewUrl=file?URL.createObjectURL(file):'';
    const preview=by('quick-photo-preview');
    preview.hidden=!file;
    if(file)preview.src=previewUrl;else preview.removeAttribute('src');
    by('quick-photo-remove').hidden=!file;
    status(note,file?.name||'Перетащите фото сюда или выберите файл.');
  }
  by('quick-photo').addEventListener('change',e=>{if(e.target.files[0])attachPhoto(e.target.files[0]);});
  by('quick-photo-remove').addEventListener('click',()=>{by('quick-photo').value='';attachPhoto();by('quick-photo').focus();});
  const drop=by('quick-photo-drop');
  drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('is-dragging');});
  drop.addEventListener('dragleave',e=>{if(!drop.contains(e.relatedTarget))drop.classList.remove('is-dragging');});
  drop.addEventListener('drop',e=>{
    e.preventDefault();
    drop.classList.remove('is-dragging');
    if(by('quick-publish').disabled)return;
    if(e.dataTransfer.files.length===1){by('quick-photo').value='';attachPhoto(e.dataTransfer.files[0]);}
    else status(by('quick-photo-note'),'Выберите один файл для главного фото.',true);
  });
  const ordered=()=>[...sizes.keys()].sort((a,b)=>{
    const rank=value=>preferredSizes.includes(value)?preferredSizes.indexOf(value):preferredSizes.length;
    return rank(a)-rank(b)||a.localeCompare(b,'ru',{numeric:true});
  });
  function renderSizes(){
    form.querySelectorAll('[data-quick-size]').forEach(button=>button.setAttribute('aria-pressed',String(sizes.has(button.dataset.quickSize))));
    const entries=ordered();
    by('quick-stock-grid').innerHTML=entries.map(size=>`<div class="quick-stock"><label class="field">${safe(size)} · остаток<input type="number" min="0" max="100000" value="${safe(sizes.get(size).stock)}" data-size="${safe(size)}" data-variant-field="stock" required></label><button class="simple" type="button" data-remove-size="${safe(size)}" aria-label="Убрать размер ${safe(size)}">×</button></div>`).join('');
    by('quick-measurements').hidden=!entries.length;
    by('quick-measurement-grid').innerHTML=entries.map(size=>`<div class="quick-measurement"><strong>${safe(size)}</strong>
      ${[['chest_cm','Грудь, см'],['waist_cm','Талия, см']].map(([field,label])=>`<label class="field">${label}<input type="number" min="45" max="230" step="0.1" value="${safe(sizes.get(size)[field])}" aria-label="${label}, размер ${safe(size)}" data-size="${safe(size)}" data-variant-field="${field}"></label>`).join('')}</div>`).join('');
  }
  function selectSize(size){
    if(sizes.size>=24){status(sizeAlert,'В карточке может быть до 24 размеров.',true);return false;}
    sizes.set(size,{stock:'0',chest_cm:'',waist_cm:''});
    status(sizeAlert,'');
    renderSizes();
    return true;
  }
  function addCustom(){
    const size=custom.value.trim().toUpperCase();
    if(!/^[A-Z0-9./-]{1,12}$/.test(size)){status(sizeAlert,'Введите размер, например 58 или 52/54.',true);return;}
    if(sizes.has(size)){status(sizeAlert,'Этот размер уже добавлен.',true);return;}
    if(selectSize(size))custom.value='';
    custom.focus();
  }
  form.addEventListener('click',e=>{
    const toggle=e.target.closest('[data-quick-size]');
    const remove=e.target.closest('[data-remove-size]');
    if(toggle){
      const size=toggle.dataset.quickSize;
      if(!sizes.has(size)){selectSize(size);return;}
      sizes.delete(size);
      status(sizeAlert,'');
      renderSizes();
    }
    if(remove){sizes.delete(remove.dataset.removeSize);renderSizes();custom.focus();}
  });
  form.addEventListener('input',e=>{
    const field=e.target.dataset.variantField;
    if(field)sizes.get(e.target.dataset.size)[field]=e.target.value;
  });
  form.addEventListener('invalid',e=>{
    const disclosure=e.target.closest('#quick-measurements');
    if(disclosure)disclosure.open=true;
  },true);
  by('quick-add-size').addEventListener('click',addCustom);
  custom.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addCustom();}});
  form.addEventListener('submit',e=>{
    e.preventDefault();
    if(!sizes.size){status(sizeAlert,'Выберите хотя бы один размер.',true);form.querySelector('[data-quick-size]').focus();return;}
    busy(e.submitter,feedback,'Публикуем карточку…',async()=>{
      by('quick-product-link').hidden=true;
      const payload={...Object.fromEntries(new FormData(form)),variants:ordered().map(size=>({size,...sizes.get(size)}))};
      const controls=[...form.elements].filter(control=>!control.disabled);
      controls.forEach(control=>control.disabled=true);
      try {
        if(photo)payload.photo=await encodeFile(photo,5*1024*1024);
        const saved=await api('/team/save',payload);
        form.reset();sizes.clear();renderSizes();attachPhoto();
        const link=by('quick-product-link');
        link.href=productUrl(saved);link.hidden=false;
        status(feedback,`Товар ${saved.sku} опубликован. ${quantity(saved.sizes,'размер сохранён','размера сохранены','размеров сохранено')}.`);
        try {catalog=(await api('/catalog')).products;updateProducts();}
        catch {status(feedback,'Товар опубликован. Обновите страницу, чтобы увидеть его в списке.');}
      } finally {controls.forEach(control=>control.disabled=false);}
    });
  });
}

async function showExchange(){
  const panel=by('exchange-panel');
  let exchange;
  try {exchange=await api('/team/exchange');} catch {return;}
  if(!exchange.enabled||!panel.isConnected)return;
  const {last,waiting,problems}=exchange;
  const when=last&&dateTime.format(last.updated*1000);
  const message=!last?'Обменов ещё не было.':({
    done:`Последний обмен: ${when}. Изменено товаров: ${last.changed}, новых: ${last.created}.`,
    running:'Обмен идёт. Обновите страницу через минуту.',
    interrupted:`Обмен прервался: ${when}. Запустите его в 1С ещё раз.`,
    failed:`Обмен не удался: ${when}. ${last.error}`})[last.state];
  panel.innerHTML=`<h2>Обмен с 1С</h2><div class="flow"><p class="inline-status" id="exchange-state"></p>
    <p class="quiet small">Цены и остатки товаров из 1С меняйте в 1С: обмен заменит правки, сделанные на сайте.</p>
    ${waiting?`<p>${quantity(waiting,'товар','товара','товаров')} из 1С ещё не на витрине. Добавьте фото, категорию и цвет, затем откройте покупателям. <a class="simple" href="/team?view=products">Открыть товары ↗</a></p>`:''}
    ${problems.length?`<details><summary>Проверьте в 1С: ${exchange.problem_count}</summary>
      ${problems.map(item=>`<p class="checkpoint">${safe(item.name)}${item.sku?' · '+safe(item.sku):''} · ${safe(item.problem)}</p>`).join('')}
      ${exchange.problem_count>problems.length?`<p class="quiet small">Показаны первые ${problems.length}.</p>`:''}</details>`:''}</div>`;
  status(by('exchange-state'),message,['failed','interrupted'].includes(last?.state));
  panel.hidden=false;
}

function intakePage(){
  const plus=canUsePlus();
  by('workspace').innerHTML=`<div class="admin-grid">
    <section class="team-panel exchange-panel" id="exchange-panel" aria-label="Обмен с 1С" hidden></section>
    <section class="team-panel intake-panel">
      <h2>Файлы поставки</h2>
      <form id="intake-form" class="flow">
        <div class="two">
          <div class="drop"><label class="field">Таблица товаров<input id="intake-file" type="file" accept=".xlsx,.csv" required></label><p>XLSX или CSV · одна строка на размер · до 300 строк</p></div>
          <div class="drop"><label class="field">ZIP с фото, если нужны новые снимки<input id="intake-photos" type="file" accept=".zip"></label><p>Назовите фото как артикул или укажите имя файла в таблице.</p></div>
        </div>
        ${plus?`<section class="intake-mapping" id="intake-mapping" aria-labelledby="intake-mapping-title" hidden>
          <header><div><h3 id="intake-mapping-title">Колонки таблицы</h3><p class="quiet small">Например, сопоставьте «Код модели» с полем «Артикул».</p></div><span id="intake-mapping-state" class="intake-mapping-state" role="status" hidden></span></header>
          <div class="intake-mapping-grid" id="intake-required"></div>
          <details class="intake-optional"><summary>Дополнительные поля</summary><div class="intake-mapping-grid" id="intake-optional"></div></details>
          <label class="intake-remember"><input type="checkbox" id="intake-remember"> Запомнить колонки для этого формата</label>
          <p class="quiet small" id="intake-format-note">Сайт подставит их при следующей загрузке таблицы с такими же заголовками.</p>
        </section>`:''}
        <div class="batch-actions"><button class="button solid" id="intake-check" type="submit">Проверить перед загрузкой ↗</button>
          <a class="simple" href="/api/team/template">Скачать шаблон XLSX</a>
          ${session.demo?'<button class="simple" type="button" id="intake-example">Проверить пример</button>':''}</div>
      </form>
      <p class="inline-status" id="intake-status" role="status"></p>
      ${plus&&session.demo?`<aside class="intake-demo-files"><h3>Тестовая поставка</h3><p class="quiet small">Две модели с размерами и нестандартными заголовками. Имена фото совпадают с артикулами.</p>
        <a class="button" href="/api/team/example-table" download>Скачать тестовый Excel</a><a class="button" href="/api/team/example-photos" download>Скачать ZIP с фото</a></aside>`:''}
    </section>
    <section class="team-panel" id="draft-panel" hidden>
      <h2>Проверка черновика</h2><p id="draft-summary" class="quiet"></p>
      <div id="draft-errors" role="alert"></div><div class="table-wrap" id="draft-rows"></div>
      <button id="publish-batch" class="button solid" type="button" hidden>Опубликовать в каталоге ↗</button>
      <p id="publish-status" class="inline-status" role="status"></p>
    </section>
  </div>`;
  showExchange();
  const form=by('intake-form');
  const tableInput=by('intake-file');
  const photoInput=by('intake-photos');
  const check=by('intake-check');
  const notice=by('intake-status');
  const mappingPanel=by('intake-mapping');
  let batch=null,revision=0,tableRevision=0,table=null,inspecting=false,checking=false,publishing=false;

  function syncCheck(){
    check.disabled=inspecting||checking||publishing||(plus&&!table);
  }
  function invalidateDraft(){
    ++revision;
    batch=null;
    by('draft-panel').hidden=true;
    by('publish-batch').hidden=true;
  }
  function changed(message='Файлы изменились. Проверьте их перед публикацией.'){
    const hasPreview=batch||!by('draft-panel').hidden||checking;
    invalidateDraft();
    if(hasPreview)status(notice,message);
    return hasPreview;
  }
  function mappingNotice(message){
    const marker=by('intake-mapping-state');
    marker.hidden=!message;
    marker.textContent=message;
  }
  function renderMapping(info){
    const rows=[['','Выберите колонку'],...info.columns.map(column=>[column.key,`${column.label} · ${column.position}`])];
    function fieldMarkup(field){
      return `<div class="field"><label for="intake-column-${field.key}">${safe(field.label)}</label><select id="intake-column-${field.key}" aria-describedby="intake-sample-${field.key}" data-map-field="${field.key}"${field.required?' required':''}>${options(field.required?rows:[['','Пропустить'],...rows.slice(1)],info.mapping[field.key]||'')}</select><span id="intake-sample-${field.key}" class="quiet small intake-column-sample"></span></div>`;
    }
    by('intake-required').innerHTML=info.fields.filter(field=>field.required).map(fieldMarkup).join('');
    by('intake-optional').innerHTML=info.fields.filter(field=>!field.required).map(fieldMarkup).join('');
    mappingPanel.querySelector('details').open=false;
    const remember=by('intake-remember');
    remember.checked=info.can_remember;
    remember.disabled=!info.can_remember;
    by('intake-format-note').textContent=info.can_remember?'Сайт подставит их при следующей загрузке таблицы с такими же заголовками.':'Для запоминания названия колонок должны отличаться. Эту таблицу можно проверить вручную.';
    mappingNotice(info.saved?'Сохранённые колонки подставлены':'');
    mappingPanel.querySelectorAll('[data-map-field]').forEach(updateSample);
    mappingPanel.hidden=false;
  }
  function updateSample(select){
    const column=table.info.columns.find(item=>item.key===select.value);
    select.nextElementSibling.textContent=column?.sample?'Например: '+column.sample:'';
  }
  async function inspect(hadPreview){
    const call=++tableRevision;
    const file=tableInput.files[0];
    table=null;
    mappingPanel.hidden=true;
    // Hidden required fields must not intercept the native form validator for a new file.
    by('intake-required').replaceChildren();
    by('intake-optional').replaceChildren();
    inspecting=!!file;
    syncCheck();
    if(!file){status(notice,'Выберите таблицу поставщика.');return;}
    status(notice,'Читаем заголовки таблицы…');
    try {
      const base64=await encodeFile(file,6*1024*1024);
      const info=await api('/team/import-columns',{name:file.name,table:base64});
      if(call!==tableRevision)return;
      table={base64,name:file.name,info};
      renderMapping(info);
      status(notice,hadPreview?'Файлы изменились. Проверьте их перед публикацией.':info.saved?'Сопоставление восстановлено. Проверьте поставку.':'Проверьте колонки и заполните пропуски.');
    } catch(error){if(call===tableRevision)status(notice,error.message,true);}
    finally{if(call===tableRevision){inspecting=false;syncCheck();}}
  }
  function show(result){
    batch=result.batch;
    by('draft-panel').hidden=false;
    by('draft-summary').textContent=`${quantity(result.products,'товар','товара','товаров')} · ${quantity(result.rows.length,'строка','строки','строк')} без ошибок · ${quantity(result.errors.length,'ошибка','ошибки','ошибок')}`;
    const previewPhoto=sku=>{
      if(!plus)return '';
      const thumbnail=Object.hasOwn(result.thumbnails||{},sku)&&result.thumbnails[sku];
      const src=thumbnail?'data:image/jpeg;base64,'+thumbnail:product(sku)?.photo;
      return src?`<img src="${safe(src)}" class="intake-thumb" alt="Фото ${safe(sku)}">`:'<span class="small quiet">Без фото</span>';
    };
    by('draft-rows').innerHTML=result.rows.length?`<table><thead><tr><th>Строка</th><th>Товар</th><th>Размер</th><th class="num">Цена</th><th class="num">Остаток</th><th>Фото</th></tr></thead>
      <tbody>${result.rows.map(row=>`<tr><td data-column="Строка">${row.line}</td><td><div class="look-product">${previewPhoto(row.sku)}<div>${safe(row.name)}<br><span class="dim">${safe(row.sku)}</span></div></div></td><td data-column="Размер">${safe(row.size)}</td>
        <td data-column="Цена, сом" class="num">${money.format(row.price)}</td><td data-column="Остаток" class="num">${row.stock}</td><td data-column="Фото">${safe(row.image||'—')}</td></tr>`).join('')}</tbody></table>`:'';
    by('draft-errors').innerHTML=result.errors.map(error=>`<p class="checkpoint">Строка ${error.line} · ${safe(error.message)}</p>`).join('');
    by('publish-batch').hidden=!batch;
    status(by('publish-status'),batch?'Проверьте данные, затем опубликуйте.':'Исправьте ошибки в файле и загрузите его снова.');
    if(result.mapping_saved)mappingNotice('Сопоставление сохранено');
    if(result.errors.length)status(notice,'Есть ошибки. Публикация заблокирована до исправления строк.',true);
    else status(notice,result.mapping_saved?'Таблица проверена, колонки сохранены.':'Таблица проверена.');
    if(plus)by('draft-panel').scrollIntoView({block:'start',behavior:'instant'});
  }
  async function preview(button,input){
    if(publishing||checking)return;
    invalidateDraft();
    const checked=revision;
    checking=true;
    await busy(button,notice,'Читаем файлы…',async()=>{
      try {
        const result=await api('/team/preview',await input());
        if(checked===revision)show(result);
      } catch(error) {
        if(checked===revision)throw error;
      }
    });
    checking=false;
    syncCheck();
  }
  if(plus){
    for(const input of [tableInput,photoInput]){
      const zone=input.closest('.drop');
      zone.classList.add('file-zone');
      input.insertAdjacentHTML('beforebegin',`<span class="file-label">${icon('upload')}<span>Выберите или перетащите файл</span></span>`);
      const label=zone.querySelector('.file-label span');
      input.addEventListener('change',()=>{
        label.textContent=input.files[0]?.name||'Выберите или перетащите файл';
        zone.classList.toggle('loaded',!!input.files.length);
      });
      const clear=document.createElement('button');
      clear.type='button';
      clear.className='simple clear-file';
      clear.textContent='Убрать файл';
      clear.hidden=true;
      zone.append(clear);
      input.addEventListener('change',()=>clear.hidden=!input.files.length);
      clear.onclick=()=>{
        if(input.disabled)return;
        input.value='';
        input.dispatchEvent(new Event('change',{bubbles:true}));
        input.focus();
      };
      zone.ondragover=e=>{e.preventDefault();zone.classList.add('over');};
      zone.ondragleave=()=>zone.classList.remove('over');
      zone.ondrop=e=>{
        e.preventDefault();
        zone.classList.remove('over');
        if(input.disabled)return;
        const files=e.dataTransfer.files;
        if(files.length!==1||!input.accept.split(',').some(s=>files[0].name.toLowerCase().endsWith(s))){
          changed();
          status(notice,'Перетащите один файл '+input.accept+' в это поле.',true);
          return;
        }
        input.files=files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
      };
    }
    tableInput.addEventListener('change',()=>inspect(changed()));
    photoInput.addEventListener('change',()=>changed());
    mappingPanel.addEventListener('change',event=>{
      changed('Колонки изменились. Проверьте поставку заново.');
      if(event.target.matches('[data-map-field]')){
        updateSample(event.target);
        mappingNotice('');
      }
    });
    syncCheck();
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();
    const file=tableInput.files[0], photos=photoInput.files[0], selected=table;
    if(!file||(plus&&!selected))return;
    const mapping=plus?Object.fromEntries([...mappingPanel.querySelectorAll('[data-map-field]')].filter(field=>field.value).map(field=>[field.dataset.mapField,field.value])):null;
    preview(e.submitter,async()=>({name:file.name,table:plus?selected.base64:await encodeFile(file,6*1024*1024),
      photos:photos?await encodeFile(photos,14*1024*1024):null,mapping,signature:selected?.info.signature,
      remember:plus&&by('intake-remember').checked}));
  });
  by('intake-example')?.addEventListener('click',e=>preview(e.currentTarget,async()=>({example:true})));
  by('publish-batch').addEventListener('click',e=>{
    if(!batch) return;
    busy(e.currentTarget,by('publish-status'),'Публикуем…',async()=>{
      publishing=true;
      const controls=plus?[...form.querySelectorAll('button,input,select')].filter(control=>!control.disabled):[];
      controls.forEach(control=>control.disabled=true);
      try {
        const result=await api('/team/publish',{batch});
        batch=null;
        by('publish-batch').hidden=true;
        status(by('publish-status'),result.hidden?
          `Сохранено товаров: ${result.published}. Из них сняты с витрины: ${result.hidden}. Вернуть их можно в разделе «Товары».`:
          `Опубликовано товаров: ${result.published}. Они уже доступны в каталоге.`);
        if(plus)by('publish-status').insertAdjacentHTML('beforeend',' <a class="simple" href="/catalog">Открыть каталог ↗</a>');
      } finally {
        publishing=false;
        controls.forEach(control=>control.disabled=false);
        syncCheck();
      }
    });
  });
}

const lookDraftKey='kip-plus-fitting';
const lookLimit=6;
let lookDraft=[], lookRequestKey='', preparedCode='';

function mountLookRequest(){
  const account=by('account-link');
  account.insertAdjacentHTML('beforebegin','<button class="look-draft-trigger" id="open-look" type="button" aria-haspopup="dialog">К примерке <span id="look-count" hidden></span></button>');
  by('request-item').hidden=true;
  const single=by('request-size').closest('label');
  single.hidden=true;
  by('request-size').disabled=true;
  by('request-size').id='request-size-legacy';
  single.insertAdjacentHTML('beforebegin','<div id="look-lines" class="look-lines"></div>');
  by('open-look').addEventListener('click',()=>openLook());
  const timeField=by('request-form').elements.time.closest('label');
  timeField.insertAdjacentHTML('beforebegin',`<label class="field">Как получить вещи<select id="request-fulfillment" name="fulfillment">
    <option value="visit">Примерка в магазине</option><option value="delivery">Уточнить доставку</option>
  </select></label><p id="request-delivery-note" class="quiet small" hidden>Магазин подтвердит наличие, стоимость и условия доставки в WhatsApp.</p>`);
  const fulfillment=by('request-fulfillment');
  fulfillment.addEventListener('change',()=>{
    syncLookFulfillment();
    clearLookPreview();
  });
  by('request-form').elements.time.addEventListener('input',clearLookPreview);
  by('request-form').elements.time.closest('label').insertAdjacentHTML('afterend','<a class="simple" href="/catalog">Вернуться к одежде <span aria-hidden="true">↗</span></a>');
  addEventListener('storage',e=>{
    if(e.key===lookDraftKey){
      readLookDraft();
      clearLookPreview();
      renderLookDraft();
    }
  });
  readLookDraft();
  renderLookDraft();
}

function readLookDraft(){
  try {
    const saved=JSON.parse(localStorage.getItem(lookDraftKey)||'[]');
    if(Array.isArray(saved))lookDraft=saved.filter(entry=>entry&&typeof entry.sku==='string'&&
      typeof entry.size==='string'&&product(entry.sku)).slice(0,lookLimit);
  } catch {}
}

function saveLookDraft(){
  try {localStorage.setItem(lookDraftKey,JSON.stringify(lookDraft));}
  catch {}
  clearLookPreview();
}

function clearLookPreview(){
  lookRequestKey='';
  preparedCode='';
  by('request-output').hidden=true;
  status(by('request-status'),'');
}

function syncLookFulfillment(){
  const fulfillment=by('request-fulfillment');
  const delivery=fulfillment.value==='delivery';
  fulfillment.closest('label').hidden=!lookDraft.length;
  const time=by('request-form').elements.time;
  time.closest('label').hidden=!lookDraft.length||delivery;
  time.disabled=delivery;
  by('request-delivery-note').hidden=!lookDraft.length||!delivery;
}

function renderLookDraft(){
  const count=by('look-count');
  count.textContent=String(lookDraft.length);
  count.hidden=!lookDraft.length;
  const submit=by('request-form').querySelector('[type="submit"]');
  submit.hidden=!lookDraft.length;
  syncLookFulfillment();
  by('look-lines').innerHTML=lookDraft.length?lookDraft.map(({sku,size},index)=>{
    const item=product(sku);
    const sizes=availableSizes(item);
    const stale=size&&!sizes.includes(size);
    return `<div class="look-line">
      <div class="look-product">${item.photo?photo(item):''}<div><strong>${safe(item.name)}</strong><p class="quiet small">${safe(sku)} · ${money.format(item.price)} сом</p></div></div>
      <button type="button" class="simple" data-look-remove="${index}" aria-label="Убрать ${safe(item.name)}">Убрать</button>
      <label class="field">Размер<select id="${index===0?'request-size':'request-size-'+(index+1)}" data-look-size="${index}">${options([
        ['', 'Уточню у консультанта'],...sizes.map(value=>[value,value])
      ],size)}${stale?`<option value="${safe(size)}" selected disabled>${safe(size)} · недоступен</option>`:''}</select></label>
      ${stale?`<p class="quiet small">Размер ${safe(size)} закончился. Выберите другой.</p>`:''}
    </div>`;
  }).join(''):'<p class="quiet">Добавьте вещи из каталога, образа или примерочной.</p>';
  renderWardrobeLook();
  by('look-lines').querySelectorAll('[data-look-size]').forEach(select=>select.addEventListener('change',()=>{
    lookDraft[Number(select.dataset.lookSize)].size=select.value;
    saveLookDraft();
    renderWardrobeLook();
  }));
  by('look-lines').querySelectorAll('[data-look-remove]').forEach(button=>button.addEventListener('click',()=>{
    const index=Number(button.dataset.lookRemove);
    lookDraft.splice(index,1);
    saveLookDraft();
    renderLookDraft();
    (by('look-lines').querySelectorAll('[data-look-remove]')[index]||by('look-lines').querySelector('[data-look-remove]')||by('close-request')).focus();
  }));
}

function openLook(entries=[]){
  readLookDraft();
  let full=false;
  for(const {sku,size} of entries){
    const item=product(sku);
    if(!item)continue;
    const requested=availableSizes(item).includes(size)?size:'';
    const existing=lookDraft.find(line=>line.sku===sku);
    if(existing){if(requested)existing.size=requested;continue;}
    if(lookDraft.length>=lookLimit){full=true;continue;}
    lookDraft.push({sku,size:requested});
  }
  if(entries.length)saveLookDraft();
  renderLookDraft();
  if(full)status(by('request-status'),'В одной заявке может быть до шести вещей.',true);
  by('request-dialog').showModal();
  by('request-dialog').scrollTop=0;
}

function openRequest(item,size=''){
  if(canUsePlus()){
    openLook([{sku:item.sku,size}]);
    return;
  }
  activeRequest=item;
  by('request-item').textContent=item.name+' · '+item.sku;
  const available=item.variants.filter(v=>v.stock>0).map(v=>[v.size,v.size]);
  by('request-size').innerHTML=options([['','Уточню у консультанта'],...available],size);
  by('request-form').elements.time.value='';
  by('request-output').hidden=true;
  status(by('request-status'),'');
  by('request-dialog').showModal();
}
by('close-request').addEventListener('click',()=>by('request-dialog').close());
by('request-form').addEventListener('submit',e=>{
  e.preventDefault();
  const plus=canUsePlus();
  if(plus&&!lookDraft.length)return;
  busy(e.submitter,by('request-status'),'Подготавливаем сообщение…',async()=>{
    const payload=Object.fromEntries(new FormData(e.target));
    if(plus)lookRequestKey ||= crypto.randomUUID();
    const key=lookRequestKey;
    const result=plus
      ?await api('/look-request',{...payload,request_key:key,items:lookDraft})
      :await api('/request',{...payload,sku:activeRequest.sku});
    if(plus&&lookRequestKey!==key)return;
    preparedCode=result.code;
    by('request-message').textContent=result.text;
    by('send-whatsapp').href=whatsappUrl(result.text);
    by('request-output').hidden=false;
    status(by('request-status'),'Проверьте сообщение и откройте WhatsApp.');
    refreshBuyerRequests?.();
    if(plus&&by('request-dialog').open){
      by('send-whatsapp').focus({preventScroll:true});
      by('send-whatsapp').scrollIntoView({behavior:'instant',block:'nearest'});
    }
  });
});
by('send-whatsapp').addEventListener('click',()=>{
  if(canUsePlus()&&preparedCode)trackWhatsApp(preparedCode);
});
function trackWhatsApp(code){
  const body=JSON.stringify({code});
  const payload=new Blob([body],{type:'application/json'});
  if(!navigator.sendBeacon?.('/api/request/whatsapp',payload)){
    fetch('/api/request/whatsapp',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true}).catch(()=>{});
  }
}

function wiring(){
  document.querySelectorAll('[data-logout]').forEach(node=>node.addEventListener('click',async()=>{
    node.disabled=true;
    try {await api('/logout',{});location.assign('/');}
    catch {node.disabled=false;node.textContent='Повторить выход';}
  }));
  const passwordTrigger=document.querySelector('[data-password]');
  if(passwordTrigger)mountPasswordDialog(passwordTrigger);
  const observer=new IntersectionObserver(entries=>entries.forEach(entry=>{
    if(!entry.isIntersecting)return;
    observer.unobserve(entry.target);
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
      entry.target.animate([{opacity:.55,transform:'translateY(24px)'},{opacity:1,transform:'translateY(0)'}],
        {duration:530,easing:'cubic-bezier(.22,.68,.26,1)'});
    }
  }),{threshold:.12});
  document.querySelectorAll('[data-reveal]').forEach(element=>observer.observe(element));
}

function missingPage(){
  layout(`<section class="shell section">${headline('Такой страницы нет','Возможно, ссылка устарела или в адресе опечатка.')}
    <a class="button solid" href="/catalog">Смотреть коллекцию <span aria-hidden="true">↗</span></a></section>`,'Страница не найдена');
}

function privacyPage(){
  const plus=canUsePlus();
  const contact=safe(whatsappUrl('Здравствуйте, KiP! Вопрос о моих персональных данных на сайте.'));
  layout(`<section class="shell section">${headline('Персональные данные','Какие данные получает сайт KiP, зачем они нужны и как их удалить.')}
    ${session.demo?'<p class="panel-empty">Черновик. Перед открытием магазина текст утверждает владелец.</p>':''}
    <div class="legal">
      <h2>Кто отвечает за данные</h2>
      <p>Магазин мужской одежды KiP, Бишкек, Bishkek Park, 1-й этаж. По любому вопросу о данных <a href="${contact}" target="_blank" rel="noopener">напишите нам в WhatsApp</a>.</p>
      <h2>Что мы храним</h2>
      <ul>
        <li>Аккаунт: имя и email. Сам пароль не хранится, только его необратимый код.</li>
        <li>Гардероб: ${plus?'сохранённые вещи и образы с условиями подбора — повод, стиль, цвета, размер, бюджет':'вещи, которые вы сохранили'}.</li>
        <li>Заявки: ${plus?'вещи, размеры, дату, способ получения, удобное время, статус, переход в WhatsApp и отметки о покупке. Заявки из аккаунта связаны с ним, остальные хранятся только под кодом':'вещь, размер, дату, код и отметку о покупке. С аккаунтом они не связаны'}.</li>
        ${plus?'<li>Попытки онлайн-примерки: дату и стоимость, чтобы соблюдать лимит.</li>':''}
        <li>Просмотры${plus?' и примерки':''} моделей: только дату и артикул, без связи с вами.</li>
      </ul>
      ${plus?'<p>Без аккаунта избранное и список к примерке остаются только в вашем браузере.</p>':''}
      ${plus?`<h2>Фото для онлайн-примерки</h2>
      <p>Ваше фото уходит с устройства, только если вы дали согласие и нажали кнопку примерки. Мы передаём его сервису Pruna AI, который готовит изображение. Сайт не сохраняет ни исходное фото, ни результат. Мерки для подбора размера остаются в браузере.</p>`:''}
      <h2>Кому передаём</h2>
      <p>Заявку вы отправляете сами через WhatsApp, там действуют правила этого сервиса.${plus?' Фото для примерки получает Pruna AI.':''} Рекламных счётчиков на сайте нет.</p>
      <h2>Cookie</h2>
      <p>Сайт использует один файл cookie, чтобы вы оставались в аккаунте. Он действует 7 дней и удаляется при выходе.</p>
      <h2>Как удалить данные</h2>
      <p>Напишите нам в WhatsApp и укажите email аккаунта. Мы попросим подтвердить, что он ваш, и удалим аккаунт и гардероб.${plus?' В заявках останутся только вещи, размеры, даты и статусы без связи с вами.':''} В резервных копиях данные могут храниться дольше, пока копии не сменятся.</p>
    </div></section>`,'Персональные данные');
}

async function boot(){
  const [auth,list]=await Promise.all([api('/session'),api('/catalog')]);
  session=auth;
  document.body.dataset.plan=session.plan;
  // Hidden products reach the team only, and stay inside its workspace.
  const visible=path==='/team'?list.products:list.products.filter(item=>!item.hidden);
  catalog=canUsePlus()&&path!=='/team'?visible.filter(item=>categories.some(([key])=>key===item.category)):visible;
  if(canUsePlus()){
    mountClothingMenu();
    mountLookRequest();
  }
  else document.querySelectorAll('header a[href="/fitting"],header a[href="/stylist"],footer a[href="/fitting"],footer a[href="/stylist"]').forEach(link=>link.hidden=true);
  const account=by('account-link');
  if(session.user){
    const staff=session.user.role==='staff';
    account.href=staff?'/team':'/account';
    account.textContent=staff?'Кабинет KiP ↗':'Мой гардероб ↗';
  }
  document.querySelectorAll('.nav-links a').forEach(link=>{if(link.pathname===path)link.setAttribute('aria-current','page');});
  if(canUsePlus()){
    storeHeader(account);
    if(session.user?.role==='buyer'){
      try{saved=new Set((await api('/favorites')).skus);}
      catch{status(by('saved-note'),'Не удалось обновить избранное. Обновите страницу.',true);}
    }
  }
  const pages={'/':home,'/catalog':catalogPage,'/product':productPage,'/fitting':fittingPage,'/stylist':stylistPage,
               '/login':loginPage,'/account':accountPage,'/team':teamPage,'/privacy':privacyPage};
  await (pages[path]||missingPage)();
  wiring();
}
boot().catch(error=>layout(`<section class="shell section"><h1>Не удалось открыть KiP</h1><p class="quiet">${safe(error.message)}</p>
  <a class="simple" href="/">Попробовать снова</a></section>`,'KiP'));
