import {assess} from './sizing.js';

const cameraIcon='<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 6h4l2-3h6l2 3h4q1 0 1 2v11H2V8q0-2 1-2Z"/><circle cx="12" cy="12" r="4"/></svg>';
const ruler='<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M2 7h20v10H2zM6 7v5m4-5v3m4-3v5m4-5v3"/></svg>';
const cm=n=>n===null?'—':(n>0?'+':'')+n+' см';
const maxImage=5*1024*1024;

export async function mountFitting(ctx){
  const {catalog,session,layout,by,safe,money,icon,productUrl,sampleTones,openLook,api,wireComparison,encodeFile}=ctx;
  const css=document.createElement('link');
  css.rel='stylesheet';css.href=new URL('fitting.css',import.meta.url).href;
  await new Promise((resolve,reject)=>{
    css.onload=resolve;css.onerror=()=>reject(new Error('Не удалось загрузить примерочную.'));
    document.head.append(css);
  });
  const products=catalog.filter(p=>p.photo);
  if(!products.length)return layout('<section class="shell section"><h1>Примерочная</h1><p>Скоро здесь появятся вещи с фотографиями.</p></section>','Примерочная');
  const query=new URLSearchParams(location.search);
  const get=sku=>products.find(p=>p.sku===sku);
  const has=(item,size)=>item.variants.some(v=>v.size===size&&v.stock>0);
  let selected=[get(query.get('sku'))||get('KIP-GRAPHITE')||products[0]];
  const partner=get(query.get('with'));
  if(partner&&partner.category!==selected[0].category&&![partner,selected[0]].some(p=>p.category==='outfit'))selected.push(partner);
  const sizes=new Map();
  selected.forEach((item,i)=>{
    const size=query.get(i?'size2':'size');
    if(has(item,size))sizes.set(item.sku,size);
  });
  const live=session.features.try_on&&session.user?.role==='buyer';
  const cache=new Map();
  let body=null,personal=null,showMine=false,busy=false,version=0,stream=null;
  const signature=()=>selected.map(item=>item.sku).sort().join(',');
  const note=(text,error=false)=>{
    by('room-status').textContent=text;
    by('room-status').dataset.error=String(error);
  };
  const shot=(item)=>`<img src="${safe(item.photo)}" alt="${safe(item.name)}" loading="lazy">`;
  const price=p=>money.format(p.price)+' сом';
  layout(`<section class="room">
    <section class="mirror" aria-label="Фотография для примерки">
      <div class="mirror-display" id="mirror-view">
        <div class="mirror-canvas" id="dressing-stage">
          <img id="before-photo" alt="До примерки" draggable="false">
          <img id="after-photo" alt="После примерки" draggable="false">
          <img hidden id="second-photo" alt="">
          <div id="divider"><span aria-hidden="true">‹ &nbsp; ›</span></div>
        </div>
        <div id="mirror-kind"></div>
        <label class="mirror-range" id="compare-visual"><span>До</span><input type="range" id="split" min="0" max="100" value="44" aria-label="Сравнение до и после"><span>После</span></label>
        <div class="mirror-loading" hidden id="mirror-loading" role="status">Создаём примерку…</div>
      </div>
      <div class="mirror-tools" id="mirror-tools" hidden>
        <button class="simple" id="switch-view">Показать пример</button>
        <a class="simple" id="save-image" download="KiP.jpg" hidden>Скачать результат ↓</a>
        <button class="simple" id="clear-photo">Удалить фото</button>
      </div>
    </section>
    <div class="room-controls">
      <div class="room-header"><h1>Примерочная</h1><a class="simple" href="/stylist">Стилист ↗</a></div>
      <div class="photo-entry" id="drop-photo">
        <div><strong id="upload-title">Ваше фото</strong><p id="upload-hint">В полный рост, лицом к камере. Руки вдоль тела.</p></div>
        <div class="room-upload">
          <button type="button" id="pick-photo">${icon('upload')}<span>Загрузить фото</span></button>
          <button type="button" id="take-photo">${cameraIcon} Камера</button>
        </div>
        <input hidden id="person-photo" type="file" accept="image/jpeg,image/png,image/webp">
        <input hidden id="capture-file" type="file" accept="image/*" capture="user">
        <p class="room-info" id="privacy"></p>
      </div>
      <p id="room-status" role="status"></p>
      <div class="room-heading"><h2>Выберите вещь</h2><button type="button" class="simple" id="all-pieces">Все вещи (${products.length}) ↗</button></div>
      <div class="garment-strip" id="garment-strip" role="group" aria-label="Вещи">
        ${products.map(item=>`<button type="button" data-piece="${safe(item.sku)}" title="${safe(item.name)}">${shot(item)}</button>`).join('')}
      </div>
      <div id="chosen-garments"></div>
      <button class="simple" type="button" id="combine">+ Добавить вторую вещь</button>
      <button class="measure-link" id="fit-size" type="button">${ruler} <span>Подобрать размер по меркам</span> <span>↗</span></button>
      <div id="size-result" aria-live="polite"></div>
      <div id="generate-panel" hidden>
        <label class="room-consent"><input type="checkbox" id="photo-consent">Это моё фото. Разрешаю передать его и фото вещей в Pruna AI для этой примерки.</label>
        <a class="simple small" href="/privacy">Как мы обрабатываем данные</a>
        <button type="button" class="button solid" id="generate-photo">Примерить на моём фото</button>
        <p class="room-info">Одна попытка в 7 дней. Изображение показывает сочетание вещей. Посадку оцениваем отдельно по меркам.</p>
      </div>
      <div class="room-book"><button type="button" class="button solid" id="fit-request">Примерить в магазине <span>↗</span></button></div>
      <p class="room-info" id="room-foot">Консультант подтвердит наличие и время в WhatsApp.</p>
    </div>
    <dialog id="piece-dialog" class="drawer" aria-label="Выбор вещи">
      <div class="dialog-top"><h2>Каталог</h2><button type="button" class="icon-button" aria-label="Закрыть" data-close>×</button></div>
      <input id="piece-query" type="search" placeholder="Название или цвет" aria-label="Найти вещь">
      <div id="piece-options"></div>
    </dialog>
    <dialog id="measure-dialog" class="drawer" aria-label="Подбор размера">
      <div class="dialog-top"><h2>Мои мерки</h2><button type="button" class="icon-button" aria-label="Закрыть" data-close>×</button></div>
      <p class="room-info">Измерьте тело сантиметровой лентой без натяжения. Мерки остаются в этой вкладке.</p>
      <form id="measure-form" class="flow">
        <div class="measure-fields">
          <label class="field">Рост, см<input type="number" name="height" min="100" max="240" inputmode="numeric" placeholder="178"></label>
          <label class="field">Грудь, см<input type="number" name="chest" min="45" max="200" inputmode="decimal" step="0.1" placeholder="100"></label>
          <label class="field">Талия, см<input type="number" name="waist" min="45" max="200" inputmode="decimal" step="0.1" placeholder="84"></label>
        </div>
        <label class="field">Посадка<select name="fit"><option value="regular">Обычная</option><option value="relaxed">Свободная</option></select></label>
        <button class="button solid" type="submit">Сравнить размеры ↗</button>
      </form>
      <div id="measure-results" aria-live="polite"></div>
      <button class="button solid" type="button" hidden id="use-measures">Применить</button>
    </dialog>
    <dialog id="camera-dialog" aria-label="Камера">
      <div class="dialog-top"><h2>Камера</h2><button type="button" class="icon-button" aria-label="Закрыть" data-close>×</button></div>
      <video muted playsinline autoplay id="camera-feed"></video>
      <button class="button solid" type="button" id="do-capture" disabled>Сделать снимок</button>
    </dialog>
  </section>`,'Примерочная');
  const stage=by('dressing-stage'),measure=by('measure-dialog'),camera=by('camera-dialog'),picker=by('piece-dialog');
  for(const dialog of [measure,camera,picker]){
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('click',e=>{if(e.target===dialog&&e.clientX<dialog.getBoundingClientRect().left)dialog.close();});
  }
  wireComparison(stage,by('split'),'--split');
  function renderPhoto(){
    const item=selected[0],tone=selected.length===1&&sampleTones[item.sku];
    const mine=showMine&&personal;
    const generated=mine&&cache.get(signature());
    const compare=!!(mine?generated:tone);
    by('before-photo').hidden=by('compare-visual').hidden=by('divider').hidden=!compare;
    stage.classList.toggle('comparing',compare);
    stage.classList.toggle('reference',!mine&&!tone);
    if(compare)by('before-photo').src=mine?personal:'/media/try-before.webp';
    else by('before-photo').removeAttribute('src');
    by('after-photo').src=mine?generated||personal:tone?'/media/try-'+tone+'.webp':item.photo;
    by('after-photo').alt=mine?(generated?'Ваша виртуальная примерка':'Исходное фото'):tone?'Пример на модели KiP':item.name;
    const pair=selected.length===2&&!mine;
    by('second-photo').hidden=!pair;
    if(pair){
      by('second-photo').src=selected[1].photo;
      by('second-photo').alt=selected[1].name;
    }else by('second-photo').removeAttribute('src');
    by('mirror-kind').textContent=mine?(generated?'Виртуальная примерка':'Ваше фото · до примерки'):tone?'Пример на модели KiP':pair?'Вещи из образа':'Фото товара';
    by('mirror-tools').hidden=!personal;
    by('switch-view').textContent=mine?(tone?'Пример на модели':'Фото товара'):cache.has(signature())?'Моя примерка':'Моё фото';
    by('save-image').hidden=!generated;
    if(generated)by('save-image').href=generated;else by('save-image').removeAttribute('href');
    by('generate-panel').hidden=!live||!personal||!!cache.has(signature());
    by('pick-photo').querySelector('span').textContent=personal?'Заменить фото':'Загрузить фото';
    by('upload-title').textContent=personal?'Фото загружено':'Ваше фото';
    by('upload-hint').textContent=personal?'Выбирайте другие вещи без повторной загрузки.':'В полный рост, лицом к камере. Руки вдоль тела.';
    by('privacy').textContent=generated?'Снимок и результат доступны до ухода со страницы.':!session.features.try_on?
      (personal?'Фото осталось на устройстве. ИИ-примерка в этом демо выключена. Размер можно проверить по меркам.':'Можно загрузить своё фото и подобрать размер. Генерация на фото в демо отключена.'):
      (live?'Фото останется на устройстве до вашего согласия на обработку.':'Для ИИ-примерки войдите в аккаунт покупателя перед загрузкой фото.');
    if(session.features.try_on&&!live){
      const link=document.createElement('a');link.href='/login?next='+encodeURIComponent(location.pathname+location.search);
      link.textContent=' Войти ↗';link.className='simple';by('privacy').append(link);
    }
  }
  function renderFit(){
    const lines=selected.map(item=>{
      const data=body&&assess(item,body);
      const size=sizes.get(item.sku);
      if(!data)return '';
      const row=data.rows.find(row=>row.size===size);
      const missing=!body[data.required];
      return `<p><strong>${safe(item.name)}</strong> · ${missing?'Укажите '+(data.required==='waist'?'обхват талии':'обхват груди'):row?
      `${safe(size)} — ${row.label}. ${row.chest!==null?'Грудь '+cm(row.chest)+'. ':''}${row.waist!==null?'Талия '+cm(row.waist)+'.':''}`:
      data.best?'Рекомендуем '+safe(data.best.size):'Нужна консультация по размеру'} </p>`;
    });
    by('size-result').innerHTML=lines.join('');
    by('fit-size').querySelector('span').textContent=body?'Сравнить размеры и изменить мерки':'Подобрать размер по меркам';
  }
  function sync(){
    const url=new URL(location.href);
    for(const name of ['sku','with','size','size2'])url.searchParams.delete(name);
    selected.forEach((item,i)=>{
      url.searchParams.set(i?'with':'sku',item.sku);
      if(sizes.get(item.sku))url.searchParams.set(i?'size2':'size',sizes.get(item.sku));
    });
    history.replaceState(null,'',url);
    by('chosen-garments').querySelectorAll('button[data-size]').forEach(btn=>{
      btn.setAttribute('aria-pressed',String(sizes.get(btn.dataset.sku)===btn.dataset.size));
    });
    renderFit();
  }
  function renderSelection(){
    const group=selected.length>1;
    by('combine').hidden=group||!products.some(canCombine);
    by('garment-strip').querySelectorAll('[data-piece]').forEach(btn=>btn.setAttribute('aria-pressed',String(selected.some(p=>p.sku===btn.dataset.piece))));
    by('chosen-garments').innerHTML=selected.map((p,i)=>`<section class="room-item">
      <div><a href="${productUrl(p)}">${safe(p.name)} ↗</a><span>${price(p)}</span>
      ${group?`<button data-remove="${i}" aria-label="Убрать ${safe(p.name)}">×</button>`:''}</div>
      <div class="room-sizes" role="group" aria-label="Размер для ${safe(p.name)}">${p.variants.map(v=>`<button data-sku="${safe(p.sku)}" data-size="${safe(v.size)}" ${v.stock?'':'disabled'}>${safe(v.size)}</button>`).join('')}</div>
    </section>`).join('');
    if(body)for(const p of selected){
      const best=assess(p,body).best;
      if(!sizes.has(p.sku)&&best)sizes.set(p.sku,best.size);
    }
    by('photo-consent').checked=false;
    by('fit-request').disabled=selected.some(item=>!item.variants.some(v=>v.stock));
    by('room-foot').textContent=by('fit-request').disabled?'Нет в наличии. Выберите другую вещь.':'Консультант подтвердит наличие и время в WhatsApp.';
    sync();renderPhoto();
    const strip=by('garment-strip'),active=strip.querySelector('[aria-pressed=true]');
    if(active)strip.scrollLeft=Math.max(0,active.offsetLeft-strip.clientWidth/2+active.offsetWidth/2);
  }
  function choose(item){
    if(busy||!item)return;
    selected=[item];showMine=!!personal;note('');renderSelection();
  }
  by('garment-strip').onclick=e=>choose(get(e.target.closest('[data-piece]')?.dataset.piece));
  by('chosen-garments').onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn||busy)return;
    if(btn.hasAttribute('data-remove')){selected.splice(Number(btn.dataset.remove),1);renderSelection();return;}
    const {sku,size}=btn.dataset;
    if(sizes.get(sku)===size)sizes.delete(sku);else sizes.set(sku,size);
    sync();
  };
  let adding=false;
  function canCombine(p){
    return selected.length===1&&p.category!==selected[0].category&&
      ![p,selected[0]].some(item=>item.category==='outfit')&&p.variants.some(v=>v.stock>0);
  }
  function showOptions(){
    const q=by('piece-query').value.trim().toLowerCase();
    by('piece-options').innerHTML=products.filter(p=>(!adding||canCombine(p))&&[p.sku,p.name,p.color].join(' ').toLowerCase().includes(q)).map(p=>
      `<button data-piece="${safe(p.sku)}">${shot(p)}<span>${safe(p.name)}<small>${safe(p.color)} · ${price(p)}</small></span>↗</button>`).join('')||'<p>Попробуйте другое название или цвет.</p>';
  }
  function browse(add){
    if(busy)return;
    adding=add;
    picker.querySelector('h2').textContent=add?'Вторая вещь':'Каталог';
    by('piece-query').value='';
    showOptions();picker.showModal();
  }
  by('all-pieces').onclick=()=>browse(false);
  by('combine').onclick=()=>browse(true);
  by('piece-query').oninput=showOptions;
  by('piece-options').onclick=e=>{
    const btn=e.target.closest('[data-piece]');if(!btn||busy)return;
    const item=get(btn.dataset.piece);
    if(adding&&canCombine(item)){
      selected.push(item);showMine=!!personal;note('');renderSelection();
    }else choose(item);
    picker.close();
  };
  by('fit-request').onclick=()=>openLook(selected.map(p=>({sku:p.sku,size:sizes.get(p.sku)||''})));


  const form=by('measure-form');
  let pending;
  function displayMeasures(draft){
    pending=draft;
    by('measure-results').innerHTML=selected.map(p=>{
      const {best,rows,required}=assess(p,draft);
      const missing=!draft[required],label=required==='chest'?'груди':'талии';
      return `<section><h3>${safe(p.name)}</h3>
        <p>${missing?'Добавьте обхват '+label:best?`Рекомендуем <strong>${safe(best.size)}</strong>`:'По меркам нет уверенного совпадения. Уточните размер у консультанта.'}</p>
        <table><thead><tr><th>Размер</th>${draft.chest&&required==='chest'?'<th>Грудь</th>':''}${draft.waist?'<th>Талия</th>':''}<th>Посадка</th></tr></thead>
        <tbody>${rows.map(row=>`<tr class="${row===best?'recommended':''}"><td>${safe(row.size)}</td>
          ${draft.chest&&required==='chest'?`<td>${cm(row.chest)}</td>`:''}${draft.waist?`<td>${cm(row.waist)}</td>`:''}
          <td>${row.available?row.label:'Нет в наличии'}</td></tr>`).join('')}</tbody></table></section>`;
    }).join('')+`<p class="room-info">Показана разница между обхватом изделия и тела. Прочерк означает, что замера нет. ${draft.height?'При росте '+draft.height+' см длину лучше проверить в магазине. В каталоге нет данных по длине. ':''}${session.demo||selected.some(p=>p.demo)?'Мерки изделий в демо примерные.':''}</p>`;
    by('use-measures').hidden=false;
    by('use-measures').textContent=selected.some(p=>assess(p,draft).best)?'Выбрать рекомендованный размер':'Применить мерки';
  }
  function openMeasures(){
    if(busy)return;
    form.reset();
    if(body)for(const [key,v] of Object.entries(body))form.elements[key].value=v||'';
    form.elements.chest.required=selected.some(p=>p.category!=='trousers');
    form.elements.waist.required=selected.some(p=>p.category==='trousers');
    for(const key of ['chest','waist']){
      const el=form.elements[key];
      el.parentElement.firstChild.textContent=(key==='chest'?'Грудь':'Талия')+', см'+(el.required?' *':'');
    }
    by('measure-results').replaceChildren();
    by('use-measures').hidden=true;
    if(body)displayMeasures(body);
    measure.showModal();
    measure.scrollTop=0;
  }
  by('fit-size').onclick=openMeasures;
  measure.onclose=()=>{
    if(location.hash==='#fit-size')history.replaceState(null,'',location.pathname+location.search);
  };
  form.oninput=()=>{by('measure-results').replaceChildren();by('use-measures').hidden=true;};
  form.onsubmit=e=>{
    e.preventDefault();
    const {height,chest,waist,fit}=form.elements;
    displayMeasures({height:Number(height.value),chest:Number(chest.value),waist:Number(waist.value),fit:fit.value});
    by('use-measures').scrollIntoView({block:'nearest',behavior:'instant'});
  };
  by('use-measures').onclick=()=>{
    body=pending;
    for(const item of selected){
      const {best}=assess(item,body);
      if(best)sizes.set(item.sku,best.size);else sizes.delete(item.sku);
    }
    measure.close();sync();
  };

  async function resize(source,w,h){
    const scale=Math.min(1,1600/Math.max(w,h));
    const canvas=document.createElement('canvas');
    canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
    const c=canvas.getContext('2d');
    c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);
    c.drawImage(source,0,0,canvas.width,canvas.height);
    return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('Не удалось считать фото.')),'image/jpeg',.92));
  }
  async function loadPhoto(file){
    if(!file||busy)return;
    const run=++version;
    note('Открываем фото…');
    try{
      if(!['image/jpeg','image/png','image/webp'].includes(file.type)||!file.size||file.size>20*1024*1024)
        throw new Error('Выберите JPG, PNG или WebP до 20 МБ.');
      const bitmap=await createImageBitmap(file).catch(()=>{throw new Error('Не удалось открыть фото. Попробуйте другой снимок.');});
      let blob;
      try{blob=await resize(bitmap,bitmap.width,bitmap.height);}finally{bitmap.close();}
      const encoded=await encodeFile(blob,maxImage);
      if(run!==version)return;
      personal='data:image/jpeg;base64,'+encoded;cache.clear();showMine=true;
      by('photo-consent').checked=false;
      note('');renderPhoto();
      by('mirror-view').scrollIntoView({behavior:'instant',block:'start'});
    }catch(error){if(run===version)note(error.message,true);}
  }
  for(const id of ['person-photo','capture-file'])by(id).onchange=e=>{
    const file=e.target.files[0];e.target.value='';loadPhoto(file);
  };
  by('pick-photo').onclick=()=>by('person-photo').click();
  const zone=by('drop-photo');
  zone.ondragover=e=>{e.preventDefault();zone.classList.add('over');};
  zone.ondragleave=()=>zone.classList.remove('over');
  zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');loadPhoto(e.dataTransfer.files[0]);};
  function stopCamera(){
    stream?.getTracks().forEach(track=>track.stop());stream=null;
    by('camera-feed').srcObject=null;
  }
  camera.onclose=stopCamera;
  by('take-photo').onclick=async()=>{
    if(busy)return;
    if(!navigator.mediaDevices?.getUserMedia||matchMedia('(pointer:coarse)').matches){by('capture-file').click();return;}
    const video=by('camera-feed');
    by('do-capture').disabled=true;
    camera.showModal();
    try{
      const media=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:1280},height:{ideal:1920}}});
      if(!camera.open){media.getTracks().forEach(t=>t.stop());return;}
      stream=media;
      video.srcObject=media;
      await video.play();
      by('do-capture').disabled=false;
    }catch{camera.close();note('Камера недоступна. Разрешите доступ в браузере или загрузите готовое фото.',true);}
  };
  by('do-capture').onclick=async()=>{
    const video=by('camera-feed');
    try{
      const snap=await resize(video,video.videoWidth,video.videoHeight);
      camera.close();loadPhoto(snap);
    }catch{camera.close();note('Не удалось сделать снимок. Загрузите готовое фото.',true);}
  };
  by('switch-view').onclick=()=>{showMine=!showMine;renderPhoto();};
  function clearPhoto(){
    version++;personal=null;cache.clear();showMine=false;
    by('photo-consent').checked=false;
    note('');renderPhoto();
  }
  by('clear-photo').onclick=clearPhoto;
  addEventListener('pagehide',()=>{stopCamera();if(camera.open)camera.close();clearPhoto();});
  by('generate-photo').onclick=async()=>{
    if(!live||!personal||busy||cache.has(signature()))return;
    if(!by('photo-consent').checked){by('photo-consent').focus();note('Подтвердите согласие на обработку фото.',true);return;}
    if(selected.some(p=>!p.variants.some(v=>v.stock))){note('Выберите модель в наличии.',true);return;}
    const id=signature(),revision=version;
    busy=true;
    by('mirror-loading').hidden=false;
    by('generate-photo').disabled=by('pick-photo').disabled=by('take-photo').disabled=true;
    note('Готовим примерку. Оставьте вкладку открытой.');
    try{
      const payload={items:selected.map(p=>({sku:p.sku,size:sizes.get(p.sku)||''})),consent:true,photo:personal.split(',')[1]};
      const result=await api('/photo',payload);
      if(version!==revision)return;
      if(!/^data:image\/jpeg;base64,/.test(result.image))throw new Error('Не удалось отобразить результат.');
      cache.set(id,result.image);showMine=true;renderPhoto();
      note('Готово. Передвигайте разделитель, чтобы сравнить фотографии. Размер проверяйте по меркам.');
      by('mirror-view').scrollIntoView({behavior:'instant',block:'start'});
    }catch(error){if(revision===version)note(error.message,true);}
    finally{
      busy=false;by('mirror-loading').hidden=true;
      by('generate-photo').disabled=by('pick-photo').disabled=by('take-photo').disabled=false;
    }
  };
  renderSelection();
  if(location.hash==='#fit-size')openMeasures();
}
