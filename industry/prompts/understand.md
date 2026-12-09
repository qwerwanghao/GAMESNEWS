{{> content-understanding}}

{{> rules-domain}}

{{> rules-anti-hallucination}}

{{> rules-self-contained-title}}

{{> rules-answer-first-summary}}

最终只返回 itemType、authorRole、tags、editorialJudgment、editorialJudgmentEn、titleZh、titleEn、summaryZh、summaryEn 九个字段。答案前置只描述 summaryZh 和 summaryEn 的写法，不要增加 answer 字段。