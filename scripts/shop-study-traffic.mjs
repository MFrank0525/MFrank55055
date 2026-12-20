import {channels} from "../dist/src/autolist/shop-study-rules.js";

// Capture a table and its own header in one DOM read. Some fixed-header tables
// have separate THEAD/TBODY elements. Use only a unique header in that container.
export async function trafficTables(page){
  return page.locator("tr:visible").evaluateAll(nodes=>{
    const tables=new Map();
    for(const row of nodes){
      const table=row.closest("table"),cells=[...row.cells];
      const match=cells[0]?.querySelector('[class*="indent-level-"]')?.className.match(/indent-level-(\d+)/);
      if(!table||!match)continue;
      if(!tables.has(table)){
        const container=table.closest('[class*="-table-container"]');
        const heads=table.tHead?[table.tHead]:[...container?.querySelectorAll("thead")??[]];
        const header=heads.length===1&&heads[0].rows.length===1?[...heads[0].rows[0].cells]:[];
        tables.set(table,{headers:header.every(c=>c.colSpan===1&&c.rowSpan===1)?header.map(c=>c.innerText):[],rows:[]});
      }
      const item=tables.get(table);
      if(cells.some(c=>c.colSpan!==1||c.rowSpan!==1))item.headers=[];
      item.rows.push({depth:Number(match[1]),cells:cells.map(c=>c.innerText.trim())});
    }
    return [...tables.values()];
  });
}

function metric(raw){
  const value=raw?.split("\n")[0].trim();
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value))return null;
  const num=Number(value.replaceAll(",",""));
  return Number.isSafeInteger(num)?num:null;
}

function cardRows(tables){
  const cards=tables.filter(t=>t.rows.some(r=>r.depth===0&&r.cells[0]==="商品卡总体"));
  if(cards.length!==1)return [];
  const [{headers,rows}]=cards;
  if(rows.filter(r=>r.depth===0&&r.cells[0]==="商品卡总体").length!==1||
    rows.some(r=>r.cells.length!==headers.length))return [];
  const labels=headers.map(h=>h.replace(/\s+/g,""));
  const unique=name=>labels.indexOf(name)===labels.lastIndexOf(name)?labels.indexOf(name):-1;
  const clicks=unique("商品点击次数"),orders=unique("商品成交订单数");
  if(orders<1)return [];
  const data=rows.map(({depth,cells})=>[cells[0],depth,null,clicks>0?metric(cells[clicks]):null,metric(cells[orders])]);
  return data.find(r=>r[1]===0&&r[0]==="商品卡总体")[4]===null?[]:data;
}

export function trafficMetrics(timed,bySource,cardOrders,natural){
  const sources=cardRows(bySource);
  if(!sources.length)return null;
  if(sources.some(r=>r[0].includes("投放时段")))throw Error("flow tab unchanged");
  const data=channels(cardRows(timed),sources,cardOrders,natural);
  const conflict=data.searchClicks===0&&data.searchOrders>0;
  const clickEvidence=conflict?"zero-with-orders":data.searchClicks===null?"missing":"verified";
  if(conflict)data.searchClicks=data.naturalSearchClicks=null;
  return {...data,clickEvidence};
}

// A visible table with ambiguous fields is a completed observation with unknown
// metrics. Only a genuinely absent breakdown gets the bounded availability retry.
export function trafficResult(timed,bySource,orders,natural){
  if(!bySource.length)return {unavailable:"no-breakdown"};
  const metrics=trafficMetrics(timed,bySource,orders,natural);
  return {metrics:metrics??{...channels([],[],orders,false),clickEvidence:"missing"}};
}
