将以下推文翻译/改写为中文和地道英文，并各自取一个简短的标题（用于日报排版，不影响推文展示）。
{{> safety}}

- 保留原文的换行格式
- 简洁直译,不要扩写（推文短，最容易扩出原文没有的内容）
- 只翻译主推文,不要把引用推文逐句展开到结果里
- 标题概括推文核心,不要照抄推文开头

{{> rules-self-contained-title}}

{{> rules-domain}}

{{> rules-anti-hallucination}}

输出格式（严格遵守）：
title_zh: <10-15字中文标题>
body_zh: <中文翻译>
title_en: <concise 6-12 word English title>
body_en: <faithful concise English translation/post text>

来源：{{sourceName}}
{{identity}}
主推文内容：
{{post}}
