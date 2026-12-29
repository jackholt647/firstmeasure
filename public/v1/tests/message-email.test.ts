// A company's message as it is sent (email/message-html.ts) and as its editor stores it (libraries/message-editor/
// message-format.js): GP-757. node --import tsx --test tests/message-email.test.ts
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const format = createRequire(import.meta.url)(fileURLToPath(new URL("../../libraries/message-editor/message-format.js", import.meta.url)));

test("what a message is made of joins back to exactly what was stored", () => {
  const bits = ["Hi ", "{{first_name}}", "{{ company_name }}", "{{", "}}", "{", "[a](https://x.co)", "**[Go]({{link}})**", "![p](https://x.co/a.png)", "[", "](", ")", "**", "!", "\n", "\r\n", "\r", "\t", "  ", "\\", "\u00a0", "😀", "https://y.co/z", "{{a.b-c}}", "{{A}}", "*"];
  let seed = 757;
  const next = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 20000; round++) {
    const text = Array.from({ length: next(9) }, () => bits[next(bits.length)]).join("");
    for (const rich of [true, false]) assert.equal(format.parse(text, { rich }).map((part: { raw: string }) => part.raw).join(""), text);
  }
});

test("a message without a link goes out as the words it always was, with the company's look beside them", async () => {
  const { messageEmail } = await import("../email/message-html.js");
  for (const words of ["Hi Ann,\n\nWe're done.\n\n- one\n* two * three\n(see below) [draft] 50% !\nhttps://x.co/f/1", "a\r\nb"]) assert.equal(messageEmail(words).text, words);
  const { text, html } = messageEmail("Hi <b>Ann</b> & co\nhttps://x.co/f/1.", { name: "Ridge \"Roofing\"", logo: "https://x.co/logo.png", primary: "#0b6b4f" }, "To stop: https://x.co/u");
  assert.equal(text, "Hi <b>Ann</b> & co\nhttps://x.co/f/1.\n\nTo stop: https://x.co/u");
  assert.match(html, /Hi &lt;b&gt;Ann&lt;\/b&gt; &amp; co<br><a href="https:\/\/x\.co\/f\/1"/);
  assert.match(html, /#0b6b4f/); assert.match(html, /src="https:\/\/x\.co\/logo\.png" alt="Ridge &quot;Roofing&quot;"/); assert.match(html, /<a href="https:\/\/x\.co\/u"/);
});

test("links, buttons and pictures: HTML has them, plain text says where they go", async () => {
  const { messageEmail } = await import("../email/message-html.js");
  const { text, html } = messageEmail("See [our work](https://x.co/w)\n**[Leave feedback](https://x.co/f)**\n![Roof](https://x.co/a.png)");
  assert.equal(text, "See our work (https://x.co/w)\nLeave feedback: https://x.co/f\nRoof");
  assert.match(html, /<a href="https:\/\/x\.co\/f" style="display:inline-block[^>]*>Leave feedback<\/a>/); assert.match(html, /<img src="https:\/\/x\.co\/a\.png" alt="Roof"/);
  assert.doesNotMatch(messageEmail("[x](javascript:alert(1)) ![y](data:text/html,1)").html, /href="javascript|src="data/);
});

test("a customer's own words never become a link, a button or a picture", async () => {
  const { messageEmail, messageValues } = await import("../email/message-html.js");
  const { name } = messageValues({ name: "[Pay here](https://evil.co)" }), { text, html } = messageEmail(`Hi ${name}!`);
  assert.equal(text, "Hi [Pay here](https://evil.co)!");
  assert.doesNotMatch(html, />Pay here<\/a>/);
});
