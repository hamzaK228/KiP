import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {rankLooks,shortlist,alternatives,occasions,styles,describe} from '../public/outfits.js';

const catalog=JSON.parse(readFileSync(new URL('../data/catalog.json',import.meta.url)));
const prefs={occasion:'casual',style:'smart',size:'M',budget:22000,colors:[]};
test('recommendations respect inventory, total cost and unique combinations',()=>{
  for(const [occasion] of occasions)for(const [style] of styles){
    for(const size of ['','S','M','L','XL','XXL'])for(const budget of [2500,6000,15000,22000,45000]){
      const picks=shortlist(rankLooks(catalog,{...prefs,occasion,style,size,budget}));
      assert.ok(picks.length<=3);
      assert.equal(new Set(picks.map(l=>l.id)).size,picks.length);
      for(const look of picks){
        assert.equal(look.total,look.items.reduce((sum,p)=>sum+p.price,0));
        assert.ok(look.total<=budget);
        assert.ok(look.items.every(p=>p.variants.some(v=>v.stock>0&&(!size||v.size===size))));
        assert.ok(look.items.length===1||look.items.every(p=>p.category!=='outfit'));
        assert.ok(describe(look.items)&&!describe(look.items).includes('undefined'));
      }
    }
  }
});
test('swapping a shirt preserves the jacket and never exceeds the budget',()=>{
  const choices=rankLooks(catalog,prefs);
  const first=choices.find(l=>l.id==='KIP-BORDEAUX,KIP-STONE');
  const swaps=alternatives(choices,first,'KIP-STONE');
  assert.ok(swaps.some(next=>next.id==='KIP-BORDEAUX,KIP-PASTELS'));
  assert.ok(swaps.every(l=>l.id!==first.id&&l.id.includes('KIP-BORDEAUX')&&l.total<=prefs.budget));
  for(const action of ['formal','colors','cheaper']){
    const variants=alternatives(choices,first,action);
    assert.ok(variants.length>0);
    for(const next of variants){
      assert.ok(next.complete);
      if(action==='formal')assert.ok(next.formal>first.formal);
      if(action==='colors')assert.notEqual(next.palette,first.palette);
      if(action==='cheaper')assert.ok(next.total<first.total);
    }
  }
});
test('preferences affect ranking and a single shirt is not a complete look',()=>{
  const pick=opts=>shortlist(rankLooks(catalog,{...prefs,...opts}))[0];
  assert.notEqual(pick({occasion:'office'}).id,pick({occasion:'event'}).id);
  assert.notEqual(pick({colors:['cool']}).id,pick({colors:['accent']}).id);
  assert.notEqual(pick({style:'classic'}).id,pick({style:'relaxed'}).id);
  assert.equal(pick({budget:6000}).complete,false);
  assert.equal(pick({budget:1000}),undefined);
  assert.deepEqual(rankLooks([],prefs),[]);
});

import {parseBrief} from '../public/outfits.js';
import {assess} from '../public/sizing.js';

test('Russian briefs honor explicit limits, sizes, occasion and item',()=>{
  const event={occasion:'event',budget:20000,size:'M'};
  for(const prompt of ['Мне нужна одежда на свадьбу, бюджет 20 000 сом, размер M','Свадьба до 20к, размер М','на свадьбу 20 тыс м']){
    assert.deepEqual(parseBrief(prompt),event);
  }
  assert.deepEqual(parseBrief('В офис с рубашкой, до 15 000, размер XL'),{occasion:'office',category:'shirt',budget:15000,size:'XL'});
  assert.deepEqual(parseBrief('Брюки 10 500 сом, размер 48'),{category:'trousers',budget:10500,size:'48'});
  assert.deepEqual(parseBrief('xyz'),{});
  const list=shortlist(rankLooks(catalog,{...prefs,...event}));
  assert.equal(list[0].id,'KIP-TOBACCO');
  assert.ok(list.every(l=>l.total<=20000));
});
test('garment ease and inventory are checked separately from the photo',()=>{
  const jacket=catalog.find(p=>p.sku==='KIP-GRAPHITE');
  const fit=assess(jacket,{chest:100,waist:84});
  assert.equal(fit.best.size,'M');
  assert.equal(fit.best.chest,10);
  assert.equal(fit.rows.find(row=>row.size==='L').available,false);
  assert.equal(assess(jacket,{chest:107,waist:84}).best.size,'XL');
  assert.equal(assess(jacket,{chest:100,waist:114}).best,undefined);
  assert.equal(assess(jacket,{height:175}).best,undefined);
  const pants={category:'trousers',variants:[{size:'48',stock:1,waist:88},{size:'50',stock:1,waist:90}]};
  assert.equal(assess(pants,{waist:84}).best.size,'48');
  assert.equal(assess(pants,{waist:84,fit:'relaxed'}).best.size,'50');
  assert.equal(assess(pants,{chest:88}).best,undefined);
});
