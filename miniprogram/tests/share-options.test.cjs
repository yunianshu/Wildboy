const { test }=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
for(const page of ["detail","product"])test(page+" offers only the three existing native share options",()=>{
  const m=fs.readFileSync("dist/pages/"+page+"/index.wxml","utf8");
  assert.equal((m.match(/open-type="share"/g)||[]).length,1);
  const options=m.match(/<button[^>]*class="share-option"[^>]*>/g) || [];
  assert.equal(options.length,3);
  assert.match(options[0],/open-type="share"/);
  assert.match(options[1],/bindtap="copyShareLink"/);
  assert.match(options[2],/bindtap="createSharePoster"/);
  for (const code of [m,fs.readFileSync("dist/pages/"+page+"/index.js","utf8")]) {
    assert.doesNotMatch(code,/copyH5ShareLink|publicShareUrl|posterChannel|H5\s*(?:链接|海报)|data-channel="h5"/);
  }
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
