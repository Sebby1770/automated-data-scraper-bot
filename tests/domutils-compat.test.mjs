import { describe, it, expect } from "vitest";
import { load } from "cheerio";

// Exercise the public parser and its selector adapter together. Importing
// Cheerio alone does not catch missing node guards in the adapter.
describe("HTML parser compatibility", () => {
  const html = `<main><article id="first"><h2>One &amp; two</h2><p>Pack <b>A</b></p></article>
    <!-- divider --><article id="next"><h2>Three</h2><p>Pack <b>B</b></p></article></main>`;

  it("preserves nested text and document order across selectors", () => {
    const $ = load(html);
    expect($("article").find("p").first().text()).toBe("Pack A");
    expect($("article + article h2").text()).toBe("Three");
    expect($("main > article").filter("#first").find("h2").text()).toBe("One & two");
    expect($("article:last, #first, article").map((_, item) => $(item).attr("id")).get())
      .toEqual(["first", "next"]);
  });

  it("preserves text, comments and child relationships for XML documents", () => {
    const $ = load("<catalog><entry><![CDATA[A & B]]></entry><!-- gap --><entry>C</entry></catalog>", {
      xml: true,
    });
    expect($("catalog").children("entry")).toHaveLength(2);
    expect($("entry:first-child").text()).toBe("A & B");
    expect($("entry").last().prev().text()).toBe("A & B");
  });
});
