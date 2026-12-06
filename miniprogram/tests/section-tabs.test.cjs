const { test } = require("node:test");
const assert = require("node:assert/strict");

test("section tabs center the rendered selection and let a drag supersede a pending reselect", () => {
  let definition, measured, queryHost;
  const frames = [], commits = [], events = [];
  global.Component = value => { definition = value; };
  require("../dist/components/section-tabs/index.js");
  global.wx = {
    nextTick: fn => frames.push(fn),
    createSelectorQuery: () => ({
      in(host) { queryHost = host; return this; },
      select() { return this; }, boundingClientRect() { return this; },
      exec(callback) { measured = callback; },
    }),
  };
  const bar = {
    ...definition.methods,
    data: { scrollLeft: 0, selected: "middle", disabled: false },
    setData(update, callback) { Object.assign(this.data, update); if (callback) commits.push(callback); },
    triggerEvent(type, detail) { events.push([type, detail]); },
  };
  const selectMiddle = () => bar.select({ currentTarget: { dataset: { code: "middle" } } });
  const geometry = [
    { left: 10, width: 200 }, { left: 190, width: 40 }, { left: 10, width: 400 },
  ];
  definition.observers["selected, items"].call(bar);
  frames.shift()();
  assert.equal(queryHost, bar);
  measured(geometry);
  assert.equal(bar.data.scrollLeft, 100);

  selectMiddle(); // Native geometry now reflects a manual scroll back to the start.
  frames.shift()();
  measured(geometry);
  assert.equal(bar.data.scrollLeft, 0);
  bar.cancelScroll();
  commits.shift()();
  assert.equal(bar.data.scrollLeft, 0);
  selectMiddle();
  frames.shift()();
  measured(geometry);
  assert.equal(bar.data.scrollLeft, 100);

  bar.data.disabled = true;
  selectMiddle();
  assert.deepEqual(events, [["select", { code: "middle" }], ["select", { code: "middle" }]]);
  assert.equal(frames.length, 0);
});
