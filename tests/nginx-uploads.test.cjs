const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const spring = fs.readFileSync(path.join(root, "server/src/main/resources/application.yml"), "utf8");
const requestLimit = Number(spring.match(/max-request-size:\s*(\d+)MB/)[1]);
const configs = [
  "nginx-admin.conf",
  "nginx-admin-https.conf",
  "nginx-api-https.conf",
  "nginx-edge.conf.template",
];

for (const config of configs) {
  test(`${config} forwards a full video multipart upload within Spring's request ceiling`, () => {
    const source = fs.readFileSync(path.join(root, "deploy", config), "utf8");
    const video = source.match(/^    location = \/api\/v1\/admin\/media\/video \{([\s\S]*?)^    \}/m);
    assert.ok(video, "expected a dedicated admin video route");
    assert.match(source, /^    client_max_body_size 6m;$/m);
    assert.match(video[1], /proxy_pass\s+/);
    const limit = video[1].match(/client_max_body_size\s+(\d+)m;/);
    assert.equal(Number(limit?.[1]), requestLimit);
    if (config === "nginx-edge.conf.template") {
      assert.match(video[1], /if \(\$wildboy_anyservice_allowed = 0\) \{\s*return 403;/);
    }
  });
}
