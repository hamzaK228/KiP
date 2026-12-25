// Allowance is the difference between garment and body circumferences, in cm.
// These are fitting guidelines, not a prediction of cloth drape.
export function assess(item,body){
  const bottom=item.category==='trousers';
  const required=bottom?'waist':'chest';
  const relaxed=body.fit==='relaxed';
  const target=bottom?(relaxed?6:4):(relaxed?13:9);
  const [low,high]=bottom?[2,8]:[5,16];
  const rows=item.variants.map(v=>{
    const diff=key=>body[key]>0&&v[key]>0?Math.round((v[key]-body[key])*10)/10:null;
    const chest=bottom?null:diff('chest'),waist=diff('waist');
    const delta=bottom?waist:chest;
    const tight=delta!==null&&delta<low||!bottom&&waist!==null&&waist<2;
    let label='Нет замера';
    if(tight)label='Может быть тесно';
    else if(delta!==null)label=delta>high?'Очень свободно':delta>=target+2?'Свободно':'В пределах нормы';
    const score=v.stock>0&&!tight&&delta!==null&&delta<=high?Math.abs(delta-target):Infinity;
    return {size:v.size,available:v.stock>0,chest,waist,label,score};
  });
  const best=rows.filter(row=>Number.isFinite(row.score)).sort((a,b)=>a.score-b.score)[0];
  return {rows,best,required};
}
