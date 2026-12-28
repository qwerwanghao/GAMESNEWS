import assert from "node:assert/strict";
import { test } from "node:test";
import { looksZh } from "@gamesnews/backend/editorial/writing";
import { isChineseBody, exportTranslation } from "@gamesnews/backend/publication/items";
import { stripTags } from "@gamesnews/backend/lib/text";
import { simplifyReportContent, toSimplifiedZh, toSimplifiedZhHtml } from "@gamesnews/backend/lib/zh-simplified";
import { fullContent, itemXml } from "@gamesnews/backend/publication/feeds";
import { searchTerms } from "@gamesnews/backend/publication/pool";

// Regression coverage for HTML attributes that contain `>` in real source pages.
test("stripTags ignores > inside quoted HTML attributes", () => {
  assert.equal(
    stripTags('<a title="Platforms > Xbox [11,780 articles]" href="/xbox">Xbox</a>'),
    "Xbox",
  );
  assert.equal(stripTags("<a title='Platforms > Xbox' href='/xbox'>A > B</a>"), "A > B");
  assert.equal(stripTags(`<a title = "don't > do" href = '/xbox'>Xbox</a>`), "Xbox");
  assert.equal(stripTags(`<a\ttitle\n=\f"Platforms > Xbox" href='/xbox'>Xbox</a>`), "Xbox");
});

test("stripTags does not pair quotes inside unquoted attribute values", () => {
  assert.equal(stripTags("<a title=don't>Xbox</a><p>next paragraph</p>"), "Xbox next paragraph");
  assert.equal(stripTags("<a title=don't>Xbox</a><p title=it's>next paragraph</p>"), "Xbox next paragraph");
  assert.equal(stripTags(`<a data-note=a='b title="Platforms > Xbox">Xbox</a>`), "Xbox");
});

test("stripTags keeps existing comment handling without swallowing following text", () => {
  for (const comment of ["<!-- note -->", "<!-->", "<!--->", "<!-- note --!>", "<!-- don't -->"]) {
    assert.equal(stripTags(`${comment}<p>visible article</p>`), "visible article");
  }
});

test("stripTags preserves existing spacing, entities, and hidden-content handling", () => {
  assert.equal(stripTags("<p>one</p><p>two</p>"), "one two");
  assert.equal(stripTags("a<br>b"), "a b");
  assert.equal(stripTags("<script>hidden</script><style>hidden</style><noscript>hidden</noscript>visible"), "visible");
  assert.equal(stripTags("&nbsp;&amp; &lt;code&gt; &quot;text&quot; &#39;one&apos;"), '& <code> "text" \'one\'');
});

test("stripTags keeps existing handling of incomplete tags and unclosed attribute quotes", () => {
  assert.equal(stripTags('text <a title="unfinished'), 'text <a title="unfinished');
  assert.equal(stripTags('text <a title="unfinished>visible'), "text");
  assert.equal(stripTags('<a ="unfinished>y">tail'), 'y">tail');
});

// Feeds escape text twice, so a title arrives as "Ubisoft&#8217;s leaders" and code as "mtime:&amp;lt;7d":
// character references are text too, and the text meant is what a reader expects.
test("stripTags decodes character references, also when a feed escaped them twice", () => {
  assert.equal(stripTags("Ubisoft&#8217;s leaders, AT&#038;T &#x2014; done&#8230;"), "Ubisoft’s leaders, AT&T — done…");
  assert.equal(stripTags("Ubisoft&amp;#8217;s &amp;lt;7d&gt;"), "Ubisoft’s <7d>");
  assert.equal(stripTags("Switch &mdash; &ldquo;fast&rdquo; &amp;hellip; caf&eacute; 5&times;"), "Switch — “fast” … café 5×");
  // Only references that end in a semicolon: an address keeps "&copy=" and an unknown name stays as written.
  assert.equal(stripTags("?a=1&copy=2 &unknown; AT&T"), "?a=1&copy=2 &unknown; AT&T");
});

test("writing and public reading agree about Chinese, including Japanese with kanji", () => {
  for (const body_text of ["新作ゲームを公開しました。", "新作 게임을 공개했습니다."]) {
    assert.equal(looksZh(body_text), false);
    for (const language of [null, "ja", "ko"]) {
      assert.equal(isChineseBody({ language, body_text }), false);
      assert.equal(exportTranslation({ language, body_text, tr_html: "<p>发售了新游戏。</p>", tr_complete: true }), "<p>发售了新游戏。</p>");
    }
  }
  assert.equal(isChineseBody({ language: "ja", body_text: "新作発表開発進捗" }), false);
  assert.equal(isChineseBody({ language: null, body_text: "新的游戏版本发布了。" }), true);
  assert.equal(isChineseBody({ language: "zh-Hans", body_text: "API" }), true);
  assert.equal(isChineseBody({ language: "en", body_text: "An English article quoting 主机游戏." }), false);
});

test("toSimplifiedZh and simplifyReportContent convert Traditional Chinese without altering English or HTML attrs", () => {
  assert.equal(toSimplifiedZh("《傳說對決》AIC 2026 總決賽開打"), "《传说对决》AIC 2026 总决赛开打");
  assert.equal(toSimplifiedZh("賽博朋克2077 更新後效能表現提升"), "赛博朋克2077 更新后效能表现提升");
  assert.equal(toSimplifiedZh("PlayStation 5 Pro Review"), "PlayStation 5 Pro Review");
  assert.equal(
    toSimplifiedZhHtml('<p><a href="https://example.com/繁體">《傳說對決》總決賽</a></p>'),
    '<p><a href="https://example.com/繁體">《传说对决》总决赛</a></p>',
  );
  const report = simplifyReportContent({
    headline: "遊戲日報總覽",
    headlineEn: "Daily Overview",
    sections: [{
      label: "版本更新",
      items: [{
        itemId: "id-1",
        title: "《傳說對決》AIC 2026 總決賽",
        titleEn: "AoV AIC 2026 Finals",
        summary: "官方公布總決賽賽程與獎金池。",
      }],
    }],
  });
  assert.equal(report.headline, "游戏日报总览");
  assert.equal(report.headlineEn, "Daily Overview");
  assert.equal(report.sections[0]!.items[0]!.title, "《传说对决》AIC 2026 总决赛");
  assert.equal(report.sections[0]!.items[0]!.titleEn, "AoV AIC 2026 Finals");
  assert.equal(report.sections[0]!.items[0]!.summary, "官方公布总决赛赛程与奖金池。");
});

test("toSimplifiedZhHtml uses DOM traversal to preserve attributes, code blocks, comments, URLs, and pure English entities", () => {
  assert.equal(
    toSimplifiedZhHtml('<a title="A > 繁體" href="https://example.com/繁體">《傳說對決》</a>'),
    '<a title="A > 繁體" href="https://example.com/繁體">《传说对决》</a>',
  );
  const mixed = toSimplifiedZhHtml(
    '<p>&nbsp;&#39636;&#32232; &amp; <!-- 繁體註解 --> <code><span>const 繁體 = 1;</span></code> <kbd>繁體</kbd> <samp>繁體</samp> <var>繁體</var> <textarea>繁體</textarea> <script>var s="繁體"</script> <style>.x{content:"繁體"}</style> 詳見 https://example.com/繁體?q=1&amp;b=繁體。後續總決賽！</p><pre>const 繁體 = 2;</pre>',
  );
  assert.ok(mixed.includes("&nbsp;体编 &amp;"));
  assert.ok(mixed.includes("<!-- 繁體註解 -->"));
  assert.ok(mixed.includes("<code><span>const 繁體 = 1;</span></code>"));
  assert.ok(mixed.includes("<kbd>繁體</kbd>"));
  assert.ok(mixed.includes("<samp>繁體</samp>"));
  assert.ok(mixed.includes("<var>繁體</var>"));
  assert.ok(mixed.includes("<textarea>繁體</textarea>"));
  assert.ok(mixed.includes('<script>var s="繁體"</script>'));
  assert.ok(mixed.includes('<style>.x{content:"繁體"}</style>'));
  assert.ok(mixed.includes("<pre>const 繁體 = 2;</pre>"));
  assert.ok(mixed.includes("详见 https://example.com/繁體?q=1&amp;b=繁體。后续总决赛！"));

  assert.equal(toSimplifiedZhHtml("<p>Hello &#8217; world</p>"), "<p>Hello &#8217; world</p>");
  assert.equal(toSimplifiedZhHtml('<p title="&#39636;"><code>&#39636;</code></p>'), '<p title="&#39636;"><code>&#39636;</code></p>');
  assert.equal(toSimplifiedZhHtml("<p>&#39636;&#32232;</p>"), "<p>体编</p>");
});

test("searchTerms normalizes Traditional Chinese queries while keeping Han/Latin splitting and LIKE escaping", () => {
  assert.deepEqual(searchTerms("傳說對決總決賽"), ["传说对决总决赛"]);
  assert.deepEqual(searchTerms("多模態RAG"), ["多模态", "rag"]);
  assert.deepEqual(searchTerms("總決賽 100%_\\test"), ["总决赛", "100\\%\\_\\\\test"]);
});

test("RSS itemXml and fullContent restore Chinese fallback to English and simplify only zh readable HTML", () => {
  const missingZh = {
    id: "item-1",
    title: "",
    title_en: "English Title",
    original_title: "English Title",
    summary: null,
    summary_en: "English summary fallback",
    url: "https://example.com/news",
    category: "news",
    published_at: new Date("2026-12-01T00:00:00Z"),
    source_name: "Example",
    language: "en",
  };
  const zhMissingXml = itemXml(missingZh, false, "zh");
  assert.ok(zhMissingXml.includes("<![CDATA[English Title]]>"));
  assert.ok(zhMissingXml.includes("English summary fallback"));

  const tradRow = {
    ...missingZh,
    id: "item-2",
    title: "《傳說對決》總決賽",
    summary: "官方公布總決賽賽程。",
    language: "zh-Hant",
    channel: "news" as const,
    syndicate: true,
    body_html: '<p title="A > 繁體">總決賽開幕 <code>const 繁體 = 1;</code></p>',
    body_text: "總決賽開幕",
  };
  const zhXml = itemXml(tradRow, true, "zh");
  assert.ok(zhXml.includes("<![CDATA[《传说对决》总决赛]]>"));
  assert.ok(zhXml.includes("官方公布总决赛赛程。"));
  assert.ok(zhXml.includes('<p title="A > 繁體">总决赛开幕 <code>const 繁體 = 1;</code></p>'));

  const enBody = fullContent(tradRow, "https://site.example/items/item-2", "en");
  assert.ok(enBody?.includes('<p title="A > 繁體">總決賽開幕 <code>const 繁體 = 1;</code></p>'));
});
