const {test,beforeEach}=require("node:test");
const assert=require("node:assert/strict");
const api=require("../dist/utils/api.js");
let user, result, calls, prompted, pageDefinition;
global.Page=value=>{pageDefinition=value;};
require("../dist/pages/notifications/index.js");
const settings={ready:true,templateId:"activity_template",subscribed:false};
function page(){
  return {...pageDefinition,data:structuredClone(pageDefinition.data),setData(patch){Object.assign(this.data,patch);}};
}
beforeEach(()=>{
  user=1; result="accept"; calls=[]; prompted=0;
  api.hasSession=()=>true; api.sessionVersion=()=>user; api.isSessionCurrent=n=>n===user;
  api.request=async(path,method,body)=>{
    calls.push({path,method,body});
    return {...settings,subscribed:body?.accepted??false};
  };
  global.wx={requestSubscribeMessage(o){prompted++;o.success({[settings.templateId]:result});},showToast(){}};
});
test("the new-activity template only prompts on tap and only registers accept",async()=>{
  const p=page();
  await p.loadPublication();
  assert.equal(prompted,0);
  result="reject";
  await p.subscribePublication();
  assert.equal(prompted,1);
  assert.equal(calls.filter(x=>x.method==="POST").length,0);
  result="accept";
  await p.subscribePublication();
  assert.equal(p.data.publication.subscribed,true);
  assert.deepEqual(calls.at(-1),{path:"/me/new-activity-notices",method:"POST",body:{templateId:"activity_template",accepted:true}});
  await p.subscribePublication();
  assert.equal(prompted,2);
  assert.equal(calls.at(-1).body.accepted,false);
});
test("a previous account's platform result cannot register consent for another account",async()=>{
  const p=page();
  await p.loadPublication();
  let reply;
  wx.requestSubscribeMessage=o=>{reply=o.success;};
  const pending=p.subscribePublication();
  user++;
  reply({[settings.templateId]:"accept"});
  await pending;
  assert.equal(calls.filter(x=>x.method==="POST").length,0);
});
