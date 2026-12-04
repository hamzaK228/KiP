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
let session, catalog, activeRequest;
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
function card(item) {
  const sizes=canUsePlus()?availableSizes(item):null;
  return `<article class="item">
    <a class="item-photo" href="${productUrl(item)}" aria-label="Открыть ${safe(item.name)}">${photo(item)}${canUsePlus()?'<span class="item-photo-action" aria-hidden="true">↗</span>':''}</a>
    <div class="item-info"><h3><a href="${productUrl(item)}">${safe(item.name)}</a></h3>
    <span>${money.format(item.price)} сом</span><span class="item-meta">${safe(item.category_label)} · ${safe(item.color)}</span>
    ${sizes?`<p class="item-availability">${sizes.length?`В наличии · ${safe(sizes.slice(0,5).join(' / '))}${sizes.length>5?` +${sizes.length-5}`:''}`:'Нет в наличии'}</p>`:''}</div></article>`;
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
    <div class="feature-grid" data-chapter-photos>${featured.map(card).join('')}</div>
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
          <p>Мужская одежда KiP в Бишкеке. Выберите вещи к примерке в Bishkek Park.</p>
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
        <a class="edition-cta" href="#collection">Смотреть одежду <span aria-hidden="true">↓</span></a>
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
    <a class="hero-credit" href="/product?sku=KIP-TOBACCO">Комплект Tobacco ↗</a></div>
  </section>
  <section class="storyline"><div class="shell"><a href="/catalog?category=outer">Куртки</a><a href="/catalog?category=shirt">Рубашки</a><a href="/catalog?category=knit">Трикотаж</a><a href="/catalog?category=outfit">Готовые комплекты</a></div></section>
  <section class="section shell" data-reveal>
    <div class="section-head"><div><p class="pretitle">Из коллекции</p><h2>Вещи с характером</h2></div><a href="/catalog" class="simple">Весь каталог ↗</a></div>
    <div class="feature-grid">${featured.map(card).join('')}</div>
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
  const cover=product('KIP-STONE');
  const heading=canUsePlus()
    ? `<header class="page-head catalog-cover"><div><p class="pretitle">Мужская одежда · KiP Бишкек</p><h1>Коллекция</h1><p>Выберите модель и размер. Соберите вещи к примерке или уточните доставку в WhatsApp.</p></div>${cover?.photo?`<a class="catalog-cover-photo" href="${productUrl(cover)}"><img src="${safe(cover.photo)}" alt="" width="480" height="640"><span>${safe(cover.name)} <span aria-hidden="true">↗</span></span></a>`:''}</header>`
    : headline('Коллекция','Выберите модель и размер. Наличие можно подтвердить у консультанта.');
  layout(`<section class="shell section catalog-shell">
    ${heading}
    <div class="tools" id="catalog-filters">
      <div class="chips" role="group" aria-label="Категория">${[['','Все'],...categoryList].map(([key,label])=>
      `<button type="button" class="chip" data-category="${key}" aria-pressed="${key===category}">${label}</button>`).join('')}</div>
      <div class="input-tools"><label class="field">Поиск<input type="search" id="catalog-search" name="search" autocomplete="off" placeholder="Название или артикул" value="${canUsePlus()?safe((query.get('q')||'').slice(0,120)):''}"></label>
      <label class="field">Размер в наличии<select id="catalog-size">${options(sizeList.map(v=>[v,v||'Любой']),chosenSize)}</select></label>
      <label class="field">Сортировка<select id="catalog-sort">${options([['','По умолчанию'],['price','Сначала дешевле'],...(canUsePlus()?[['price-desc','Сначала дороже']]:[])],canUsePlus()?query.get('sort')||'':'')}</select></label>
      ${canUsePlus()?`<label class="catalog-available"><input type="checkbox" id="catalog-available"${query.get('available')==='1'?' checked':''}> Только в наличии</label>`:''}</div>
    </div>
    <p class="results-info" id="product-count" role="status"></p><div class="products" id="product-grid"></div>
    <div id="catalog-empty" class="panel-empty" hidden><p>По этим условиям ничего не нашлось.</p>
    ${canUsePlus()?'<button type="button" class="simple" id="catalog-reset">Сбросить фильтры</button>':'<p>Измените фильтр или запрос.</p>'}</div>
  </section>`,'Каталог');
  const stockFilter=by('catalog-available');
  function update(){
    const text=by('catalog-search').value.trim().toLowerCase();
    const size=by('catalog-size').value;
    const hits=catalog.filter(p=>(!category||p.category===category)
      &&(!(stockFilter?.checked||size)||p.variants.some(v=>v.stock>0&&(!size||v.size===size)))
      &&[p.name,p.sku,p.color].join(' ').toLowerCase().includes(text));
    if(by('catalog-sort').value==='price') hits.sort((a,b)=>a.price-b.price);
    if(by('catalog-sort').value==='price-desc') hits.sort((a,b)=>b.price-a.price);
    by('product-grid').innerHTML=hits.map(card).join('');
    by('product-count').textContent=quantity(hits.length,'модель','модели','моделей')+(session.demo?' · демонстрационные цены и остатки':'');
    by('catalog-empty').hidden=!!hits.length;
  }
  function syncFilters(){
    const url=new URL(location.href);
    if(category) url.searchParams.set('category',category);
    else url.searchParams.delete('category');
    if(stockFilter?.checked)url.searchParams.set('available','1');
    else if(stockFilter)url.searchParams.delete('available');
    if(canUsePlus()){
      const filters={size:by('catalog-size').value,q:by('catalog-search').value.trim().slice(0,120),sort:by('catalog-sort').value};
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
    stockFilter.checked=false;
    const all=root.querySelector('[data-category=""]');
    all.click();
    all.focus();
  });
  update();
  if(bodyFocus)requestAnimationFrame(()=>by('catalog-filters').scrollIntoView({behavior:'instant'}));
}

async function productPage() {
  const item=product(query.get('sku'));
  if(!item) return layout('<section class="shell section"><h1>Модель не найдена</h1><p><a class="simple" href="/catalog">Вернуться в каталог</a></p></section>','Карточка');
  event('view',item.sku);
  const variants=item.variants.filter(v=>v.stock>0);
  const canTryPhoto=!!sampleTones[item.sku]||session.features.try_on;
  const related=canUsePlus()?[...catalog.filter(other=>other.category===item.category),...catalog.filter(other=>other.category!==item.category)]
    .filter(other=>other.sku!==item.sku&&other.photo).slice(0,3):[];
  layout(`<section class="shell section">
    <nav class="route-links" aria-label="Путь до товара"><a href="/">Главная</a><a href="/catalog">Коллекция</a><span>${safe(item.sku)}</span></nav>
    <div class="detail"><figure class="detail-photo">${photo(item)}</figure>
      <div class="detail-copy"><p class="pretitle">${safe(item.category_label)} · ${safe(item.color)}</p><h1>${safe(item.name)}</h1>
        <p class="detail-price">${money.format(item.price)} сом ${item.demo?'<span class="quiet small">· пример цены</span>':''}</p>
        <p class="quiet">${safe(item.detail)}</p>
        <label class="field detail-size">Размер<select id="detail-size">${options([['','Уточнить у консультанта'],...variants.map(v=>[v.size,v.size])])}</select></label>
        <div class="detail-actions"><button class="button solid" type="button" id="detail-request">Собрать к примерке ↗</button>
        ${canUsePlus()&&item.photo?`<a class="button" href="${fittingUrl(item)}${canTryPhoto?'':'#fit-size'}">${canTryPhoto?'Онлайн-примерка':'Подобрать размер'}</a>`:''}</div>
        <div class="detail-secondary"><button id="favorite" class="simple" type="button" aria-pressed="false">Сохранить в гардероб</button>
        ${canUsePlus()?'<a class="simple" href="/stylist">Подобрать образ со стилистом <span aria-hidden="true">↗</span></a>':''}</div>
        <p class="inline-status" id="favorite-status" role="status"></p>
        ${item.source?`<a class="simple small" href="${safe(item.source)}" target="_blank" rel="noopener">Исходное фото KiP ↗</a>`:''}
      </div></div>
    ${related.length?`<section class="detail-related" aria-labelledby="related-title"><header class="section-head"><h2 id="related-title">Ещё из коллекции</h2><a class="simple" href="/catalog">Весь каталог <span aria-hidden="true">↗</span></a></header><div class="products">${related.map(card).join('')}</div></section>`:''}
    </section>`,item.name);
  by('detail-request').addEventListener('click',()=>openRequest(item,by('detail-size').value));
  const favor=by('favorite');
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

function fittingPage() {
  if(!catalog.length) return layout('<section class="shell section"><h1>Примерочная</h1><p>В магазине пока не добавили товары.</p></section>','Примерочная');
  const selectList=catalog.filter(p=>p.photo);
  if(!selectList.length) return layout('<section class="shell section"><h1>Примерочная</h1><p>Добавьте фотографии товаров, чтобы открыть примерочную.</p></section>','Примерочная');
  const preferred=selectList.find(p=>p.sku===query.get('sku'))||selectList.find(p=>p.sku==='KIP-GRAPHITE')||selectList[0];
  layout(`<section class="shell section fitting-page">
    <header class="page-head fitting-head"><div><p class="pretitle">KiP · Примерочная</p><h1>Примерочная</h1><p class="quiet">Сравните внешний вид на фото и отдельно подберите размер по меркам.</p></div></header>
    <div class="dressing">
      <div class="dressing-visual">
        <figure class="dressing-stage shown" id="dressing-stage" aria-label="Сравнение до и после">
          <img class="after" id="after-photo" src="/media/try-graphite.webp" alt="Пример образа после примерки">
          <img class="before" id="before-photo" src="/media/try-before.webp" alt="Исходный снимок демонстрационной модели">
          <span class="split-line" aria-hidden="true"></span><span class="compare-grip" aria-hidden="true"></span><span class="fit-label" id="before-label">До</span><span class="fit-label right" id="after-label">После</span>
        </figure>
        <label class="compare-control small" id="compare-visual">До / после<input type="range" id="split" min="0" max="100" value="50"></label>
        <p class="quiet small" id="photo-note">На экране демонстрационный пример на модели KiP.</p>
      </div>
      <div class="dressing-controls">
        <section class="procedure"><h2>Выберите вещь</h2>
          <label class="field">Модель<select id="fit-chooser">${options(selectList.map(p=>[p.sku,p.name]),preferred.sku)}</select></label></section>
        <section class="procedure"><h2>Примерка по фото</h2>
          ${session.features.try_on&&session.user?.role==='buyer'?`<form id="photo-form">
            <label class="field">Ваше фото в полный рост<input id="person-photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" required></label>
            <label class="consent"><input id="photo-consent" type="checkbox" required> Это моё фото. Согласен передать его сервису Pruna AI для обработки этой примерки.</label>
            <button type="submit" class="button solid">Создать превью</button><p class="quiet small">Одно превью на аккаунт каждые 7 дней.</p>
          </form>`:session.features.try_on?`<a class="button" href="/login?next=${param(location.pathname+location.search)}">Войти для примерки по фото</a>`:'<p class="quiet small">Пока доступна демонстрация. Размер можно подобрать по меркам.</p>'}
          <button type="button" class="simple" id="sample-photo">Показать пример на модели</button><p class="inline-status" id="photo-status" role="status"></p>
        </section>
        <section class="procedure" id="fit-size"><h2>Размер по меркам</h2>
          <form id="measure-form" class="flow">
            <div class="two"><label class="field" id="chest-field">Обхват груди, см<input name="chest" type="number" min="45" max="200" placeholder="Например, 100"></label>
            <label class="field" id="waist-field">Обхват талии, см<input name="waist" type="number" min="45" max="200" placeholder="Например, 84"></label>
            <label class="field">Посадка<select name="fit"><option value="regular">Обычная</option><option value="relaxed">Свободная</option></select></label></div>
            <button type="submit" class="button">Рассчитать по таблице</button>
          </form>
          <div class="fit-result" id="size-result" role="status" hidden></div>
          <button type="button" id="fit-request" class="button solid">Попросить собрать вещь к визиту ↗</button>
        </section>
      </div>
    </div>
  </section>`,'Примерочная');
  let recommended='';
  const chosen=()=>product(by('fit-chooser').value);
  function sample(track=false) {
    const item=chosen();
    const tone=sampleTones[item.sku];
    const stage=by('dressing-stage');
    stage.classList.toggle('shown',!!tone);
    stage.classList.remove('live');
    by('after-photo').src=tone?'/media/try-'+tone+'.webp':item.photo;
    by('after-photo').alt=tone?'Демонстрационный результат для '+item.name:item.name;
    by('before-photo').hidden=!tone;
    by('before-label').hidden=!tone;
    by('compare-visual').hidden=!tone;
    by('photo-note').textContent=tone?'На экране демонстрационный пример на модели KiP.':'Фото товара. Пример для этой вещи пока не подготовлен.';
    by('sample-photo').hidden=!tone;
    if(track&&tone) event('try',item.sku);
  }
  function refresh() {
    recommended='';
    by('size-result').hidden=true;
    const bottom=chosen().category==='trousers';
    by('chest-field').hidden=bottom;
    by('waist-field').hidden=!bottom;
    by('chest-field').querySelector('input').required=!bottom;
    by('waist-field').querySelector('input').required=bottom;
    status(by('photo-status'),'');
    sample();
  }
  by('fit-chooser').addEventListener('change',()=>{
    const url=new URL(location.href);
    url.searchParams.set('sku',chosen().sku);
    history.replaceState(null,'',url);
    refresh();
  });
  by('sample-photo').addEventListener('click',()=>sample(true));
  wireComparison(by('dressing-stage'),by('split'),'--split');
  const tool=by('photo-form');
  if(tool) tool.addEventListener('submit',e=>{
    e.preventDefault();
    const at=chosen().sku;
    busy(tool.querySelector('button'),by('photo-status'),'Готовим примерку…',async()=>{
      const photo=await encodeFile(by('person-photo').files[0],5*1024*1024);
      const generated=await api('/photo',{sku:at,photo,consent:by('photo-consent').checked});
      if(chosen().sku!==at) return;
      by('after-photo').src=generated.image;
      by('after-photo').alt='Примерка на вашем фото';
      by('dressing-stage').classList.add('shown','live');
      by('before-label').hidden=true;
      by('after-label').hidden=false;
      by('compare-visual').hidden=true;
      by('photo-note').textContent='Сгенерированное изображение. Подберите размер по таблице ниже.';
      status(by('photo-status'),'Примерка готова.');
    });
  });
  by('measure-form').addEventListener('submit',e=>{
    e.preventDefault();
    const output=by('size-result');
    output.hidden=false;
    const at=chosen().sku;
    busy(e.submitter,output,'Сверяем с таблицей…',async()=>{
      const result=await api('/size',{...Object.fromEntries(new FormData(e.target)),sku:at});
      if(chosen().sku!==at) return;
      recommended=result.size||'';
      status(output,(result.size?`Для примерки: ${result.size}. Свобода по замеру: ${result.allowance} см. `:'')+result.reason+(result.demo?' Таблица демонстрационная.':''));
    });
  });
  by('fit-request').addEventListener('click',()=>openRequest(chosen(),recommended));
  refresh();
  if(location.hash==='#fit-size')requestAnimationFrame(()=>by('fit-size').scrollIntoView({behavior:'instant'}));
}

function stylistPage() {
  const chosen=occasions.some(([key])=>key===query.get('occasion'))?query.get('occasion'):'casual';
  const portraits={casual:'mist',office:'heritage',event:'bordeaux'};
  const preview=key=>`<figure class="stylist-preview" data-occasion="${key}"><img src="/media/${portraits[key]}.webp" alt="Образ из коллекции KiP" width="484" height="640"><figcaption>${occasions.find(([occasion])=>occasion===key)[1]}</figcaption></figure>`;
  layout(`<section class="shell section stylist-page">
    <div class="stylist">
      <div class="stylist-panel"><header class="page-head"><p class="pretitle">Подборка KiP</p><h1>Стилист</h1><p class="quiet">Найдите вещи под ваш повод, размер и бюджет.</p></header>
      <form class="stylist-form flow" id="style-form">
        <label class="field">Куда собираетесь?<select name="occasion">${options(occasions,chosen)}</select></label>
        <label class="field">Бюджет, сом<input type="number" min="1" max="2000000" name="budget" value="22000" required></label>
        <label class="field">Размер<select name="size">${options(preferredSizes.map(s=>[s,s||'Любой']))}</select></label>
        <button type="submit" class="button solid">Подобрать вещи ↗</button>
        <p class="inline-status" id="style-status" role="status"></p>
      </form></div>
      <div id="style-answer" class="stylist-answer">${preview(chosen)}</div>
    </div>
  </section>`,'Стилист');
  const form=by('style-form');
  const params=()=>Object.fromEntries(new FormData(form));
  form.addEventListener('change',()=>{
    const {occasion}=params();
    by('style-answer').innerHTML=preview(occasion);
    status(by('style-status'),'');
    const url=new URL(location.href);
    url.searchParams.set('occasion',occasion);
    history.replaceState(null,'',url);
  });
  form.addEventListener('submit',e=>{
    e.preventDefault();
    busy(e.submitter,by('style-status'),'Подбираем вещи…',async()=>{
      const requested=params();
      const result=await api('/stylist',requested);
      const current=params();
      if(Object.keys(requested).some(key=>requested[key]!==current[key]))return;
      const total=result.items.reduce((sum,item)=>sum+item.price,0);
      by('style-answer').innerHTML=`<p class="pretitle">${result.mode==='ai'?'ИИ-подборка':'Подборка по параметрам'}</p>
      <h2>${result.items.length?'Для вашего повода':'Пока ничего не подобрали'}</h2>
        <p class="quiet">${safe(result.reason)}</p>
      ${total?`<p class="stylist-total">Всего ${money.format(total)} сом</p>`:''}
      ${result.items.length?`<button class="button solid" type="button" id="stylist-request">Собрать подборку к примерке <span aria-hidden="true">↗</span></button><div class="products">${result.items.map(card).join('')}</div>`:'<a class="simple" href="/catalog">Открыть весь каталог ↗</a>'}`;
      by('stylist-request')?.addEventListener('click',()=>openLook(result.items.map(item=>({sku:item.sku,size:requested.size||''}))));
      status(by('style-status'),result.mode==='ai'?'Подборка готова.': 'Подборка рассчитана по каталогу.');
    });
  });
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
    <div class="auth-pic" role="img" aria-label="Бордовая куртка из коллекции KiP"><div class="auth-note"><img src="/media/kip-logo-light.png" width="105" height="30" alt="KiP"></div></div>
    <div class="auth-pane"><div class="auth-form-box">
      <p class="pretitle">KiP · Бишкек</p><h1 id="auth-title">Ваш гардероб</h1><p class="quiet" id="auth-hint"></p>
      <div class="chips" role="group" aria-label="Кому нужен вход"><button class="chip" type="button" data-login="buyer">Покупателям</button><button class="chip" type="button" data-login="staff">Команде KiP</button></div>
      <form id="auth-form" class="flow">
        <label id="name-field" class="field" hidden>Имя<input name="name" autocomplete="name" maxlength="60"></label>
        <label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
        <label class="field">Пароль<input id="auth-password" type="password" name="password" autocomplete="current-password" minlength="10" maxlength="128" required></label>
        <button type="submit" id="auth-submit" class="button solid">Войти ↗</button>
      </form>
      <button type="button" id="auth-change" class="simple">Создать аккаунт</button>
      ${session.demo?`<div class="auth-demo"><p class="quiet">Локальное демо, пароль не нужен.</p><button class="button" id="demo-login" type="button">Войти в демо ↗</button></div>`:''}
      <p id="auth-status" class="inline-status" role="status"></p>
    </div></div></section>`,'Вход');
  function change(){
    document.querySelectorAll('[data-login]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.login===mode)));
    const staff=mode==='staff';
    by('auth-title').textContent=staff?'Кабинет KiP':register?'Создать гардероб':'Ваш гардероб';
    by('auth-hint').textContent=staff?'Товары, импорт поставок и журнал спроса.':'Избранные вещи и быстрый переход к примерке.';
    by('name-field').hidden=!register;
    by('name-field').querySelector('input').required=register;
    by('auth-password').autocomplete=register?'new-password':'current-password';
    by('auth-submit').textContent=register?'Создать аккаунт ↗':'Войти ↗';
    by('auth-change').hidden=staff;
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
async function accountPage() {
  if(!session.user) { location.replace('/login?next=/account');return;}
  if(session.user.role==='staff') {location.replace('/team');return;}
  const favorites=await api('/favorites');
  const saved=catalog.filter(item=>favorites.skus.includes(item.sku));
  layout(`<section class="shell section wardrobe-page">${headline('Ваш гардероб',saved.length?quantity(saved.length,'сохранённая вещь','сохранённые вещи','сохранённых вещей'):'',safe(session.user.name))}
    <div class="wardrobe-tools"><a href="/catalog" class="simple">Вернуться в коллекцию ↗</a><button type="button" data-logout class="simple">Выйти</button></div>
    ${saved.length?`<div class="products">${saved.map(card).join('')}</div>`:canUsePlus()?`<div class="wardrobe-empty"><div><h2>Соберите свой гардероб</h2><p>Откройте понравившуюся вещь и нажмите «Сохранить в гардероб».</p><a class="button solid" href="/catalog">Открыть коллекцию <span aria-hidden="true">↗</span></a></div><figure><img src="/media/cocoa.webp" alt="" width="484" height="640"></figure></div>`:'<p class="panel-empty">Пока пусто. Откройте вещь в каталоге и сохраните её здесь.</p>'}</section>`,'Гардероб');
}

function teamPage() {
  if(session.user?.role!=='staff'){location.replace('/login?mode=staff');return;}
  const menu=[['overview','Показатели'],['products','Товары'],['import','Импорт поставки']];
  const current=menu.some(([key])=>key===query.get('view'))?query.get('view'):'overview';
  const heading={overview:'Спрос в магазине',products:'Каталог магазина',import:'Импорт поставки'}[current];
  layout(`<section class="team-shell">
    <nav class="team-nav" aria-label="Кабинет магазина">
      <img src="/media/kip-logo-light.png" alt="KiP" width="91" height="26"><p>Управление магазином</p>
      ${menu.map(([key,label])=>`<a href="/team?view=${key}"${current===key?' aria-current="page"':''}>${label}</a>`).join('')}
      <a href="/catalog">Открыть витрину ↗</a><button type="button" class="simple" data-logout>Выйти</button>
    </nav>
    <div class="team-content">
      <header class="team-head"><div><p class="pretitle">${session.demo?'Кабинет KiP · локальное демо':'Кабинет KiP'}</p><h1>${heading}</h1>
        <p class="quiet">${({overview:'Карточки, примерки, заявки и покупки, подтверждённые командой.',products:'Редактирование цены, размеров и остатков по артикулу.',import:'Таблица → проверка строк → публикация.'})[current]}</p></div>
        ${current!=='import'?'<a class="button solid" href="/team?view=import">Импортировать поставку ↗</a>':''}
      </header>
      <div id="workspace"></div>
    </div>
  </section>`,heading);
  if(current==='overview') metrics();
  if(current==='products') manual();
  if(current==='import') intakePage();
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
     <div class="table-wrap"><table><thead><tr><th>Артикул / модель</th><th>Категория</th><th class="num">Цена</th><th>В наличии</th><th>Правка</th></tr></thead>
       <tbody id="admin-items"></tbody></table></div></section>
    <section class="team-panel admin-form" id="manual-panel" hidden><h2 id="manual-heading">Карточка товара</h2>
      <form id="manual-form" class="flow">
        <div class="two"><label class="field">Артикул<input name="sku" maxlength="40" required></label><label class="field">Название<input name="name" maxlength="100" required></label></div>
        <div class="two"><label class="field">Категория<select name="category">${options(categories)}</select></label><label class="field">Цвет<input name="color" maxlength="50" required></label></div>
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
    by('admin-items').innerHTML=catalog.map(item=>`<tr><td><strong>${safe(item.name)}</strong><br><span class="dim">${safe(item.sku)}</span></td><td>${safe(item.category_label)}</td>
      <td class="num">${money.format(item.price)} сом</td><td>${item.variants.map(v=>safe(v.size)+': '+v.stock).join(' · ')}</td><td><button class="edit-button" type="button" data-edit="${safe(item.sku)}">Изменить</button></td></tr>`).join('');
  }
  function variant(size) {
    const match=selectedItem?.variants.find(v=>v.size===size);
    for(const [name,value] of Object.entries({size:match?.size||'',stock:match?.stock??0,chest_cm:match?.chest??'',waist_cm:match?.waist??''})){
      form.elements[name].value=value;
    }
  }
  function edit(item){
    selectedItem=item;
    form.reset();
    by('manual-panel').hidden=false;
    status(by('manual-status'),'');
    by('manual-heading').textContent=item?item.name:'Новый товар';
    const fields={sku:item?.sku||'',name:item?.name||'',category:item?.category||'outer',color:item?.color||'',price:item?.price||'',description:item?.detail||''};
    for(const [name,value] of Object.entries(fields))form.elements[name].value=value;
    form.elements.sku.readOnly=!!item;
    selected.innerHTML=options([...(item?.variants||[]).map(v=>[v.size,v.size]),['','Новый размер']],item?.variants[0]?.size||'');
    variant(selected.value);
    by('manual-panel').scrollIntoView({block:'nearest'});
  }
  by('new-product').addEventListener('click',()=>edit(null));
  by('admin-items').addEventListener('click',e=>{const button=e.target.closest('[data-edit]');if(button)edit(product(button.dataset.edit));});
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

function intakePage(){
  const plus=canUsePlus();
  by('workspace').innerHTML=`<div class="admin-grid">
    <section class="team-panel">
      <h2>Файлы поставки</h2>
      <form id="intake-form" class="flow">
        <div class="two">
          <div class="drop"><label class="field">1. Таблица товаров<input id="intake-file" type="file" accept=".xlsx,.csv" required></label><p>XLSX или CSV · одна строка на размер · до 300 строк</p></div>
          <div class="drop"><label class="field">2. ZIP с фото, если нужны новые снимки<input id="intake-photos" type="file" accept=".zip"></label><p>В колонке image укажите название файла. Если фото называется как артикул, сайт подставит его сам.</p></div>
        </div>
        <div class="batch-actions"><button class="button solid" id="intake-check" type="submit">Проверить перед загрузкой ↗</button>
          <a class="simple" href="/api/team/template">Скачать шаблон XLSX</a>
          ${session.demo?'<button class="simple" type="button" id="intake-example">Проверить пример</button>':''}</div>
      </form>
      <p class="inline-status" id="intake-status" role="status"></p>
    </section>
    <section class="team-panel" id="draft-panel" hidden>
      <h2>Проверка черновика</h2><p id="draft-summary" class="quiet"></p>
      <div class="table-wrap" id="draft-rows"></div><div id="draft-errors"></div>
      <button id="publish-batch" class="button solid" type="button" hidden>Опубликовать в каталоге ↗</button>
      <p id="publish-status" class="inline-status" role="status"></p>
    </section>
  </div>`;
  let batch=null;
  let revision=0;
  let publishing=false;
  const form=by('intake-form');
  function invalidateDraft(){
    ++revision;
    batch=null;
    by('draft-panel').hidden=true;
    by('publish-batch').hidden=true;
  }
  function show(result){
    batch=result.batch;
    by('draft-panel').hidden=false;
    by('draft-summary').textContent=`${quantity(result.products,'товар','товара','товаров')} · ${quantity(result.rows.length,'строка','строки','строк')} без ошибок · ${quantity(result.errors.length,'ошибка','ошибки','ошибок')}`;
    by('draft-rows').innerHTML=result.rows.length?`<table><thead><tr><th>Строка</th><th>Товар</th><th>Размер</th><th class="num">Цена</th><th class="num">Остаток</th><th>Фото</th></tr></thead>
      <tbody>${result.rows.map(row=>`<tr><td>${row.line}</td><td>${safe(row.name)}<br><span class="dim">${safe(row.sku)}</span></td><td>${safe(row.size)}</td>
        <td class="num">${money.format(row.price)}</td><td class="num">${row.stock}</td><td>${safe(row.image||'—')}</td></tr>`).join('')}</tbody></table>`:'';
    by('draft-errors').innerHTML=result.errors.map(error=>`<p class="checkpoint">Строка ${error.line} · ${safe(error.message)}</p>`).join('');
    by('publish-batch').hidden=!batch;
    status(by('publish-status'),batch?'Проверьте данные, затем опубликуйте.':'Исправьте ошибки в файле и загрузите его снова.');
    status(by('intake-status'),'Таблица проверена.');
  }
  async function preview(button,input){
    if(publishing)return;
    invalidateDraft();
    const checked=revision;
    await busy(button,by('intake-status'),'Читаем файлы…',async()=>{
      try {
        const result=await api('/team/preview',await input());
        if(checked===revision)show(result);
      } catch(error) {
        if(checked===revision)throw error;
      }
    });
  }
  if(plus)form.addEventListener('change',()=>{
    if(!batch&&by('draft-panel').hidden&&revision===0)return;
    invalidateDraft();
    status(by('intake-status'),'Файлы изменились. Проверьте их перед публикацией.');
  });
  form.addEventListener('submit',e=>{
    e.preventDefault();
    preview(e.submitter,async()=>{
      const file=by('intake-file').files[0], photos=by('intake-photos').files[0];
      return {name:file.name,table:await encodeFile(file,6*1024*1024),photos:photos?await encodeFile(photos,14*1024*1024):null};
    });
  });
  by('intake-example')?.addEventListener('click',e=>preview(e.currentTarget,async()=>({example:true})));
  by('publish-batch').addEventListener('click',e=>{
    if(!batch) return;
    busy(e.currentTarget,by('publish-status'),'Публикуем…',async()=>{
      publishing=true;
      const controls=plus?[...form.querySelectorAll('button,input')].filter(control=>!control.disabled):[];
      controls.forEach(control=>control.disabled=true);
      try {
        const result=await api('/team/publish',{batch});
        batch=null;
        by('publish-batch').hidden=true;
        status(by('publish-status'),`Опубликовано товаров: ${result.published}. Они уже доступны в каталоге.`);
      } finally {
        publishing=false;
        controls.forEach(control=>control.disabled=false);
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
      <div><strong>${safe(item.name)}</strong><p class="quiet small">${safe(sku)}</p></div>
      <button type="button" class="simple" data-look-remove="${index}" aria-label="Убрать ${safe(item.name)}">Убрать</button>
      <label class="field">Размер<select id="${index===0?'request-size':'request-size-'+(index+1)}" data-look-size="${index}">${options([
        ['', 'Уточню у консультанта'],...sizes.map(value=>[value,value])
      ],size)}${stale?`<option value="${safe(size)}" selected disabled>${safe(size)} · недоступен</option>`:''}</select></label>
      ${stale?`<p class="quiet small">Размер ${safe(size)} закончился. Выберите другой.</p>`:''}
    </div>`;
  }).join(''):'<p class="quiet">Добавьте вещи из каталога, образа или примерочной.</p>';
  by('look-lines').querySelectorAll('[data-look-size]').forEach(select=>select.addEventListener('change',()=>{
    lookDraft[Number(select.dataset.lookSize)].size=select.value;
    saveLookDraft();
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
    by('send-whatsapp').href='https://wa.me/996705020099?text='+param(result.text);
    by('request-output').hidden=false;
    status(by('request-status'),'Проверьте сообщение и откройте WhatsApp.');
    if(plus&&by('request-dialog').open){
      by('send-whatsapp').focus({preventScroll:true});
      by('send-whatsapp').scrollIntoView({behavior:'instant',block:'nearest'});
    }
  });
});
by('send-whatsapp').addEventListener('click',()=>{
  if(!canUsePlus()||!preparedCode)return;
  const body=JSON.stringify({code:preparedCode});
  const payload=new Blob([body],{type:'application/json'});
  if(!navigator.sendBeacon?.('/api/request/whatsapp',payload)){
    fetch('/api/request/whatsapp',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:true}).catch(()=>{});
  }
});

function wiring(){
  document.querySelectorAll('[data-logout]').forEach(node=>node.addEventListener('click',async()=>{
    node.disabled=true;
    try {await api('/logout',{});location.assign('/');}
    catch {node.disabled=false;node.textContent='Повторить выход';}
  }));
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

async function boot(){
  const [auth,list]=await Promise.all([api('/session'),api('/catalog')]);
  session=auth;
  document.body.dataset.plan=session.plan;
  catalog=canUsePlus()&&path!=='/team'?list.products.filter(item=>categories.some(([key])=>key===item.category)):list.products;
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
  const pages={'/':home,'/catalog':catalogPage,'/product':productPage,'/fitting':fittingPage,'/stylist':stylistPage,
               '/login':loginPage,'/account':accountPage,'/team':teamPage};
  await pages[path]();
  wiring();
}
boot().catch(error=>layout(`<section class="shell section"><h1>Не удалось открыть KiP</h1><p class="quiet">${safe(error.message)}</p>
  <a class="simple" href="/">Попробовать снова</a></section>`,'KiP'));
