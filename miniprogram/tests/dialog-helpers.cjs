const assert = require("node:assert/strict");
const answer = (page, confirm, ticket = page.data.appDialog?.ticket) => {
  assert.equal(typeof ticket, "number", "confirmation is visible");
  page[confirm ? "acceptAppDialog" : "dismissAppDialog"]({ detail: { ticket } });
};
const failDialog = (page, message) => {
  const setData = page.setData;
  page.setData = function(update) {
    if (update.appDialog) throw new Error(message);
    return setData.call(this, update);
  };
};
module.exports = { answer, failDialog };
