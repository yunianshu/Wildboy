const { test }=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const api=require("../dist/utils/api");
const { publicShareUrl,activityPosterCode }=require("../dist/utils/activity-poster");
const img="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBGoAAAAASUVORK5CYII=";
test("H5 landing links keep their own activity/product namespace and poster uses the exact matching QR",async()=>{
  const calls=[];
  api.request=async path=>{calls.push(path);return {format:"png",imageBase64:img};};
  for(const kind of ["activity","product"]){
    const id="record-123";
    assert.equal(publicShareUrl(id,kind),"https://api.wildboy.com.cn/api/v1/share/"+kind+"/"+id);
    assert.equal(await activityPosterCode(id,kind,"h5"),"data:image/png;base64,"+img);
  }
  assert.deepEqual(calls,["/share/activity/record-123/qr","/share/product/record-123/qr"]);
});
for(const page of ["detail","product"])test(page+" keeps the existing native action and adds separate H5 buttons",()=>{
  const m=fs.readFileSync("dist/pages/"+page+"/index.wxml","utf8");
  assert.equal((m.match(/open-type="share"/g)||[]).length,1);
  assert.match(m,/bindtap="copyH5ShareLink"/);
  assert.match(m,/bindtap="createSharePoster" data-channel="h5"/);
  assert.match(m,/bindtap="copyShareLink"/);
  assert.match(m,/wx:elif="{{posterBusy}}"[\s\S]*?poster-skeleton[\s\S]*?bindtap="closeShareSheet">取消生成/);
});

test("both share sheets use the same centered, 44px minimum poster back control",()=>{
  for(const page of ["detail","product"]){
    assert.match(fs.readFileSync("dist/pages/"+page+"/index.wxml","utf8"),
      /class="text-button activity-poster-back" bindtap="closePosterPreview"/);
    assert.match(fs.readFileSync("dist/pages/"+page+"/index.wxss","utf8"),/detail-share-sheet\.wxss/);
  }
  const css=fs.readFileSync("dist/styles/detail-share-sheet.wxss","utf8");
  const rule=css.match(/\.share-sheet button\.activity-poster-back\s*\{([^}]+)\}/)?.[1] ?? "";
  for(const value of [/display:\s*flex/,/align-items:\s*center/,/justify-content:\s*center/,/min-height:\s*44px/,/padding:\s*8px 12px/])
    assert.match(rule,value);
});
