import { expect, it } from "vitest";
import { routeArticleSignupPath, validRouteArticleUrl } from "../src/activityRouteArticle";

it("accepts empty and published WeChat link formats but not other destinations", () => {
  for (const url of ["", " https://mp.weixin.qq.com/s/test ", "https://mp.weixin.qq.com/s?__biz=test&mid=2"])
    expect(validRouteArticleUrl(url)).toBe(true);
  for (const url of ["javascript:alert(1)", "https://mp.weixin.qq.com.evil.test/s/test",
    "https://mp.weixin.qq.com/s/", "https://mp.weixin.qq.com/s?", "https://mp.weixin.qq.com/s/a b",
    "http://mp.weixin.qq.com/s/test", "https://mp.weixin.qq.com/s/a@b"])
    expect(validRouteArticleUrl(url)).toBe(false);
});

it("gives the official-account editor a path for this exact activity, not a title search", () => {
  const a = "aef34012-2922-4ed8-b5de-e72c90fdf972";
  const b = "85cbc53d-15e0-48e6-aa2a-9f8e46155203";
  expect(routeArticleSignupPath(a)).toBe(`pages/detail/index?id=${a}`);
  expect(routeArticleSignupPath(b)).not.toBe(routeArticleSignupPath(a));
  expect(routeArticleSignupPath(a + "&extra=1")).toBe("");
  expect(routeArticleSignupPath()).toBe("");
});
