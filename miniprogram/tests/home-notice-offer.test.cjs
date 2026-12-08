const {test}=require("node:test");
const assert=require("node:assert/strict");
const api=require("../dist/utils/api.js");
let home;
global.Page=value=>{home=value;};
require("../dist/pages/home/index.js");
test("first eligible Home visit offers once and never contacts WeChat without a tap",async()=>{
  const page=()=>({...home,data:structuredClone(home.data),setData(p){Object.assign(this.data,p);}});
  const stored=new Map(), calls=[];
  let epoch=1, session=true, ready=true, id="offer-one", native=0, result;
  api.hasSession=()=>session; api.sessionVersion=()=>epoch; api.isSessionCurrent=n=>n===epoch;
  api.request=async(path,method,body)=>{calls.push({path,method,body});return {ready,templateId:id,subscribed:false};};
  global.wx={getStorageSync:k=>stored.get(k),setStorageSync:(k,v)=>stored.set(k,v),showToast(){},
    requestSubscribeMessage({success}){native++;result=success;}};
  const p=page();
  session=false; await p.offerNewActivityNotice(); assert.equal(calls.length,0);
  session=true; ready=false; await p.offerNewActivityNotice(); assert.equal(p.data.noticeOffer,null);
  ready=true; await p.offerNewActivityNotice(); assert.equal(p.data.noticeOffer.templateId,id);
  assert.equal(native,0); p.dismissNoticeOffer(); await page().offerNewActivityNotice();
  assert.equal(native,0); assert.equal(stored.size,1); assert.equal(calls.filter(x=>x.method==="POST").length,0);
  id="offer-two"; await p.offerNewActivityNotice(); p.acceptNoticeOffer(); assert.equal(native,1);
  result({[id]:"accept"}); assert.deepEqual(calls.at(-1),{path:"/me/new-activity-notices",method:"POST",body:{templateId:id,accepted:true}});
  id="offer-three"; await p.offerNewActivityNotice(); p.acceptNoticeOffer(); epoch++;
  result({[id]:"accept"}); assert.equal(calls.filter(x=>x.method==="POST").length,1);
});
