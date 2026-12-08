import { afterEach, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import NewActivityNoticePanel from "../src/components/NewActivityNoticePanel.vue";
import { acceptAuth, clearSession } from "../src/api";
afterEach(()=>{clearSession();vi.unstubAllGlobals();});

it("explicitly confirms the chosen activity and reports the queued count", async()=>{
  acceptAuth({token:"synthetic",user:{id:"operator",nickname:"管理员",role:"ADMIN"}});
  let queued=false;
  const mock=vi.fn(async (path:string, opts?:RequestInit)=>({
    ok:true, status:200, json:async()=>{
      if(path.endsWith("/activities")) return [{id:"act-1",title:"模拟徒步"}];
      if(opts?.method==="POST") { queued=true; return {queued:2}; }
      return {ready:true,subscribers:queued?0:2,delivery:queued?{PENDING:2}:{}};
    },
  }));
  vi.stubGlobal("fetch",mock);
  const wrapper=mount(NewActivityNoticePanel,{global:{stubs:{teleport:true}}});
  const button=(label:string)=>wrapper.findAll("button").find(item=>item.text()===label)!;
  await button("新活动发布提醒").trigger("click");
  await flushPromises();
  await wrapper.get("select").setValue("act-1");
  await flushPromises();
  expect(wrapper.text()).toContain("当前预计可发送 2 人");
  await button("发送提醒").trigger("click");
  expect(queued).toBe(false);
  expect(wrapper.text()).toContain("模拟徒步");
  await button("确认发送").trigger("click");
  await flushPromises();
  expect(mock.mock.calls.find(([,o])=>o?.method==="POST")?.[0]).toContain("/new-activity-notices/act-1");
  expect(wrapper.text()).toContain("已将 2 人加入发送队列");
  expect(wrapper.text()).toContain("待发送 2 人");
  wrapper.unmount();
});
