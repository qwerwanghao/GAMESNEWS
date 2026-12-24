# 精选与校准

## 一条资料怎么变成精选

1. **收进来**：同一网址、同一内容只留一份。普通文章只有标题或摘要时，按信源规则补取正文；视频播放页使用已提供的文字材料，不把播放器页面当正文。没有可信发布时间的资料先不公开，读到原文日期后再判断新旧（见 [信源](sources.md#规则旧文不刷屏) 的“旧文不刷屏”）。
2. **预筛**：默认用代码规则（`editorial/rules.ts`）做宽召回，只拦明显不属于游戏/游戏硬件的材料，纯标题或无法判断标 `UNKNOWN`；`BLOCK` 的资料不出现在任何公开页面，`PASS`、`UNKNOWN` 继续往下走。只有标题、没有正文、订阅摘要或帖子文字的普通文章先等待材料，不评分、不凭标题写文案，也不进入公开池；材料补齐产生新修订后再判断。可展示的空文字或纯链接原帖沿用原有评分与原样展示规则。旧模型预筛（`prefilter.md`）仅在回退模式启用。
3. **评分**（`selection-score.md`）：同一份评分标准打一次分（0–100）。**评分 ≥ 门槛**就够分，门槛按信源分级不同，信源类别还能把某些官方信源的门槛抬高；够分的还要过第 6 步的去重才进精选。页面上显示的分数就是这次评分。默认规则管线下评分输入只保留发布时间、标题和正文前 1200 字，是整条处理链路唯一保留的模型调用。
4. **结构化**：默认用确定性规则（关键词与分类/标签词表、主体别名）生成分类、细分、平台、题材、主体、范围和事实框；具体新闻的出处直接取原文句，前提条件不再抽取。主题页、事件归组和日报继续使用同一份字段契约；旧模型结构化（`structure.md`）仅在回退模式启用。
5. **写标题摘要**：默认全部来源都不再调用写作模型：中文来源用来源标题与正文导语，外文来源保留原标题与原文导语（不做翻译；摘要按既有长度和身份守卫截断）。**英文版页面、英文 RSS 与英文 API 对中文来源也回退显示中文原标题/导语，不再生成英文标题或摘要（`titleEn`/`summaryEn` 为空）**；入选与接近入选的资料仍记作 `understand` 路径、其余记作 `summarize` 路径，推荐理由字段留空。旧模式下的内容理解/标题摘要/改用词模型（`content-understanding.md`、`summarize-*.md`、`mend-wording.md`）仅在回退模式启用。浏览“全部动态”（网页列表，接口、给 Agent 的最新列表和 MCP 的全部模式，“全部动态”RSS）只出评分不低于 `browseFloor` 的资料，没评上分的照常出；带搜索词时仍搜全部。X 帖子没有正文或只含链接时，保留原帖的链接、图片和引用，不调用写作或翻译模型，也不生成“请补充正文”的文案；已经取得实际正文的 X 长文照常处理。
6. **归组与去重**：默认用确定性规则：同网址沿用已确认事实/事件，X 回复或引用原帖直接挂到原帖事件，精选卡片去重只在本地比较标题+摘要全文的对称 bigram Dice 相似度（≥0.84，不使用旧的 titleScore 捷径，也不对短文本按 min 偏置；重复标题但摘要不同、短标题被长标题包含、跨周榜单/更新公告不会仅凭标题合并），讨论帖按 X 引用或全文文字相似度（≥0.80）挂到最近 14 天已有事件，短泛帖不会自动挂接；不做跨来源模型归组、复核、卡片模型去重、重复事实/故事合并，也不做基于向量的讨论帖回捞。事件综述由规则按时间拼接公开报道的日期、来源和摘要（单条报道沿用标题摘要），不再调用综述模型。新事件照常创建事实/故事、发布、进入日报/热门；旧模型归组与综述（`group-*.md`、`story-digest.md`）在 `hybrid` 与 `model` 模式启用，`rules` 模式不使用。修改旧综述提示词前，可用 [综述评测](story-digest-evaluation.md) 在同一批事件上把现有提示词和候选提示词并排比较。分数够了的资料仍需等待归组完成才进精选。规则模式下的已披露降级：综合稿不做卡片细核对且只按标题关键词识别（不抽 mentions）；同网址恒按代表报道候选放行；材料修订保留既有事实归属但不重算新增价值；不做重复事实/故事合并与向量回捞。
   - 同一条新闻的几篇报道都可以入选：网页上折成一个阅读组；API、RSS 和同步接口每条新闻只出一条，由代表报道出面：官方一手优先；其次是核实过的官方账号（填了 `publisherRole` 和 `owner_entity_id` 的 `T1_5` 账号，新闻的主体正是这家公司，机构先于个人）；再往后是有全文的、分数高的、发得早的。
   - 不是同一条新闻、但没有新信息的（换个说法再介绍一遍已经披露的能力、只是上架到别的平台、只重复已选要点的汇总），不进精选，留在“全部动态”。讲多件事的综合稿不单独成事件，只挂到它提到的事件上，有精选没覆盖的重要内容才入选；材料不够、确认不了是哪条新闻的，不进精选。
   - 显式撤回的报道保留历史归属，但不再参与之后的归组召回、候选代表、事件起点或自动事件比较；同网址及 X 回复／引用也不能借它提供身份依据。同一事实仍有有效报道时使用有效稿，全撤回则暂不召回；恢复公开后可重新参与。只展示摘要或尚未发布的记录不等于撤回，保留原有资格。已有关系和判断不删除，不批量重新归组。
   - 确认之前资料只在“全部动态”里，等得再久也不会自动放行。模型调用失败或回答不合格式，这条资料就停在那里：等待超过 10 分钟会告警，后台“运行”页列出这些资料，可以在后台“内容诊断”里打开这条资料，点“重新归组”。所以归组用的模型要能稳定按格式回答。
7. **日报、周报、月报**：
   - **日报**每天 08:00 出（日报、周报、月报的出刊时间在 `site/site.ts` 的 `EDITION_TIMES`，下面按默认值写），覆盖前一天 08:00 到当天 08:00，按规则编排，不调用模型。一件事一条，取报道最多的那条新闻里最权威的一篇，同一事件当天的其他进展列在下面，讲多件事的综合稿挂到它提到的最重要那件事下面。最近 7 期报过的不再出现；报过的事件再有进展，只有当事方自己有新动作（教程、观点这类 `commentary` 类别不算）、或这条进展有 4 家以上信源报道时才进正文，其余进快讯。没有报道入选、但有官方原帖并且已有 3 个以上独立参与方的事件也会补进来（只进日报，不进精选、不推送）。按重要性排序（入选报道的最高分、当天讨论它的独立参与方、有没有官方原帖，跟进的减分），前 12 条进正文，同一信源最多 2 条，再往后最多 10 条一行快讯。第一条是头条，导语就是它自己的标题和摘要；第 2–4 条是今日看点。
   - **周报**（每周一 10:00）和**月报**（每月 1 日 10:30）由这一周、这个月的日报汇编：同一事件跨天只算一件，按日报给它的位置（头条、看点、上了几天）、报道面和评分排序，周报取前 20 件、月报取前 30 件，按日报的分节分栏目。模型（`report-period.md`、`report-period-sections.md`）只写总述和三件以上栏目的一句导读，不增删条目；它写出了条目里没有的名字或数字（拉丁字母的名称、三位以上或带小数点、百分号的数字、词表里的公司），这段话就不用：总述换成按模板生成的一句，栏目不放导读。行业通用词（`taxonomy.ts` 的 `PLAIN_TERMS`）和站名不受这个限制。
   - 每条精选只进一期：按它的时间算，确认入选比它晚的按确认时间；截止以后才确认的进下一期。
   - 每半小时检查一次：到点的刊期出一次，已经出过的不重写；停机错过的、失败的，在之后的检查里补上。日报时段里有资料经过判断、但没有新事件时照常出空刊；窗口内既没有条目也没有已评判报道时，窗口结束不超过 48 小时仍算失败并按[部署说明](deploy.md#更新)告警，超过 48 小时的历史空窗直接跳过、不补发也不再报缺期。周报、月报的周期内，应有日报齐全且原始正文条目全部为空时，自动跳过该期，不写空周报或月报、不调用模型，也不记为生成或失败；首个周期从全站最早日报开始检查。没有可汇总条目时，若缺失日报或原有条目后来无法公开，仍保留原有错误。跳过不写永久标记，在现有补刊范围内更正日报后可重新生成。

## 管线模式：`rules` / `hybrid` / `model`

环境变量 `GAMESNEWS_PIPELINE_ENGINE` 在每次调用时读取（改 `.env` 后需重建容器才注入）：

- **未设置、`rules` 或其他值**：默认规则管线，行为不变。只有评分（需要评分的资料）和每周/月报总述按需调用模型；预筛、结构化、标题摘要、归组/去重、事件综述、措辞修正都用规则。
- **`hybrid`**：规则预筛后，每篇资料只发一次合并模型调用，一次返回评分、分类/标签/主体/事实结构和中英文文案；其余边界如下。
- **`model`**：回退旧模型管线（预筛、评分、结构化、理解/摘要、旧归组与复核、卡片模型比较、事件综述；单报道综述为确定性文案）。**已批准的变化**：全文翻译（`translate_body`/`translate_quoted`）、反馈噪音模型判断（`judge_feedback`）和付费向量召回已下线；`model` 引擎不再有向量召回，身份/卡片/讨论帖召回使用词面相似度（见下），配置了 embedding key 也不会调用。
- **`harness`**：开启编辑 Agent Harness 分析阶段（默认关闭，仅分析；入口和边界见下），旧 `rules`/`hybrid`/`model` 行为不变。

### `hybrid` 合并分析的输入与取舍

- **只发送**：标题；导语（正文开头，最多 2 段、≤500 字，首段过短时顺延下一段，按句末截断；无正文或 `body_status=unconfirmed` 时用订阅摘要 `excerpt`）；文末片段（正文末尾 200–250 字，明确标注“可能含日期/条件”；正文太短或与导语重复时不加）；X 帖子给出原帖文字，引用帖单独给出引用帖文字（最多 4000 字）。
- **不发送**：正文全文（导语与文末片段之间的中段不发送）、首图/任何图片（合并调用是纯文本，不使用视觉模型能力）、发布时间、来源名/类型/分级、作者、原文链接、旧的中文译文。
- **输出**：`attentionScore`（0–100）+ `scope/category/subtype/platforms/topics/tags/subjects/fact` + `itemType/authorRole` + `titleZh/titleEn/summaryZh/summaryEn/reasonZh/reasonEn`；请求 `maxTokens=8192`。旧 `model` 管线的结构/理解步骤读全文，且当模型声明 `vision` 并在生产启用视觉时 `understand` 会发送首图；`hybrid` 不再如此，长文依赖导语+文末片段，可能漏掉中段细节，这是已知取舍。
- **校验与回退**：标题 ≤200 字、摘要 ≤190 字、中文标题/摘要必须含中文、英文标题 ≤260 字符、数字必须逐字来自实际发送的标题/导语/文末片段/原帖文字、`fact.evidence`/`conditions[].quote` 必须逐字出现在实际发送片段中；身份守卫只允许所发片段中出现的已知主体（不读取未发送全文或来源元数据）。**文案类字段校验失败**（缺失、非中文、超长、数字不一致等）按方案 A 回退：保留原标题与原始摘要/原文，`analyses.output.translationFallback` 记录原因摘要，输出结构化 warn 日志，并产生 `analysis.translationFallback`（`later` 级别，进入每日 09:00 摘要，不即时推送）告警；不额外调用模型。请求失败/超时/JSON 或整体 schema 非法则走原错误路径，不写半成品、不发布，由现有队列重试。整篇内容过滤沿用 `contentBlocked`。X 中文短帖、纯链接/空原帖保留既有 verbatim 文案规则（合并调用仍用于评分/结构，文案由既有逻辑覆盖）。
- **措辞修正**：`hybrid` 不调用 `mend_wording` 模型，改为本地确定性替换/删除（覆盖 `industry/wording.ts` 当前词表）；替换后数字变化、标题/摘要为空、身份守卫不通过或问题数未减少时不采用。
- **回执**：`purpose=merged_article`，`subject=article:<id>@<revision>`，`promptVersion=merged-analysis@<hash>`，`analyses.origin` 记为 `model`；同一 revision 重跑复用 receipt。

### `hybrid` 归组、卡片与综述边界

- 保留 `group_article`、`group_signal` 模型判断与旧召回逻辑；`hybrid` 的候选/讨论帖词面召回使用 `max(LEXICAL_MIN=0.25, 调用方阈值)`（身份/阅读背景约 0.6、讨论帖约 0.72/0.78/0.92 等）。`model` 引擎保持旧无 key 行为：词面阈值固定 0.25；无引用关系的讨论帖直接 `signal-unmatched`、`rematchSignals` 返回 0、不调用 `group_signal`。
- `hybrid` 下不调用 `group_review`、`group_fact_review`、`group_story`、`group_story_review`、`group_card`、`group_card_review`：低于 0.85 的合并保守跳过；重复候选事实不合并；双根故事不 consolidate。≥0.85 的合并照 `group_article` 判断写入。
- 卡片去重改用中英双语规则 `max(ruleTextSimilarity(zh), ruleTextSimilarity(en))` 阈值 0.84（标题+摘要，读取 `publications`/`analyses` 的 `title_en`/`summary_en`），保留独立来源、echo、`into` 折叠等语义；不使用 embedding。
- 事件综述：`hybrid` 下单报道与多报道都调用模型（`story_digest`）；`rules` 仍用规则拼接/单报道标题摘要，`model` 仍按旧行为（单报道确定性、 多报道模型）。
- 修改旧综述提示词前，可用 [综述评测](story-digest-evaluation.md) 在同一批事件上把现有提示词和候选提示词并排比较。

### `hybrid` 已披露降级与未验证项

- 已披露降级：不发全文/首图/发布时间/来源/作者；低置信合并、重复事实合并、双根故事合并不做；`mend_wording` 本地规则；综合稿只按既有 `group_article` 批量判断处理提及；单报道综述也付费（换回模型质量）。
- 未验证：没有真实模型 A/B 数据评估 `maxTokens=8192` 下的成功率、截断/空输出率和 token 成本；导语≤500 字+文末 250 字对长文中段条件的召回可能低于旧全文输入；`merged-analysis.md` 提示词尚未按人工标注样本重新校准门槛，切换默认值前应在 staging/影子环境抽样并复跑 `eval-selection`/SelectBench。

### `harness` 编辑 Agent（仅分析阶段，默认关闭）

`GAMESNEWS_PIPELINE_ENGINE=harness` 才启用 Harness 分析阶段，只覆盖分析（评分、分类/标签/主体/事实结构与中英文文案），不提供归组/综述工具，也不改变 `rules`/`hybrid`/`model`。入口是 CLI：`node --env-file=.env scripts/harness-editor.ts`（`--limit`、`--budget-raw`、`--budget-cny`、`--off-peak`、`--dry-run`、`--checkpoint`、`--report`、`--protocol native|json`、`--model`、`--max-repairs`、`--max-tokens`、`--retry-failed`、`--article`）。显式 `--article` 仍校验来源为 `editorial` 且未早于冻结截点；跳过已分析/checkpoint 文章或覆盖非 new 状态时会在运行报告 `warnings` 与结构化 warn 日志里明确说明。`harness` 下既有 `content.analyze` / `analyzeArticle` 会明确抛出 `HarnessPipelineGuardError`，不会悄悄改用 `rules`/`hybrid`/`model`；worker 的 `content.analyze` 捕获它后按配置错误处理：文章保持 `processing_state=new`、退避 10 分钟、不消耗 `processing_attempts`、不标 `failed`，写结构化 error 日志并进入 `analysis.harnessFailed` 告警。归组/卡片/综述/周报月报总述在 harness 下均不调用模型（归组/卡片/综述走既有规则路径，周报月报总述按模板回退），后续再按同一套工具模式扩展。

- **固定前缀与模型请求**：system prompt（`industry/prompts/harness-editor.md`）+ 4 个工具 schema（`next_articles`、`submit_analysis`、`skip_article`、`finish`）固定字节放在请求最前，不放时间/动态内容；`promptVersion=harness-editor@<hash>+harness-tools@<hash>`。只对 harness 调用按请求关闭思考（在模型 preset 的 `extra` 后合并 `thinking:{"type":"disabled"}` 与 `reasoning_effort:"none"`，不改全局 `LLM_EXTRA_JSON`），`max_tokens` 默认 4096 且不叠加 `LLM_REASONING_TOKENS`。原生 tools 为默认协议；`--protocol json` 用同一 schema/校验器模拟 `{tool, arguments}` 工具循环。每次调用一条回执（`purpose=harness_turn`，`subject` 区分 `article:<id>@<revision>:harness:turn:<n>` 或 `harness:editor:turn:<n>`，身份含合并后的 extra 与 promptVersion），usage 原样保存（含 `cached_tokens`、`reasoning_tokens`）并记录延迟。模型步骤为 `HARNESS_MODEL`（后台“模型与评测”页的“编辑 Agent Harness”项）。
- **输入**：标题 + 清洗后的正文（≤20,000 字符；超过时保留开头 19,000 + 结尾 800 并在中间标注未发送字数）；无正文时用同样截断后的 `excerpt` 作为 `bodyText`；`body_status=unconfirmed` 时 `bodyText` 为空、截断后的 `excerpt` 放在 `excerpt` 字段；正文存在时不发送 `excerpt`。截断标记 `【正文中间约 N 字未发送】` 只提示模型中段缺失，不属于引文 grounding 或数字来源（其合成字数不能写进文案或被引用）。另发送来源发布时间（ISO 与北京时间展示，明确不是事件发生日）、来源名称/类型/是否一手、作者/原文链接、X 原帖/引用帖和 harness 预匹配的实体提示 `hints.matchedEntityIds`。**不发送**图片/不使用视觉、旧分析结果和信源分数门槛/分级。规则预筛 `BLOCK`、`waitsForPage`（先走既有正文抓取）和 `awaitsMaterial` 在 tool session 前处理，不会把文章推给模型。
- **校验与归一化（确定性代码）**：`submit_analysis` 校验 schema/必填/类型/长度（`titleZh≤200`、`summaryZh≤190`、`titleEn≤260`、`summaryEn≤4000`、`tags≤5`、`platforms/topics≤2`、`subjects≤2`、`fact` 形状/长度与 02 一致）、中文强制与英文语言、`itemType/authorRole/category/subtype` 枚举与 taxonomy 归一化（合法同义词/派生给 warnings，非法给 errors）；数字等价归一化覆盖千分位/小数、万-亿-千-百-两-半、thousand/million/billion、英文月份↔数字月、零填充日期、百分比/分数/序数、区间端点、近似词与 1–3 位有效数字且 ±5% 内的标准四舍五入（只接受来自标题+全文+发布时间+原帖/引用的等价写法；新数值/新量级拒绝，并给出材料数字候选）；身份守卫只匹配机构/品牌名（EA 认 EA/Electronic Arts/艺电/EA Sports，不把 Battlefield/战地风云/Apex Legends 当公司；Epic 认 Epic Games/Epic Games Store，源中裸 Epic 词边界允许 Epic 主体），从完整输入提取允许实体，中英文独立校验；上述数字等价与身份守卫除 6 个文案字段外也覆盖 `fact.title/titleEn/subject/action/object`；`fact.evidence`/`conditions[].quote` 必须逐字（去首尾空白）出现在所给材料中，否则 `quote_not_found`；`occurredAt` 只接受材料明确写出的完整日期，不能拿发布时间顶替、未来预定日期不算；`scope=composite/unknown` 时 `fact` 必须为 null；禁用词复用本地确定性替换/检测，替换成功给 warning，仍违规返回 `banned_wording`。
- **自修与回退 A**：校验失败返回逐字段 errors，单篇最多自修 2 次（`--max-repairs`）。仍失败时：英文字段各自独立清空（不清中文、不把外文写入中文），写 `analyses.output.translationFallback {fields, reason}`、结构化 warn 日志，并产生 `analysis.translationFallback`（`later`）告警；中文关键字段 `titleZh`/`summaryZh` 失败则该篇不写半成品分析、不发布，标记 `processing_state=failed` 与 `harness:` 错误，写 warn 日志并产生 `analysis.harnessFailed`（`later`）告警；可选理由字段失败则留空并 warning。模型内容过滤沿用 `contentBlocked`（无读者文案、标记 blocked 并撤回公开投影）。请求/协议错误、同一错误累计两次会止损并结束本次运行。
- **会话、预算、时段与断点**：常驻会话维护固定前缀 + 工具消息；每篇处理完（成功/跳过/失败）后丢弃该篇正文与修复对话，只留固定前缀 + 下一篇/短状态，原生 tool_calls 与 tool 结果成对完整。预算双口径：raw tokens（prompt/completion/cached/reasoning 分列，软上限 80% 停止取新篇、硬上限停止调用）与计费估算（空闲 输入 1/输出 4/缓存 0.02 元每百万；高峰 2/8/0.04；北京时间工作日 09–12、14–18 为高峰）。`--off-peak` 时高峰禁调用、跨 09:00 停止；`--dry-run` 不调用模型不写库不写 checkpoint；每篇成功/跳过/失败/规则 BLOCK 写 checkpoint，重启跳过已成功当前 revision 且不重复付费，`--retry-failed` 可重试失败文章；run lock 防止并发；运行报告汇总处理/跳过/失败/自修次数、raw/cached/未缓存/输出/推理 tokens、缓存命中率、估算费用与延迟 p50/p95。
- **阶段范围与未验证项**：本阶段未实现归组/综述 harness 工具；`harness` 下归组（`decideRules`）、卡片规则去重、consolidation、单/多报道事件综述（`multiReportDigest`）以及周报/月报总述均不调用模型（周报月报以模板/空总述回退）。`--article` 仍校验 `editorial`/冻结截点，超过 500 条会截断并写入警告。旧 `rules`/`model`/`hybrid` 行为、旧提示词不变，`translate`/`feedback`/`embedding` 的移除沿用上一分支。**未做真实 A/B（30 篇待排）**：new prompt 质量、数量/成本与评分校准尚无 A/B 数据；仅做过 2 次最小真实探测，确认原生 tools、role=tool 回填、`thinking:{"type":"disabled"}` + `reasoning_effort:"none"` 与固定前缀缓存可用（首次 prompt 3,732 / completion 38 / cached 0，第二次 prompt 3,794 / cached 3,712 / completion 62，无 reasoning tokens）。长期前缀缓存 TTL、配额档位与关思考后质量变化仍需 A/B 验证。

每一步的提示词都在 `industry/prompts/`，改提示词不用改代码。提示词的版本就是它内容的哈希：改了提示词，之后的新资料按新版判断，已经判过的不会重算。

## 门槛：`industry/selection.ts`

```ts
export const SELECTION = {
  thresholds: { T1: 60, T1_5: 62, T2: 64 },   // 单次评分至少要到这个数
  classes: {                                  // 信源类别：这类信源的门槛不低于这里的数
    live_service: { label: "单品长线运营官号", threshold: 63 },
    ecosystem: { label: "平台与开发工具", threshold: 70 },
    leaderboard: { label: "评测与性能对比", threshold: 76 },
  },
  understandFloor: 50,                        // 评分高于它的未入选资料，也按入选的写法写
  browseFloor: 40,                            // 浏览“全部动态”只出评分不低于它的资料，搜索不受限
};
```

官方一手信源（T1）门槛低一些，媒体和个人（T2）门槛高一些：同样一件事，官方原文更值得先看。没有门槛的分级（`EXCLUDE_MP`）不参与精选。

分级只说明来源是不是官方、一手。有些官方信源的日常内容主要写给开发者或业内（例如单款长线游戏的日常公告、平台开发工具更新和性能评测），读者要看的只是其中的大事：在后台“信源”页给它选一个类别，门槛抬到不低于类别的数。只抬不降，分级门槛本来就更高的不受影响；不选类别就只按分级。类别的键存在信源上，上线后不要改名，改了的类别会悄悄失效；评测样本不带类别，按分级门槛算。

`browseFloor` 设成 `0` 就和以前一样，“全部动态”列出全部公开资料。

这是 GAMESNEWS 当前的游戏资讯门槛。更换行业或评分标准后，用下面的方法按人工标注的样本重新校准。

## 校准

### 1. 准备样本集

从你自己的信源里挑 100–200 条资料，一条一条标“该选 / 不该选”，存成 `.data/gold.jsonl`（`.data/` 不进 Git）。每行一条：

```json
{"caseId":"law-001","material":{"title":"原文标题","originalTitle":null,"publishedAt":"2026-10-01T09:00:00+08:00","sourceName":"信源名称","bodyZh":null,"bodyOriginal":"正文……"},"sourceFacts":{"sourceKind":"rss","sourceTier":"T1","firstParty":true,"language":"zh"},"samplingContext":{"benchmarkSplit":"development","samplingStratum":"regulation"},"gold":{"decision":"select"}}
```

| 字段 | 说明 |
|---|---|
| `caseId` | 唯一编号 |
| `material` | 标题、原标题、发布时间、信源名、正文（中文正文放 `bodyZh`，原文放 `bodyOriginal`，有一个就行） |
| `sourceFacts` | 信源类型、分级、是否一手（线上只有 `T1` 算一手，标注时保持一致）、语言。分级决定用哪个门槛 |
| `samplingContext` | 可选。`benchmarkSplit` 分开发集和留出集，`samplingStratum` 是你自己的分组（比如“新规”“判决”“营销”），看错在哪一类 |
| `gold.decision` | `select` 该选，`reject` 不该选，`either` 两可（不计入准确率） |

`industry/gold.example.jsonl` 有两条示例。

几条建议：

- 多放**难例**：差一点就该选、差一点就不该选的。一眼就能判断的放太多，准确率会虚高。
- 分出一部分做**留出集**（`benchmarkSplit: "holdout"`），调提示词只看开发集，最后再用留出集检查一遍，免得把提示词调成只会做这几道题。
- 标注的人最好就是以后读这个站的人，或者和他们口味一致的人。
- 评测只跑预筛和一次评分，不含第 6 步的去重：按这条资料本身该不该选来标，不要因为同一件事已经选过另一篇就标“不该选”。

### 2. 跑评测

```bash
node --env-file=.env scripts/eval-selection.ts --gold .data/gold.jsonl --split development --label "第一版评分标准"
```

对每条样本跑一遍预筛和评分，输出：

- **有效输出准确率、查准率、查全率和 F1**：只看成功得到入选决定的非 `either` 样本，用来判断模型答出来以后有多准；
- **覆盖率**：成功得到入选决定的样本占全部非 `either` 金标样本的比例；**完整准确率**则用全部非 `either` 金标样本作分母，把模型失败或回答不合格式也算作没有正确完成；
- `either` 始终不进入上述质量指标的分母；报告另外记录决定样本失败数与 `either` 失败数。`goldSelectRate` 按全部非 `either` 金标计算，因此同一批样本在不同模型间应保持一致；
- 门槛从 40 到 90 每隔 2 分（范围可以在下面说的 `DEPLOYMENT.selectionGold` 里改），各自会得到什么结果；门槛扫描同样同时报告有效输出准确率、覆盖率和完整准确率；
- 判错的条目，完整报告写到 `.data/eval/`，同时导入后台 SelectBench（加 `--no-import` 不导入）。

不传 `--models` 时，评测用“精选评分”这一步线上正在用的模型：后台“模型与评测”页切换过的优先，其次是环境变量 `SCORE_MODEL`，再其次是 `site/models.ts` 的 `DEFAULTS.score`，都没有就用默认模型（`.env` 里的 `LLM_*`）。`--models default,deepseek-flash` 可以在同一批样本上比较几个模型。其他常用参数：`--n 200` 最多抽多少条，`--split holdout` 只跑留出集，`--no-import` 不导入 SelectBench。在 `site/site.ts` 的 `DEPLOYMENT.selectionGold` 里写好样本文件、抽样条数、只抽哪一份和门槛扫描范围，以后不带参数运行就用这一套。

同一次评测里，不同样本渲染出完全相同的评分输入时，只共享模型的评分结果，各样本仍按自己的预筛结果、信源分级门槛和标注独立计分；失败的结果也在这次运行里共享，这样第一次跑和用已有结果重跑覆盖的样本一样。重复运行会复用已有回执。报告里的 token 用量和平均耗时，按相关回执的全部请求尝试汇总，解析失败后的重试也算在内；用已有结果重跑时，显示的是这些回执累计的用量，不代表这次新增的费用。

### 3. 看错例，改标准，再跑

在后台 SelectBench 里逐条看判错的资料和模型给的理由：

上传多模型报告时，同一 `caseId` 在各模型下须使用相同的 `gold` 标注，模型的 `decision` 可以不同。标注冲突的报告会在写入前被拒绝，避免同一条资料在并排比较时出现不同的人工答案；不提供逐例 `cases` 的报告仍可导入。

- 该选没选上，多半是评分标准里没说清它为什么重要：在 `selection-score.md` 里把这类价值写进“必须正常评价”的部分，给出例子。
- 不该选却选上了，多半是噪声没压住：写进“必须压住”的部分。
- 整体偏松或偏紧，而判错的条目分数都贴着门槛，再调 `industry/selection.ts` 的门槛。

先改标准，再动门槛：门槛只能整体移动，解决不了“哪一类判错了”。每改一次跑一遍，SelectBench 里能看到每一版的对比。比较模型时不要只看有效输出 F1：如果覆盖率明显不同，还要一起看完整准确率；高分但经常无法完成结构化判断的模型，不应被失败样本从分母里“隐藏”掉。

## 换模型

后台“模型与评测”页能看到每一步当前用哪个模型、近期的成功率、耗时和 token 用量，也能直接切换（只影响之后的新任务）。换评分模型之前，先用 `--models` 在同一批样本上比一比。
